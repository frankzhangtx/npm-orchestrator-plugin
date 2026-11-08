import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { detectAndroidProject, type AndroidProjectDetection, type AndroidModuleType } from "./android-project.js";
import type { GradleVerificationConfiguration } from "./adaptive-templates.js";

export interface ModuleCapabilities {
  /** V2 identities are rooted at the selected build tree, never the checkout path. */
  buildId?: string;
  localGradlePath?: string;
  gradlePath: string;
  directory: string;
  buildFile: string;
  type: AndroidModuleType;
  namespace: string | null;
  applicationId: string | null;
  dependencies: string[];
  sources: Array<{ name: string; kind: "production" | "test"; paths: string[] }>;
  tasks: Array<{ path: string; kind: "unit" | "assemble" | "lint" | "device"; variant: string | null;
    buildId?: string; localPath?: string }>;
}
export interface ProjectBuildCapabilities {
  id: string;
  root: string;
  kind: "main" | "plugin" | "business";
  includes: string[];
}
export interface ProjectCapabilities {
  version: 1 | 2;
  buildRoot: string;
  builds?: ProjectBuildCapabilities[];
  modules: ModuleCapabilities[];
}
export const CAPABILITIES_MARKER = "OPENCODE_ANDROID_ORCHESTRATOR_MODEL=";
const fail = (message: string): never => { throw new Error(`Invalid Android capability model: ${message}`); };
const shared = createRequire(import.meta.url)("../../templates/automation/verification/project.cjs") as {
  validateProjectCapabilities(value: unknown, root: string): ProjectCapabilities;
  safePath(root: string, value: unknown, pattern?: boolean): string;
  validateConfigurationModel(config: unknown, root: string): void;
  gradleBuildRoot(config: unknown, root: string): string;
  buildProtectedPaths(buildRoot: string): string[];
  capabilityProtectedPaths(model: ProjectCapabilities): string[];
  qualifyBuildPath(buildId: string, localPath: string): string;
};
const safePath = shared.safePath;
export const validateProjectCapabilities = shared.validateProjectCapabilities;
export const validateConfigurationModel = shared.validateConfigurationModel;
export const gradleBuildRoot = shared.gradleBuildRoot;
export const buildProtectedPaths = shared.buildProtectedPaths;
export const capabilityProtectedPaths = shared.capabilityProtectedPaths;
export const qualifyBuildPath = shared.qualifyBuildPath;

