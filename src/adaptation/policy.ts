import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { validateProjectProfile } from "./schema.js";
import type { ProjectProfile } from "./types.js";

type TaskKind = "unit" | "device" | "assemble" | "lint";
export interface ProjectVerificationPolicy {
  version: 1;
  projectIdentity: string;
  buildMode: "compatible" | "strict";
  allowedTaskPaths: string[];
  allowedEnvironmentKeys: string[];
  enabledKinds: TaskKind[];
}
export interface TaskVerificationDemand {
  version: 1;
  taskKind: "behavior-change" | "preservation";
  criterionIds: string[];
  targets: Array<{ criterionId: string; taskPath: string; filter: string }>;
  auxiliaryTasks: string[];
  environmentKeys: string[];
}
export interface TaskVerificationProposal {
  version: 1;
  authority: "none";
  status: "readyForReview" | "blocked";
  taskKind: TaskVerificationDemand["taskKind"];
  profileSha256: string;
  inputFingerprint: string;
  policySha256: string;
  observedTasks: Array<{ path: string; localPath: string; kind: TaskKind; buildId: string }>;
  usableTasks: string[];
  selectedTargets: Array<{ criterionId: string; taskPath: string; filter: string; buildId: string }>;
  auxiliaryTasks: string[];
  environmentKeys: string[];
  commands: StructuredGradleCommand[];
  commandsSha256: string;
  gaps: string[];
}
export interface StructuredGradleCommand {
  version: 1;
  purpose: "behavior" | "auxiliary";
  criterionId: string | null;
  buildId: string;
  targetBuildRoot: string;
  invocationBuildRoot: string;
  wrapper: string;
  task: string;
  localTask: string;
  kind: TaskKind;
  filter: string | null;
  args: string[];
  environmentKeys: string[];
}
export interface ResolvedGradleCommand {
  executable: string;
  cwd: string;
  args: string[];
  environment: Record<string, string>;
}
export interface VerificationSelectionRequest {
  version: 1;
  taskKind: TaskVerificationDemand["taskKind"];
  criteria: Array<{id: string; testSourcePath: string; filter: string}>;
  affectedPaths: string[];
  includeAssemble?: boolean;
  includeLint: boolean;
  variants: "all" | "debug";
  environmentKeys: string[];
}
export interface VerificationSelectionResult {
  version: 1;
  status: "readyForReview" | "blocked";
  demand: TaskVerificationDemand | null;
  proposal: TaskVerificationProposal | null;
  decisions: Array<{task: string; reason: string}>;
  gaps: string[];
  cache?: {status: "fresh" | "reused"; reason: string};
}
export interface ProjectVerificationPolicySuggestion {
  version: 1;
  authority: "none";
  status: "requiresReview" | "blocked";
  policy: ProjectVerificationPolicy | null;
  selection: VerificationSelectionResult;
  gaps: string[];
}
export interface VerificationCommandDelta {
  version: 1;
  status: "withinScope" | "requiresRevision";
  differences: Array<{ code: string; detail: string }>;
}

const hash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const diagnosticPlanCache = new Map<string, TaskVerificationProposal>();
const diagnosticPlanCacheLimit = 64;
const taskPath = (value: unknown): value is string => typeof value === "string" && /^(:[A-Za-z0-9_.-]+)+$/.test(value);
const filter = (value: unknown): value is string => typeof value === "string" &&
  value.length > 0 && value.length <= 256 && /^[A-Za-z0-9_.$#-]+$/.test(value);
const envKey = (value: unknown): value is string => typeof value === "string" && /^[A-Z_][A-Z0-9_]{0,127}$/.test(value);
const unique = (items: readonly string[]): boolean => new Set(items).size === items.length;
const fail = (reason: string): never => { throw new Error(`Invalid project verification proposal: ${reason}`); };
const exact = (value: object, names: readonly string[]): boolean => Object.keys(value).every(name => names.includes(name)) &&
  names.every(name => Object.hasOwn(value, name));
const projectSelection = createRequire(import.meta.url)("../../templates/automation/verification/project.cjs") as {
  sourceMatchesVariant(source: {name: string}, variant: string | null): boolean;
};
const matchesPath = (createRequire(import.meta.url)("../../templates/automation/verification/contract.cjs") as {
  matchesPath(pattern: string, path: string): boolean;
}).matchesPath;
const sourcePath = (value: unknown): value is string => typeof value === "string" && value.length > 0 &&
  !value.startsWith("/") && !value.includes("\\") && value.split("/").every(part => part && part !== "." && part !== "..");
/** Stable facts for approval. Probe timestamps and cache side effects are diagnostic. */
export function profileFactsSha256(profile: ProjectProfile): string {
  validateProjectProfile(profile);
  return hash({version:profile.version,requestedLevel:profile.requestedLevel,evidenceLevel:profile.evidenceLevel,
    status:profile.status,projectIdentity:profile.project.identity,installation:profile.installation,
    runtime:profile.runtime,capabilities:profile.capabilities,adapters:profile.adapters,
    inputsSha256:profile.inputsSha256,
    ...(profile.inputInvocation === undefined ? {} : {inputInvocation:profile.inputInvocation}),graph:profile.graph ? {
      status:profile.graph.status,entries:profile.graph.entries,nodes:profile.graph.nodes,unknown:profile.graph.unknown,
    } : null});
}

export function validateProjectVerificationPolicy(value: ProjectVerificationPolicy): ProjectVerificationPolicy {
  if (!value || typeof value !== "object" || !exact(value, ["version", "projectIdentity", "buildMode", "allowedTaskPaths", "allowedEnvironmentKeys", "enabledKinds"]) ||
      value.version !== 1 || typeof value.projectIdentity !== "string" || !value.projectIdentity ||
      !["compatible", "strict"].includes(value.buildMode) ||
      !Array.isArray(value.allowedTaskPaths) || value.allowedTaskPaths.length > 10000 || !value.allowedTaskPaths.every(taskPath) || !unique(value.allowedTaskPaths) ||
      !Array.isArray(value.allowedEnvironmentKeys) || value.allowedEnvironmentKeys.length > 128 || !value.allowedEnvironmentKeys.every(envKey) || !unique(value.allowedEnvironmentKeys) ||
      !Array.isArray(value.enabledKinds) || value.enabledKinds.length > 4 || !value.enabledKinds.every(kind => ["unit", "device", "assemble", "lint"].includes(kind)) ||
      !unique(value.enabledKinds)) fail("policy must contain bounded task, environment and verification allowlists");
  return value;
}

/** Produces a reviewable proposal. Only a separately approved contract can authorize its execution. */
export function planTaskVerification(
  rawProfile: ProjectProfile,
  rawPolicy: ProjectVerificationPolicy,
  demand: TaskVerificationDemand,
): TaskVerificationProposal {
  const profile = validateProjectProfile(rawProfile);
  const policy = validateProjectVerificationPolicy(rawPolicy);
  if (policy.projectIdentity !== profile.project.identity) fail("policy belongs to another project");
  if (!demand || typeof demand !== "object" || !exact(demand, ["version", "taskKind", "criterionIds", "targets", "auxiliaryTasks", "environmentKeys"]) ||
      demand.version !== 1 || !["behavior-change", "preservation"].includes(demand.taskKind) ||
      !Array.isArray(demand.criterionIds) || demand.criterionIds.length === 0 || demand.criterionIds.length > 128 ||
      !demand.criterionIds.every(id => /^[A-Z][A-Z0-9_-]{1,63}$/.test(id)) || !unique(demand.criterionIds) ||
      !Array.isArray(demand.targets) || demand.targets.length === 0 || demand.targets.length > 128 ||
      !demand.targets.every(target => target && typeof target === "object" && exact(target, ["criterionId", "taskPath", "filter"]) &&
        demand.criterionIds.includes(target.criterionId) && taskPath(target.taskPath) && filter(target.filter)) ||
      !Array.isArray(demand.auxiliaryTasks) || demand.auxiliaryTasks.length > 128 || !demand.auxiliaryTasks.every(taskPath) || !unique(demand.auxiliaryTasks) ||
      !Array.isArray(demand.environmentKeys) || demand.environmentKeys.length > 128 || !demand.environmentKeys.every(envKey) || !unique(demand.environmentKeys))
    fail("demand has invalid criteria, exact test filters, tasks or environment references");
  const targetIdentities = demand.targets.map(target => JSON.stringify([target.criterionId, target.taskPath, target.filter]));
  if (!unique(targetIdentities) || demand.criterionIds.some(id => !demand.targets.some(target => target.criterionId === id)))
    fail("every criterion needs a distinct behavior target");
  const observedTasks = profile.capabilities?.modules.flatMap(module => module.tasks.map(task => ({
    path: task.path, localPath: task.localPath ?? task.path, kind: task.kind, buildId: module.buildId ?? ":",
  }))) ?? [];
  const observed = new Map(observedTasks.map(task => [task.path, task]));
  if (observed.size !== observedTasks.length) fail("ambiguous task identity across builds");
  const usableTasks = observedTasks.filter(task => policy.allowedTaskPaths.includes(task.path) && policy.enabledKinds.includes(task.kind))
    .map(task => task.path).sort();
  const usable = new Set(usableTasks);
  const gaps = new Set<string>();
  if (profile.status !== "available" || !profile.inputs.complete || profile.evidenceLevel === "static") gaps.add("PROFILE_NOT_READY");
  const selectedTargets: TaskVerificationProposal["selectedTargets"] = [];
  for (const target of demand.targets) {
    const task = observed.get(target.taskPath);
    if (!task) { gaps.add(`TASK_NOT_OBSERVED:${target.taskPath}`); continue; }
    if (task.kind !== "unit" && task.kind !== "device") { gaps.add(`NOT_BEHAVIOR_TASK:${target.taskPath}`); continue; }
    if (!usable.has(target.taskPath)) { gaps.add(`TASK_OUTSIDE_POLICY:${target.taskPath}`); continue; }
    const adapter = profile.adapters.find(candidate => candidate.id === (task.kind === "unit" ? "jvm-test-listener" : "android-instrumentation"));
    if (adapter?.status !== "available") { gaps.add(`COLLECTOR_UNAVAILABLE:${target.taskPath}`); continue; }
    selectedTargets.push({ ...target, buildId: task.buildId });
  }
  for (const task of demand.auxiliaryTasks) {
    const observedTask = observed.get(task);
    if (!observedTask) gaps.add(`TASK_NOT_OBSERVED:${task}`);
    else if (observedTask.kind !== "assemble" && observedTask.kind !== "lint") gaps.add(`NOT_AUXILIARY_TASK:${task}`);
    else if (!usable.has(task)) gaps.add(`TASK_OUTSIDE_POLICY:${task}`);
  }
  for (const key of demand.environmentKeys) if (!policy.allowedEnvironmentKeys.includes(key)) gaps.add(`ENV_OUTSIDE_POLICY:${key}`);
  const commands: StructuredGradleCommand[] = [];
  if (gaps.size === 0 && profile.capabilities) {
    const buildRoots = new Map<string, string>();
    for (const build of profile.capabilities.builds ?? [{id: ":", root: profile.capabilities.buildRoot}])
      buildRoots.set(build.id, build.root);
    const invocationBuildRoot = profile.capabilities.buildRoot;
    const wrapper = invocationBuildRoot === "." ? "gradlew" : `${invocationBuildRoot}/gradlew`;
    const makeCommand = (task: (typeof observedTasks)[number], purpose: StructuredGradleCommand["purpose"],
      criterionId: string | null, exactFilter: string | null): StructuredGradleCommand => {
      const targetBuildRoot = buildRoots.get(task.buildId);
      if (targetBuildRoot === undefined) throw new Error("Invalid project verification proposal: selected task lacks a recorded build root");
      const filterArgs = exactFilter === null ? [] : task.kind === "unit" ? ["--tests", exactFilter] :
        [`-Pandroid.testInstrumentationRunnerArguments.class=${exactFilter}`];
      return {version: 1, purpose, criterionId, buildId: task.buildId, targetBuildRoot, invocationBuildRoot,
        wrapper, task: task.path, localTask: task.localPath, kind: task.kind, filter: exactFilter,
        args: [task.path, ...filterArgs, "--no-configuration-cache", "--console=plain"],
        environmentKeys: [...demand.environmentKeys].sort()};
    };
    for (const target of demand.targets) commands.push(makeCommand(observed.get(target.taskPath)!, "behavior", target.criterionId, target.filter));
    for (const task of demand.auxiliaryTasks) commands.push(makeCommand(observed.get(task)!, "auxiliary", null, null));
  }
  return {
    version: 1, authority: "none", status: gaps.size ? "blocked" : "readyForReview", taskKind: demand.taskKind,
    profileSha256: profileFactsSha256(profile), inputFingerprint: profile.inputsSha256, policySha256: hash(policy),
    observedTasks, usableTasks, selectedTargets: gaps.size ? [] : selectedTargets,
    auxiliaryTasks: gaps.size ? [] : demand.auxiliaryTasks, environmentKeys: gaps.size ? [] : demand.environmentKeys,
    commands, commandsSha256: hash(commands),
    gaps: [...gaps].sort(),
  };
}

/** Recomputes a preview at the execution boundary; the caller must separately verify the approved contract. */
export function resolveStructuredGradleCommand(
  profile: ProjectProfile, policy: ProjectVerificationPolicy, demand: TaskVerificationDemand,
  proposal: TaskVerificationProposal, index: number, environment: Readonly<Record<string, string | undefined>>,
): ResolvedGradleCommand {
  const current = planTaskVerification(profile, policy, demand);
  if (current.status !== "readyForReview" || proposal.status !== "readyForReview" ||
      JSON.stringify(current) !== JSON.stringify(proposal) || !Number.isInteger(index) ||
      index < 0 || index >= current.commands.length) fail("command plan or bound project inputs changed");
  const command = current.commands[index]!;
  const gitRoot = profile.project.gitRoot;
  if (typeof gitRoot !== "string") throw new Error("Invalid project verification proposal: project root is unavailable");
  const root = realpathSync(gitRoot);
  const buildRoot = resolve(root, command.invocationBuildRoot);
  const targetRoot = resolve(root, command.targetBuildRoot);
  for (const directory of [buildRoot, targetRoot]) {
    const rel = relative(root, directory);
    if (rel.startsWith(`..${sep}`) || rel === ".." || rel.startsWith(sep)) fail("build root escapes the project");
    let cursor = root;
    for (const part of rel.split(sep).filter(Boolean)) {
      cursor = join(cursor, part);
      if (lstatSync(cursor).isSymbolicLink()) fail("build root contains a symbolic link");
    }
    if (realpathSync(directory) !== directory) fail("build root identity changed");
  }
  const executable = join(buildRoot, "gradlew");
  if (lstatSync(executable).isSymbolicLink() || realpathSync(executable) !== executable)
    fail("wrapper identity changed");
  if (relative(root, executable) !== command.wrapper) fail("wrapper path differs from the sealed plan");
  const selectedEnvironment: Record<string, string> = {};
  for (const key of command.environmentKeys) {
    const value = environment[key];
    if (typeof value !== "string") throw new Error(`Invalid project verification proposal: required environment reference is missing: ${key}`);
    selectedEnvironment[key] = value;
  }
  return {executable, cwd:buildRoot, args:[...command.args], environment:selectedEnvironment};
}

/** Describes a proposed command change without granting authority to execute it. */
export function compareVerificationCommand(
  profile: ProjectProfile, policy: ProjectVerificationPolicy, demand: TaskVerificationDemand,
  approved: TaskVerificationProposal, proposed: StructuredGradleCommand,
): VerificationCommandDelta {
  const current = planTaskVerification(profile, policy, demand);
  if (current.status !== "readyForReview" || approved.status !== "readyForReview" ||
      JSON.stringify(current) !== JSON.stringify(approved)) fail("approved command plan or project inputs changed");
  const differences: VerificationCommandDelta["differences"] = [];
  const add = (code: string, detail: string) => differences.push({code, detail});
  if (!proposed || typeof proposed !== "object") fail("proposed command is missing");
  const commandFields = ["version", "purpose", "criterionId", "buildId", "targetBuildRoot",
    "invocationBuildRoot", "wrapper", "task", "localTask", "kind", "filter", "args", "environmentKeys"];
  if (!exact(proposed, commandFields)) add("COMMAND_SHAPE_CHANGED", "structured command fields");
  const expected = current.commands.find(command => command.purpose === proposed.purpose &&
    command.criterionId === proposed.criterionId && command.task === proposed.task);
  if (!expected) add("COMMAND_NOT_APPROVED", String(proposed.task ?? "missing task"));
  const observed = current.observedTasks.find(task => task.path === proposed.task);
  if (!observed) add("TASK_NOT_OBSERVED", String(proposed.task ?? "missing task"));
  else if (!current.usableTasks.includes(observed.path)) add("TASK_OUTSIDE_POLICY", observed.path);
  if (expected) {
    if (proposed.filter !== expected.filter) add("FILTER_CHANGED", expected.task);
    if (proposed.buildId !== expected.buildId || proposed.localTask !== expected.localTask ||
        proposed.targetBuildRoot !== expected.targetBuildRoot || proposed.invocationBuildRoot !== expected.invocationBuildRoot ||
        proposed.wrapper !== expected.wrapper) add("BUILD_IDENTITY_CHANGED", expected.task);
    if (JSON.stringify(proposed.args) !== JSON.stringify(expected.args)) add("ARGUMENTS_CHANGED", expected.task);
    if (JSON.stringify(proposed.environmentKeys) !== JSON.stringify(expected.environmentKeys))
      add("ENVIRONMENT_CHANGED", expected.task);
    if (proposed.kind !== expected.kind || proposed.purpose !== expected.purpose ||
        proposed.criterionId !== expected.criterionId || proposed.version !== expected.version)
      add("COMMAND_SEMANTICS_CHANGED", expected.task);
  }
  return {version: 1, status: differences.length ? "requiresRevision" : "withinScope", differences};
}

/** Converts product acceptance tests and affected files into a bounded task demand. */
export function selectTaskVerification(
  rawProfile: ProjectProfile, rawPolicy: ProjectVerificationPolicy, request: VerificationSelectionRequest,
  planningHead?: string,
): VerificationSelectionResult {
  const profile = validateProjectProfile(rawProfile);
  const policy = validateProjectVerificationPolicy(rawPolicy);
  if (policy.projectIdentity !== profile.project.identity) fail("policy belongs to another project");
  const required = ["version", "taskKind", "criteria", "affectedPaths", "includeLint", "variants", "environmentKeys"];
  if (!request || !(exact(request, required) || exact(request, [...required, "includeAssemble"])) ||
      request.version !== 1 || !["behavior-change", "preservation"].includes(request.taskKind) ||
      !Array.isArray(request.criteria) || !request.criteria.length || request.criteria.length > 128 ||
      !request.criteria.every(item => item && exact(item, ["id", "testSourcePath", "filter"]) &&
        typeof item.id === "string" && /^[A-Z][A-Z0-9_-]{1,63}$/.test(item.id) &&
        sourcePath(item.testSourcePath) && filter(item.filter)) ||
      !unique(request.criteria.map(item => item.id)) ||
      !Array.isArray(request.affectedPaths) || request.affectedPaths.length > 1024 ||
      !request.affectedPaths.every(sourcePath) || !unique(request.affectedPaths) ||
      (request.includeAssemble !== undefined && typeof request.includeAssemble !== "boolean") ||
      typeof request.includeLint !== "boolean" || !["all", "debug"].includes(request.variants) ||
      !Array.isArray(request.environmentKeys) || !request.environmentKeys.every(envKey) ||
      !unique(request.environmentKeys)) fail("invalid product verification selection request");
  const gaps = new Set<string>(), decisions: VerificationSelectionResult["decisions"] = [];
  const model = profile.capabilities;
  if (!model || profile.status !== "available") gaps.add("PROFILE_NOT_READY");
  if (!model) return {version: 1, status: "blocked", demand: null, proposal: null, decisions, gaps:[...gaps]};
  const modules = model.modules;
  const sourceOwners = (file: string) => modules.flatMap(module => module.sources.filter(source =>
    source.paths.some(pattern => matchesPath(pattern, file))).map(source => ({module, source})));
  const eligible = (task: (typeof modules)[number]["tasks"][number], source: {name: string}) =>
    (request.variants === "all" || task.variant === null || task.variant.endsWith("Debug")) &&
    projectSelection.sourceMatchesVariant(source, task.variant);
  const targets: TaskVerificationDemand["targets"] = [];
  const targetKinds = new Set<TaskKind>();
  for (const criterion of request.criteria) {
    const owners = sourceOwners(criterion.testSourcePath).filter(owner => owner.source.kind === "test");
    if (owners.length !== 1) { gaps.add(`TEST_SOURCE_OWNER_UNKNOWN:${criterion.id}`); continue; }
    const {module,source} = owners[0]!;
    const kind: TaskKind = source.name.startsWith("androidTest") ? "device" : "unit";
    targetKinds.add(kind);
    const candidates = module.tasks.filter(task => task.kind === kind && eligible(task, source));
    const allowed = candidates.filter(task => policy.enabledKinds.includes(task.kind) && policy.allowedTaskPaths.includes(task.path));
    if (!candidates.length) gaps.add(`TEST_TASK_NOT_OBSERVED:${criterion.id}`);
    else if (!allowed.length) gaps.add(`TEST_TASK_OUTSIDE_POLICY:${criterion.id}`);
    else if (allowed.length > 1) gaps.add(`TEST_TASK_AMBIGUOUS:${criterion.id}`);
    for (const task of allowed.length === 1 ? allowed : []) {
      targets.push({criterionId:criterion.id,taskPath:task.path,filter:criterion.filter});
      decisions.push({task:task.path,reason:`criterion:${criterion.id}:source:${criterion.testSourcePath}`});
    }
  }
  if (targetKinds.size > 1) gaps.add("MIXED_VERIFICATION_KIND_REQUIRES_SEPARATE_EVIDENCE_PLAN");
  const production = new Set<string>();
  for (const file of request.affectedPaths) {
    const owners = sourceOwners(file);
    if (owners.length !== 1) { gaps.add(`AFFECTED_SOURCE_OWNER_UNKNOWN:${file}`); continue; }
    if (owners[0]!.source.kind === "production") production.add(owners[0]!.module.gradlePath);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const module of modules) if (!production.has(module.gradlePath) &&
      module.dependencies.some(dependency => production.has(dependency))) {
      production.add(module.gradlePath); changed = true;
    }
  }
  const auxiliaryTasks: string[] = [];
  for (const module of modules.filter(item => production.has(item.gradlePath))) {
    for (const kind of [request.includeAssemble ? "assemble" : null,
      request.includeLint ? "lint" : null].filter((kind): kind is "assemble" | "lint" => kind !== null)) {
      const candidates = module.tasks.filter(task => task.kind === kind && eligible(task, {name:"main"}));
      const allowed = candidates.filter(task => policy.enabledKinds.includes(task.kind) && policy.allowedTaskPaths.includes(task.path));
      if (!candidates.length) gaps.add(`AUXILIARY_TASK_NOT_OBSERVED:${module.gradlePath}:${kind}`);
      else if (!allowed.length) gaps.add(`AUXILIARY_TASK_OUTSIDE_POLICY:${module.gradlePath}:${kind}`);
      else if (allowed.length > 1) gaps.add(`AUXILIARY_TASK_AMBIGUOUS:${module.gradlePath}:${kind}`);
      for (const task of allowed.length === 1 ? allowed : []) {
        auxiliaryTasks.push(task.path);
        decisions.push({task:task.path,reason:`affected-production-or-consumer:${module.gradlePath}`});
      }
    }
  }
  const demand: TaskVerificationDemand = {version:1,taskKind:request.taskKind,
    criterionIds:request.criteria.map(item => item.id),targets,
    auxiliaryTasks:[...new Set(auxiliaryTasks)].sort(),environmentKeys:[...request.environmentKeys].sort()};
  if (gaps.size) return {version:1,status:"blocked",demand,proposal:null,decisions,
    gaps:[...gaps].sort()};
  const cacheable = profile.status === "available" && profile.inputs.complete &&
    typeof planningHead === "string" && /^[a-f0-9]{40}$/.test(planningHead);
  const cacheKey = cacheable ? hash({planningHead,profile:profileFactsSha256(profile),inputs:profile.inputsSha256,
    policy:hash(policy),demand:hash(demand)}) : null;
  const stored = cacheKey === null ? undefined : diagnosticPlanCache.get(cacheKey);
  const proposal = stored ? structuredClone(stored) : planTaskVerification(profile,policy,demand);
  if (cacheKey !== null && !stored && proposal.status === "readyForReview") {
    diagnosticPlanCache.set(cacheKey,structuredClone(proposal));
    if (diagnosticPlanCache.size > diagnosticPlanCacheLimit)
      diagnosticPlanCache.delete(diagnosticPlanCache.keys().next().value!);
  }
  return {version:1,status:proposal.status,demand,proposal,decisions,
    gaps:proposal.gaps,cache:{status:stored?"reused":"fresh",reason:stored?
      "Exact profile facts, input fingerprint, policy and demand match this process's diagnostic plan cache; execution still recomputes the approved plan." :
      cacheable?"No exact diagnostic plan cache entry matches this planning head and its current inputs.":
        "A fixed planning head and complete available project inputs are required for diagnostic plan reuse."}};
}