export function parseProjectCapabilities(stdout: string, gitRoot: string, projectRoot: string): ProjectCapabilities | undefined {
  const lines = stdout.split(/\r?\n/).filter(l => l.startsWith(CAPABILITIES_MARKER));
  if (!lines.length) return undefined;
  if (lines.length > 128) fail("too many build records");
  const records = lines.map(line => JSON.parse(Buffer.from(line.slice(CAPABILITIES_MARKER.length), "base64").toString("utf8")));
  if (records.every(record => record.version === 2 && record.buildId === undefined)) {
    const roots = new Map(records.map(record => [realpathSync(record.buildRoot), record]));
    const main = roots.get(realpathSync(projectRoot));
    if (!main || roots.size !== records.length) fail("wrong or duplicate discovery build");
    const visit = (record: typeof records[number], id: string, seen: Set<string>) => {
      if (seen.has(record.buildRoot)) fail("cyclic or duplicate included build");
      seen.add(record.buildRoot); record.buildId = id;
      for (const include of record.includes) {
        if (typeof include.name !== "string" || !/^[A-Za-z0-9_.-]+$/.test(include.name)) fail("invalid included build name");
        const child = roots.get(realpathSync(include.root));
        if (!child) fail("included build was not completely configured");
        visit(child, qualifyBuildPath(id, `:${include.name}`), seen);
      }
    };
    const seen = new Set<string>(); visit(main, ":", seen);
    // Gradle may also configure implicit buildSrc builds through the init
    // script, although they are absent from includedBuilds.
    for (const record of records.filter(record => !seen.has(record.buildRoot))) {
      const parent = records.find(candidate => resolve(candidate.buildRoot, "buildSrc") === resolve(record.buildRoot) && seen.has(candidate.buildRoot));
      if (!parent) fail("unregistered build output");
      parent.includes.push({name:"buildSrc",root:record.buildRoot});
      visit(record, qualifyBuildPath(parent.buildId, ":buildSrc"), seen);
    }
  }
  const originalRoot = resolve(gitRoot);
  gitRoot = realpathSync(gitRoot);
  const portable = (path: string) => {
    if (!isAbsolute(path)) fail("discovery path must be absolute");
    const local = relative(originalRoot, path);
    if (!isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`)) path = resolve(gitRoot, local);
    const p = relative(gitRoot, path).split(sep).join("/") || ".";
    return safePath(gitRoot, p);
  };
  const convertPaths = (module: ModuleCapabilities): ModuleCapabilities => ({...module,
    directory: portable(module.directory), buildFile: portable(module.buildFile),
    sources: module.sources.map(source => ({...source, paths:source.paths.map(p => p.endsWith("/**") ? `${portable(p.slice(0, -3))}/**` : portable(p))}))});
  if (records.some(record => record.version === 1)) {
    if (records.length !== 1) fail("duplicate or mixed model output");
    const raw = records[0];
    if (raw.version !== 1 || realpathSync(raw.buildRoot) !== realpathSync(projectRoot) || !Array.isArray(raw.modules)) fail("wrong discovery build");
    return validateProjectCapabilities({...raw, buildRoot:portable(raw.buildRoot), modules:raw.modules.map(convertPaths)}, gitRoot);
  }
  const byId = new Map<string, typeof records[number]>(), byRoot = new Map<string, typeof records[number]>();
  for (const record of records) {
    if (record.version !== 2 || !/^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*)?$/.test(record.buildId) ||
      typeof record.buildRoot !== "string" || typeof record.buildName !== "string" ||
      !["plugin", "business"].includes(record.kind) || !Array.isArray(record.includes) || !Array.isArray(record.modules)) fail("invalid build record");
    record.buildRoot = portable(record.buildRoot);
    if (byId.has(record.buildId) || byRoot.has(record.buildRoot)) fail("duplicate build output");
    byId.set(record.buildId, record); byRoot.set(record.buildRoot, record);
  }
  const main = byId.get(":");
  if (!main || main.buildRoot !== portable(realpathSync(projectRoot))) fail("wrong discovery build");
  const builds: ProjectBuildCapabilities[] = records.map(record => ({id:record.buildId, root:record.buildRoot,
    kind:record.buildId === ":" ? "main" : record.kind,
    includes:record.includes.map((included: {name:string; root:string}) => {
      if (typeof included.name !== "string" || !/^[A-Za-z0-9_.-]+$/.test(included.name)) fail("invalid included build name");
      const child = byRoot.get(portable(included.root));
      if (!child) fail("included build was not completely configured");
      if (child.buildId.split(":").at(-1) !== included.name) fail("included build alias differs from its runtime identity");
      return child.buildId as string;
    }).sort()}));
  // Gradle 8+ applies command-line init scripts to implicit buildSrc builds.
  // They are build inputs only, and are not returned by includedBuilds.
  for (const build of builds.filter(build => !builds.some(parent => parent.includes.includes(build.id)) && build.id !== ":")) {
    const parent = builds.find(candidate => build.root === (candidate.root === "." ? "buildSrc" : `${candidate.root}/buildSrc`));
    if (parent === undefined) fail("unregistered build output");
    if (build.id !== qualifyBuildPath(parent!.id, ":buildSrc")) fail("unregistered build output");
    build.kind = "plugin"; parent!.includes.push(build.id); parent!.includes.sort();
  }
  const coordinates = new Map<string, Array<{buildId:string; id:string}>>();
  for (const record of records) for (const coordinate of record.coordinates ?? []) {
    if (typeof coordinate.path !== "string" || typeof coordinate.name !== "string" ||
      typeof coordinate.group !== "string" || !coordinate.group || !/^:(?:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*|)$/.test(coordinate.path)) continue;
    const key = `${coordinate.group}:${coordinate.name}`;
    coordinates.set(key, [...(coordinates.get(key) ?? []), {buildId:record.buildId,id:qualifyBuildPath(record.buildId, coordinate.path)}]);
  }
  const dependencyId = (owner: string, dependency: string | {buildId?:string; buildName?:string; path:string; group?:string; name?:string}): string | null => {
    if (typeof dependency === "string") return qualifyBuildPath(owner, dependency);
    if (typeof dependency.group === "string" && typeof dependency.name === "string") {
      const matches = (coordinates.get(`${dependency.group}:${dependency.name}`) ?? []).filter(item => item.buildId !== owner);
      if (matches.length > 1) fail("ambiguous included build module coordinates");
      return matches[0]?.id ?? null;
    }
    let buildId = dependency.buildId;
    if (buildId === undefined && dependency.buildName !== undefined) {
      const candidates = records.filter(record => record.buildName === dependency.buildName || record.buildId.split(":").at(-1) === dependency.buildName);
      if (candidates.length !== 1) fail("ambiguous legacy included build dependency");
      buildId = candidates[0]!.buildId;
    }
    if (!buildId || !byId.has(buildId)) fail("unresolved dependency build identity");
    return qualifyBuildPath(buildId!, dependency.path);
  };
  const allModules: ModuleCapabilities[] = records.filter(record => builds.find(build => build.id === record.buildId)?.kind !== "plugin")
    .flatMap(record => record.modules.map((local: ModuleCapabilities) => {
      const module = convertPaths(local);
      return {...module, buildId:record.buildId, localGradlePath:local.gradlePath,
        gradlePath:qualifyBuildPath(record.buildId, local.gradlePath),
        dependencies:[...new Set(local.dependencies.map(dependency => dependencyId(record.buildId, dependency)).filter((id): id is string =>
          id !== null && id !== qualifyBuildPath(record.buildId, local.gradlePath)))].sort(),
        tasks:local.tasks.map(task => ({...task,buildId:record.buildId,localPath:task.path,
          path:qualifyBuildPath(record.buildId, task.path)}))};
    }));
  // JVM projects are product capabilities only when reachable from an Android
  // consumer. Unused included builds still remain fingerprinted build inputs.
  const modulesById = new Map(allModules.map(module => [module.gradlePath,module]));
  if (modulesById.size !== allModules.length) fail("duplicate module identity across builds");
  const selected = new Set(allModules.filter(module => module.type !== "jvm-library").map(module => module.gradlePath));
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...selected]) for (const dependency of modulesById.get(id)!.dependencies) {
      if (!modulesById.has(dependency)) fail("unresolved product dependency");
      if (!selected.has(dependency)) { selected.add(dependency); changed = true; }
    }
  }
  const modules = allModules.filter(module => selected.has(module.gradlePath)).sort((a,b) => a.gradlePath.localeCompare(b.gradlePath));
  if (builds.length === 1) {
    // Preserve the shape and semantics of existing single-build installations.
    return validateProjectCapabilities({version:1,buildRoot:main.buildRoot,modules:modules.map(({buildId,localGradlePath,...module}) => ({
      ...module,tasks:module.tasks.map(({buildId:taskBuildId,localPath,...task}) => task)
    }))},gitRoot);
  }
  return validateProjectCapabilities({version:2,buildRoot:main.buildRoot,builds:builds.sort((a,b) => a.id.localeCompare(b.id)),modules},gitRoot);
}

export function detectionWithCapabilities(detection: AndroidProjectDetection, capabilities: ProjectCapabilities): AndroidProjectDetection {
  if (!detection.gitRoot) fail("Git root missing");
  validateProjectCapabilities(capabilities, detection.gitRoot!);
  const selectedRoot = resolve(detection.gitRoot!, capabilities.buildRoot);
  const repositoryRoot = detection.gitRoot;
  if (detection.projectRoot !== selectedRoot) detection = detectAndroidProject(selectedRoot);
  if (detection.projectRoot !== selectedRoot || detection.gitRoot !== repositoryRoot) fail("selected build settings missing or outside repository");
  return { ...detection, capabilities, isAndroidProject: true,
    errors: detection.errors.filter(e => !e.startsWith("No included Gradle module")),
    modules: capabilities.modules.map(m => ({ gradlePath: m.gradlePath, directory: resolve(detection.gitRoot!, m.directory),
      buildFile: resolve(detection.gitRoot!, m.buildFile), dsl: m.buildFile.endsWith(".kts") ? "kotlin" : "groovy", type: m.type,
      pluginIds: [], namespace: m.namespace, applicationId: m.applicationId })) };
}

export function capabilityVerification(model: ProjectCapabilities, preferred?: string): GradleVerificationConfiguration {
  const full: string[] = [], focused: string[] = [], assemble: string[] = [], lint: string[] = [], device: string[] = [];
  for (const m of [...model.modules].sort((a,b) => Number(b.gradlePath === preferred) - Number(a.gradlePath === preferred) || a.gradlePath.localeCompare(b.gradlePath))) {
    const units = m.tasks.filter(t => t.kind === "unit");
    // Preserve all discovered tasks as the authorization allowlist. Impact-scoped
    // contracts select a candidate-specific subset at verification time.
    const chosen = [...units].sort((a,b) => Number(b.variant?.endsWith("Debug") ?? false) - Number(a.variant?.endsWith("Debug") ?? false) || a.path.localeCompare(b.path));
    full.push(...chosen.map(t => t.path)); focused.push(...chosen.map(t => t.path));
    const builds = m.tasks.filter(t => t.kind === "assemble");
    // A variant without a local Test task still compiles editable production
    // sources. Retain its build gate independently of the unit-test matrix.
    const selectedBuilds = m.type === "jvm-library" ? builds.filter(t => t.variant === null) : builds.filter(t => t.variant !== null);
    if (!selectedBuilds.length) fail(`no build capability for ${m.gradlePath}`);
    assemble.push(...selectedBuilds.map(t => t.path));
    const linters = m.tasks.filter(t => t.kind === "lint");
    lint.push(...linters.map(t => t.path));
    device.push(...m.tasks.filter(t => t.kind === "device").map(t => t.path));
  }
  if (!full.length) fail("no local unit-test capability");
  return { fullUnitTestTasks: full, focusedTestTasks: focused, assembleTasks: assemble, lintTasks: lint, deviceTestTasks: device };
}