/** A missing policy can be proposed from observed tasks, never silently authorized. */
export function suggestProjectVerificationPolicy(
  rawProfile: ProjectProfile, request: VerificationSelectionRequest,
): ProjectVerificationPolicySuggestion {
  const profile = validateProjectProfile(rawProfile);
  const observed = profile.capabilities?.modules.flatMap(module => module.tasks) ?? [];
  const kinds: TaskKind[] = ["unit", ...(request.includeAssemble ? ["assemble" as const] : []),
    ...(request.includeLint ? ["lint" as const] : [])];
  const provisional: ProjectVerificationPolicy = {version:1,projectIdentity:profile.project.identity,
    buildMode:"compatible",allowedTaskPaths:[...new Set(observed.filter(task => kinds.includes(task.kind))
      .map(task => task.path))].sort(),allowedEnvironmentKeys:[...request.environmentKeys].sort(),enabledKinds:kinds};
  const selection = selectTaskVerification(profile,provisional,request);
  if (selection.status !== "readyForReview" || !selection.demand || !selection.proposal)
    return {version:1,authority:"none",status:"blocked",policy:null,selection,gaps:selection.gaps};
  const selected = [...new Set([...selection.demand.targets.map(target => target.taskPath),
    ...selection.demand.auxiliaryTasks])].sort();
  const policy: ProjectVerificationPolicy = {...provisional,allowedTaskPaths:selected,
    enabledKinds:[...new Set(selection.proposal.commands.map(command => command.kind))].sort() as TaskKind[]};
  const narrowedSelection = selectTaskVerification(profile,policy,request);
  if (narrowedSelection.status !== "readyForReview")
    return {version:1,authority:"none",status:"blocked",policy:null,selection:narrowedSelection,
      gaps:narrowedSelection.gaps};
  return {version:1,authority:"none",status:"requiresReview",policy,selection:narrowedSelection,
    gaps:["PROJECT_VERIFICATION_POLICY_REVIEW_REQUIRED"]};
}
