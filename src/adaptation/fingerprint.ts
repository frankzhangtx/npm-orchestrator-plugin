import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectCapabilities } from "../installer/project-capabilities.js";
import type { AndroidProjectDetection } from "../installer/android-project.js";
import type { ProjectInputBinding, ProjectProfile } from "./types.js";
import type { BuildRuntime } from "./types.js";
import { bindKotlinPropertyInputs } from "./kotlin-property-inputs.js";
import { adapterImplementationDigest } from "./probe.js";

function git(root: string, args: string[]): string {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw new Error("Cannot inspect the Git input inventory");
  return result.stdout;
}

/** The Git common directory survives ordinary worktree relocation. */
export function projectIdentity(root: string, buildRoot: string): string {
  const repository = realpathSync(root), selected = realpathSync(buildRoot);
  const local = relative(repository, selected).split(sep).join("/") || ".";
  if (local === ".." || local.startsWith("../") || isAbsolute(local))
    throw new Error("Selected build escapes the Git repository");
  const common = realpathSync(resolve(repository, git(repository, ["rev-parse", "--git-common-dir"]).trim()));
  return `git:${createHash("sha256").update(common + "\0" + local).digest("hex")}`;
}

/** Shared with profile persistence. Neither the key nor individual secret hashes enter a profile. */
export function getProjectFingerprintKey(root: string): string {
  const common = realpathSync(resolve(root, git(root, ["rev-parse", "--git-common-dir"]).trim()));
  let directory = common;
  for (const segment of ["automation-runtime", "project-adaptation"]) {
    directory = join(directory, segment);
    try { mkdirSync(directory, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const stats = lstatSync(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory() || (stats.mode & 0o022) !== 0)
      throw new Error("Unsafe project fingerprint directory");
  }
  const file = join(directory, "fingerprint.key");
  try { writeFileSync(file, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stats = lstatSync(file);
  if (stats.isSymbolicLink() || !stats.isFile() || (stats.mode & 0o077) !== 0)
    throw new Error("Project fingerprint key requires a private regular file");
  const key = readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid project fingerprint key");
  return key;
}

const excludedEnvironment = /^(?:AUTOMATION_|OPENCODE_|ORCHESTRATOR_|CODEX_|PROCESS_LAUNCHED_BY_|PWD$|OLDPWD$|SHLVL$|_$|TERM$|COLORTERM$|TERM_SESSION_ID$|NODE_TEST_CONTEXT$)/;
const buildInput = /(?:^|\/)(?:settings|build)\.gradle(?:\.kts)?$|\.gradle(?:\.kts)?$|(?:^|\/)gradle\.properties$|(?:^|\/)gradle\.lockfile$|(?:^|\/)gradlew(?:\.bat)?$|(?:^|\/)gradle\/|(?:^|\/)(?:buildSrc|build-logic|convention-plugins)\/|(?:^|\/)CMakeLists\.txt$|\.cmake$/;
const maxOrdinaryInputBytes = 16 * 1024 * 1024;
const maxPluginArtifactBytes = 64 * 1024 * 1024;

function regularInput(root: string, file: string): boolean {
  const target = resolve(root, file);
  const path = relative(root, target);
  if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep)) return false;
  for (let cursor = target; cursor !== root;) {
    if (existsSync(cursor) || (() => { try { return lstatSync(cursor).isSymbolicLink(); } catch { return false; } })()) {
      if (lstatSync(cursor).isSymbolicLink()) return false;
    }
    const parent = resolve(cursor, "..");
    if (parent === cursor) return false;
    cursor = parent;
  }
  return !existsSync(target) || lstatSync(target).isFile();
}

export interface FingerprintOptions {
  gitRoot: string | null;
  buildRoot: string | null;
  environment: Readonly<Record<string, string | undefined>>;
  fingerprintKey?: string;
  capabilities?: ProjectCapabilities | null;
  staticDetection?: AndroidProjectDetection;
  entries?: readonly string[];
  gradleArguments?: readonly string[];
  runtime?: BuildRuntime | null;
}

export function projectInputBinding(options: FingerprintOptions): ProjectInputBinding {
  const unknown = new Set<string>();
  const files = new Set<string>();
  const environmentKeys = Object.keys(options.environment).filter(k => !excludedEnvironment.test(k)).sort();
  let key = options.fingerprintKey;
  if (key !== undefined && Buffer.byteLength(key, "utf8") < 32) throw new Error("A project fingerprint key must contain at least 32 bytes");
  if (!key && options.gitRoot) {
    try { key = getProjectFingerprintKey(options.gitRoot); } catch { unknown.add("fingerprint-key-unavailable"); }
  }
  if (!options.gitRoot) unknown.add("git-root-unavailable");
  if (!options.buildRoot) unknown.add("build-root-unavailable");
  // An unbound report is diagnostic only. Never hash secrets with a public fallback key.
  const hmac = createHmac("sha256", key ?? "unbound-project-profile-no-secret-inputs");
  const invocationArgs = options.gradleArguments ?? [];
  const boundedArgs = invocationArgs.every(argument => argument === "--offline" || argument === "--no-daemon")
    ? [...new Set(invocationArgs)].sort() : invocationArgs;
  hmac.update(JSON.stringify({ version: 4, adapter: adapterImplementationDigest(), entries: options.entries ?? [],
    args: key ? boundedArgs : [], runtime: key ? options.runtime ?? null : null }));
  const add = (label: string, full: string, secret = false, required = false,
    maxBytes = maxOrdinaryInputBytes) => {
    files.add(label);
    hmac.update("\0" + label + "\0");
    try {
      const stats = lstatSync(full);
      if (stats.isSymbolicLink() || !stats.isFile()) { unknown.add(`non-regular:${label}`); hmac.update("unknown"); return; }
      if (stats.size > maxBytes) { unknown.add(`oversized:${label}`); hmac.update("oversized"); return; }
      if (!secret || key) hmac.update(readFileSync(full));
      else { hmac.update("unbound"); unknown.add("private-input-binding-unavailable"); }
      hmac.update(String(stats.mode & 0o777));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (required) unknown.add(`missing:${label}`);
        hmac.update("missing");
      }
      else { unknown.add(`unreadable:${label}`); hmac.update("unreadable"); }
    }
  };
  if (options.gitRoot && options.buildRoot) {
    const root = realpathSync(options.gitRoot), buildRoot = realpathSync(options.buildRoot);
    const declaredFiles = new Set<string>();
    const declaration = "automation/project-inputs.json";
    const declarationFile = join(root, declaration);
    add(declaration, declarationFile);
    if (existsSync(declarationFile)) {
      try {
        if (!regularInput(root, declaration) || lstatSync(declarationFile).size > 64 * 1024)
          throw new Error("unsafe declaration");
        const parsed: unknown = JSON.parse(readFileSync(declarationFile, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid declaration");
        const input = parsed as Record<string, unknown>;
        if (Object.keys(input).sort().join(",") !== "environmentKeys,files,version" || input.version !== 1 ||
            !Array.isArray(input.files) || input.files.length > 64 ||
            !Array.isArray(input.environmentKeys) || input.environmentKeys.length > 64 ||
            input.files.some(file => typeof file !== "string" || !file || file.length > 512 || file.startsWith("/") || file.includes("\\") ||
              file.split("/").some(part => !part || part === "." || part === "..")) ||
            input.environmentKeys.some(name => typeof name !== "string" || !/^[A-Z_][A-Z0-9_]{0,127}$/.test(name)) ||
            new Set(input.files).size !== input.files.length ||
            new Set(input.environmentKeys).size !== input.environmentKeys.length)
          throw new Error("invalid declaration");
        for (const file of input.files as string[]) {
          if (!regularInput(root, file) || !existsSync(join(root, file))) unknown.add(`declared-private-file-unavailable:${file}`);
          else {
            add(`declared-private:${file}`, join(root, file), true);
            declaredFiles.add(file);
          }
        }
        for (const name of input.environmentKeys as string[]) {
          if (!environmentKeys.includes(name)) environmentKeys.push(name);
          const value = options.environment[name];
          if (value === undefined) unknown.add(`declared-environment-unavailable:${name}`);
          else if (key) hmac.update(`\0declared-environment:${name}\0${value}`);
          else { unknown.add("private-input-binding-unavailable"); hmac.update(`\0declared-environment:${name}\0unbound`); }
        }
      } catch { unknown.add("project-input-declaration-invalid"); }
    }
    try {
      const all = [...new Set(git(root, ["ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean))].sort();
      const model = options.capabilities;
      const buildRoots = model?.builds?.map(b => b.root === "." ? "" : b.root.replace(/\/$/, "") + "/") ??
        [relative(root, buildRoot).split(sep).join("/")].map(r => r ? r + "/" : "");
      const pluginRoots = model?.builds?.filter(b => b.kind === "plugin").map(b => b.root === "." ? "" : b.root.replace(/\/$/, "") + "/") ?? [];
      const moduleRoots = model?.modules.map(m => m.directory === "." ? "" : m.directory.replace(/\/$/, "") + "/") ??
        options.staticDetection?.modules.map(m => relative(root, realpathSync(m.directory)).split(sep).join("/")).map(r => r ? r + "/" : "") ?? [];
      const rootFiles = ["settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts", "gradle.properties", "gradle.lockfile", "gradlew", "gradlew.bat"];
      const relevant = (file: string) => pluginRoots.some(prefix => prefix && file.startsWith(prefix)) ||
        buildRoots.some(prefix => rootFiles.some(name => file === prefix + name) ||
          file.startsWith(prefix + "gradle/") || file.startsWith(prefix + "buildSrc/")) ||
        moduleRoots.some(prefix => ["build.gradle", "build.gradle.kts", "gradle.properties", "gradle.lockfile"].some(name => file === prefix + name) ||
          file.startsWith(prefix + "gradle/"));
      for (const file of all) {
        if (!relevant(file)) continue;
        if (!buildInput.test(file) && !pluginRoots.some(r => r && file.startsWith(r))) continue;
        if (!regularInput(root, file)) { unknown.add(`unsafe-build-input:${file}`); continue; }
        add(file, join(root, file), false, true);
        if (/\.gradle(?:\.kts)?$/.test(file) && existsSync(join(root, file))) {
          const scriptBytes = readFileSync(join(root, file));
          const text = scriptBytes.toString("utf8");
          const scriptSha256 = createHash("sha256").update(scriptBytes).digest("hex");
          const buildPrefix = buildRoots.filter(prefix => file.startsWith(prefix))
            .sort((left, right) => right.length - left.length)[0];
          const scanned = file.endsWith(".gradle.kts") && buildPrefix !== undefined
            ? bindKotlinPropertyInputs(text, path => {
                const name = buildPrefix + path;
                if (!regularInput(root, name)) { unknown.add(`unsafe-build-input:${name}`); return; }
                add(name, join(root, name), true);
              }, name => { if (!environmentKeys.includes(name)) environmentKeys.push(name); })
            : text;
          // Literal configuration files can be bound without including ordinary product sources.
          for (const match of scanned.matchAll(/\b(?:file|File)\(\s*["']([^"'\r\n]+)["']\s*\)/g)) {
            if (/[\${}]/.test(match[1]!)) { unknown.add(`dynamic-file-input:${file}`); continue; }
            const full = resolve(join(root, file, ".."), match[1]!);
            const name = relative(root, full).split(sep).join("/");
            if (regularInput(root, name) && (!existsSync(full) || lstatSync(full).isFile())) add(name, full, true, true);
            else if (existsSync(full) && lstatSync(full).isDirectory()) { /* Source roots are represented by the capability model. */ }
            else if (existsSync(full) && lstatSync(full).isFile() && !lstatSync(full).isSymbolicLink() && key) {
              const label = `external-file:${createHmac("sha256", key).update(full).digest("hex")}`;
              add(label, full, true, true);
            }
            else unknown.add(`external-file-input:${file}`);
          }
          for (const collection of text.matchAll(/\bfiles\s*\(([^)]*)\)/g)) {
            const argumentsText = collection[1]!;
            const literals = [...argumentsText.matchAll(/(["'])([^"'\r\n]*)\1/g)].map(match => match[2]!);
            const remainder = argumentsText.replace(/(["'])([^"'\r\n]*)\1/g, "").replace(/[\s,]/g, "");
            if (!literals.length || remainder) { unknown.add(`dynamic-file-collection:${file}`); continue; }
            for (const value of literals) {
              if (!value || /[\${}]/.test(value)) { unknown.add(`dynamic-file-collection:${file}`); continue; }
              const full = resolve(join(root, file, ".."), value);
              const name = relative(root, full).split(sep).join("/");
              if (!existsSync(full) || !lstatSync(full).isFile() || lstatSync(full).isSymbolicLink()) {
                unknown.add(`file-collection-unavailable:${file}`); continue;
              }
              if (name === ".." || name.startsWith("../") || isAbsolute(name)) {
                if (!key) { unknown.add("private-input-binding-unavailable"); continue; }
                const label = `external-file:${createHmac("sha256", key).update(full).digest("hex")}`;
                add(label, full, true, true);
              } else if (regularInput(root, name)) add(name, full, true, true);
              else unknown.add(`unsafe-file-collection:${file}`);
            }
          }
          // Bind every file in a literal dependency tree. This intentionally
          // overbinds include/exclude patterns: adding any file invalidates the
          // profile, while a dynamic tree cannot claim a complete inventory.
          const dependencyTree = /\b(?:[A-Za-z][A-Za-z0-9_]*(?:Implementation|CompileOnly|RuntimeOnly|Classpath|Api|Compile|Kapt|Ksp|AnnotationProcessor)|implementation|api|compile|classpath|kapt|ksp|annotationProcessor)\s*(?:\(\s*)?(?:project\.)?fileTree\s*\(([^)]*)\)/g;
          for (const match of text.matchAll(dependencyTree)) {
            const argumentsText = match[1]!;
            const dynamicArguments = argumentsText.replace(/(["'])([^"'\r\n]*)\1/g, "")
              .replace(/\b(?:dir|include|includes|exclude|excludes)\b/g, "")
              .replace(/[\s,:=\[\]]/g, "");
            const literal = argumentsText.match(/\bdir\s*:\s*(["'])([^"'\r\n]+)\1/) ??
              argumentsText.match(/^\s*(["'])([^"'\r\n]+)\1\s*$/);
            if (!literal || dynamicArguments || /[\${}]/.test(argumentsText)) { unknown.add(`dynamic-dependency-file-tree:${file}`); continue; }
            const directory = resolve(join(root, file, ".."), literal[2]!);
            const name = relative(root, directory).split(sep).join("/");
            const external = name === ".." || name.startsWith("../") || isAbsolute(name);
            if (external && !key) { unknown.add("private-input-binding-unavailable"); continue; }
            const label = external ? `external-tree:${createHmac("sha256", key!).update(directory).digest("hex")}` : name;
            files.add(`${label}/`);
            hmac.update(`\0tree:${label}\0`);
            let count = 0;
            const visit = (path: string, depth: number): void => {
              if (depth > 32 || ++count > 2048) { unknown.add(`dependency-file-tree-limit:${file}`); return; }
              try {
                const stats = lstatSync(path);
                if (stats.isSymbolicLink()) { unknown.add(`unsafe-dependency-file-tree:${file}`); return; }
                if (stats.isFile()) {
                  const local = relative(root, path).split(sep).join("/");
                  const leaf = external ? `external-file:${createHmac("sha256", key!).update(path).digest("hex")}` : local;
                  add(leaf, path, true, true);
                } else if (stats.isDirectory()) {
                  for (const child of readdirSync(path).sort()) {
                    if (count > 2048) break;
                    visit(join(path, child), depth + 1);
                  }
                } else unknown.add(`unsafe-dependency-file-tree:${file}`);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" && path === directory) hmac.update("missing-tree");
                else unknown.add(`unreadable-dependency-file-tree:${file}`);
              }
            };
            visit(directory, 0);
          }
          // A flatDir repository can resolve an unversioned local JAR without
          // mentioning that JAR in a dependency declaration. Bind its entire
          // literal directory, or leave the profile incomplete.
          for (const repository of text.matchAll(/\bflatDir\s*\{([^}]*)\}/g)) {
            const body = repository[1]!.trim();
            const literal = body.match(/^dirs\s*(?:\(\s*)?(["'])([^"'\r\n]+)\1\s*\)?$/);
            if (!literal || /[\${}]/.test(literal[2]!)) { unknown.add(`dynamic-flat-directory:${file}`); continue; }
            const directory = resolve(join(root, file, ".."), literal[2]!);
            const name = relative(root, directory).split(sep).join("/");
            const external = name === ".." || name.startsWith("../") || isAbsolute(name);
            if (external && !key) { unknown.add("private-input-binding-unavailable"); continue; }
            const label = external ? `external-tree:${createHmac("sha256", key!).update(directory).digest("hex")}` : name;
            files.add(`${label}/`);
            hmac.update(`\0flat-directory:${label}\0`);
            let count = 0;
            const visit = (path: string, depth: number): void => {
              if (depth > 32 || ++count > 2048) { unknown.add(`flat-directory-limit:${file}`); return; }
              try {
                const stats = lstatSync(path);
                if (stats.isSymbolicLink()) { unknown.add(`unsafe-flat-directory:${file}`); return; }
                if (stats.isFile()) {
                  const local = relative(root, path).split(sep).join("/");
                  const leaf = external ? `external-file:${createHmac("sha256", key!).update(path).digest("hex")}` : local;
                  add(leaf, path, true, true);
                } else if (stats.isDirectory()) {
                  for (const child of readdirSync(path).sort()) {
                    if (count > 2048) break;
                    visit(join(path, child), depth + 1);
                  }
                } else unknown.add(`unsafe-flat-directory:${file}`);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" && path === directory) hmac.update("missing-tree");
                else unknown.add(`unreadable-flat-directory:${file}`);
              }
            };
            visit(directory, 0);
          }
          if (/\bflatDir\s*\(/.test(text) || /\bflatDir\s*\{/.test(text.replace(/\bflatDir\s*\{[^}]*\}/g, "")))
            unknown.add(`dynamic-flat-directory:${file}`);
          if (/\bmavenLocal\s*\(/.test(text)) unknown.add(`unbound-maven-local:${file}`);
          const literalEnvironment = /\b(?:System\.getenv|providers\.environmentVariable)\s*\(\s*(["'])([A-Z_][A-Z0-9_]*)\1\s*\)/g;
          for (const match of text.matchAll(literalEnvironment))
            if (!environmentKeys.includes(match[2]!)) environmentKeys.push(match[2]!);
          if (/\b(?:System\.getenv|providers\.environmentVariable)\s*\(/.test(scanned.replace(literalEnvironment, "")))
            unknown.add(`dynamic-environment-read:${file}`);
          if (/\bSystem\.getProperty\s*\(/.test(text)) unknown.add(`unbound-system-property:${file}`);
          // Only this direct, parameter-free Gradle file read can be discharged
          // by a declaration. Do not mask other reads or infer dynamic targets.
          const remainingReads = scanned.replace(/(?<![\w$.])file\s*\(\s*(["'])([^"'\\\r\n${}]+)\1\s*\)\s*\.\s*(?:readText|readBytes)\s*\(\s*\)/g,
            (expression: string, _quote: string, literal: string) => {
              const full = resolve(join(root, file, ".."), literal);
              const name = relative(root, full).split(sep).join("/");
              if (!regularInput(root, name)) return expression;
              if (!declaredFiles.has(name))
                unknown.add(`undeclared-literal-file-read:${file}:sha256=${scriptSha256}:requires=${name}`);
              return "";
            });
          if (/\b(?:file|File)\(\s*(?!["'\s])[^)]/.test(remainingReads) || /\b(?:readText|readBytes|inputStream|load)\s*\(/.test(remainingReads))
            unknown.add(`configuration-file-read:${file}`);
          const literalApply = /\bapply\s*(?:\(\s*from\s*=\s*|from\s*:)\s*["']([^"'\r\n]+)["']\s*\)?/g;
          for (const match of text.matchAll(literalApply)) {
            if (/[\${}]/.test(match[1]!)) { unknown.add(`dynamic-applied-script:${file}`); continue; }
            const full = resolve(join(root, file, ".."), match[1]!);
            const name = relative(root, full).split(sep).join("/");
            if (regularInput(root, name)) add(name, full, true, true);
            else unknown.add(`external-applied-script:${file}`);
          }
          if (/\bapply\s*(?:\(|from\s*:)/.test(text.replace(literalApply, "")))
            unknown.add(`applied-script-unbound:${file}`);
        }
      }
      if (!model && buildRoots.some(prefix => ["settings.gradle", "settings.gradle.kts"].some(name => {
        const file = join(root, prefix, name);
        return existsSync(file) && /\bincludeBuild\s*\(/.test(readFileSync(file, "utf8"));
      }))) unknown.add("included-build-graph-unprobed");
    } catch { unknown.add("build-input-inventory-incomplete"); }
    for (const name of ["local.properties", "gradle/gradle-daemon-jvm.properties"]) {
      const full = join(buildRoot, name); add(relative(root, full).split(sep).join("/"), full, true);
    }
    for (const name of ["automation/project-verification-policy.json", "automation/build-task-policy.json",
      "automation/project-policy-automation.json"])
      add(name, join(root, name));
    const home = options.environment.GRADLE_USER_HOME || join(homedir(), ".gradle");
    for (const plugin of options.runtime?.plugins ?? []) {
      if (!plugin.artifactSha256) continue;
      const label = `plugin-artifact:${plugin.project}:${plugin.id}`;
      if (!plugin.artifactPath || !isAbsolute(plugin.artifactPath)) {
        unknown.add(`plugin-artifact-path-unavailable:${plugin.id}`);
        continue;
      }
      try {
        const stats = lstatSync(plugin.artifactPath);
        if (stats.size > maxPluginArtifactBytes) {
          unknown.add(`plugin-artifact-oversized:${plugin.id}`);
          continue;
        }
        if (!stats.isFile() || stats.isSymbolicLink() ||
            createHash("sha256").update(readFileSync(plugin.artifactPath)).digest("hex") !== plugin.artifactSha256) {
          unknown.add(`plugin-artifact-changed:${plugin.id}`);
          continue;
        }
        add(label, plugin.artifactPath, true, false, maxPluginArtifactBytes);
      } catch { unknown.add(`plugin-artifact-unavailable:${plugin.id}`); }
    }
    const addUserInit = (label: string, full: string, required = false): void => {
      add(label, full, true, required);
      if (!existsSync(full)) return;
      try {
        const stats = lstatSync(full);
        if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 16 * 1024 * 1024) return;
        const source = readFileSync(full, "utf8");
        // The init script bytes are bound, but its own reads are not. Reject
        // supported-looking and dynamic reads until an adapter binds them.
        if (/\b(?:System\.getenv|System\.getProperty|providers\.environmentVariable|file|File|files|fileTree|flatDir|mavenLocal|readText|readBytes|inputStream|load)\s*\(|\bapply\s*(?:\(|from\s*:)/.test(source))
          unknown.add(`user-init-indirect-input:${label}`);
      } catch { unknown.add(`user-init-unreadable:${label}`); }
    };
    add("gradle-user-home/gradle.properties", join(home, "gradle.properties"), true);
    for (const name of ["init.gradle", "init.gradle.kts"]) addUserInit(`gradle-user-home/${name}`, join(home, name));
    const init = join(home, "init.d");
    try {
      if (existsSync(init)) {
        if (lstatSync(init).isSymbolicLink() || !lstatSync(init).isDirectory()) unknown.add("user-init-inventory-unsafe");
        else for (const name of readdirSync(init).filter(f => /\.gradle(?:\.kts)?$/.test(f)).sort())
          addUserInit(`gradle-user-home/init.d/${name}`, join(init, name), true);
      }
    } catch { unknown.add("user-init-inventory-incomplete"); }
    for (const name of ["JAVA_HOME", "ANDROID_HOME", "ANDROID_SDK_ROOT"] as const) {
      const location = options.environment[name];
      if (location && name === "JAVA_HOME") add("selected-java/release", join(location, "release"), true);
    }
    if (options.runtime?.javaHome) add("actual-build-java/release", join(options.runtime.javaHome, "release"), true);
    for (const android of options.runtime?.androidEnvironment ?? []) {
      const platform = android.compileSdk;
      if (!android.sdkDirectory || !platform || !/^android-[0-9]+$/.test(platform)) {
        unknown.add(`android-platform-unresolved:${android.project}`);
        continue;
      }
      const metadata = join(android.sdkDirectory, "platforms", platform, "source.properties");
      if (!existsSync(metadata)) unknown.add(`android-platform-metadata-missing:${android.project}`);
      else add(`android-platform:${android.project}:${platform}`, metadata, true);
      if (android.buildToolsVersion !== undefined) {
        const version = android.buildToolsVersion;
        if (!version || !/^[0-9]+(?:\.[0-9]+){1,3}$/.test(version))
          unknown.add(`android-build-tools-unresolved:${android.project}`);
        else {
          const toolsMetadata = join(android.sdkDirectory, "build-tools", version, "source.properties");
          if (!existsSync(toolsMetadata)) unknown.add(`android-build-tools-metadata-missing:${android.project}`);
          else add(`android-build-tools:${android.project}:${version}`, toolsMetadata, true);
        }
      }
      if (android.nativeBuildRequired === true) {
        if (!android.ndkDirectory || !existsSync(join(android.ndkDirectory, "source.properties")))
          unknown.add(`android-ndk-metadata-missing:${android.project}`);
        else add(`android-ndk:${android.project}`, join(android.ndkDirectory, "source.properties"), true);
      }
    }
  }
  environmentKeys.sort();
  if (key) hmac.update(JSON.stringify(environmentKeys.map(k => [k, options.environment[k] ?? null])));
  return { sha256: hmac.digest("hex"), complete: unknown.size === 0, files: [...files].sort(), unknownInputs: [...unknown].sort(), environmentKeys, algorithm: "hmac-sha256" };
}

/** Recompute the same bounded inputs at a Worker boundary, without reusing cached evidence. */
export function recheckProjectProfileInputs(profile: ProjectProfile,
  environment: Readonly<Record<string, string | undefined>>): ProjectInputBinding {
  if (!profile.project.gitRoot || !profile.project.buildRoot || !profile.inputInvocation)
    throw new Error("Stored project profile lacks a reproducible input invocation; refresh the profile");
  const current = projectInputBinding({ gitRoot: profile.project.gitRoot, buildRoot: profile.project.buildRoot,
    environment, runtime: profile.runtime, capabilities: profile.capabilities,
    staticDetection: profile.staticDetection, entries: profile.inputInvocation.entries,
    gradleArguments: profile.inputInvocation.gradleArguments });
  if (!current.complete || current.sha256 !== profile.inputsSha256)
    throw new Error("Project inputs changed after profile approval; refresh the proposal");
  return current;
}

/** Ensure tracked build inputs used by a profile match the fixed planning commit. */
export function assertProjectProfilePlanningHead(profile: ProjectProfile, planningHead: string): void {
  if (!profile.project.gitRoot || !/^[a-f0-9]{40,64}$/.test(planningHead))
    throw new Error("A fixed planning commit and project root are required for profile binding");
  const root = profile.project.gitRoot;
  const tracked = new Set(git(root, ["ls-tree", "-r", "--name-only", "-z", planningHead, "--"]).split("\0").filter(Boolean));
  const paths = profile.inputs.files.filter(path => !path.endsWith("/") && !path.startsWith("declared-private:") &&
    !path.startsWith("gradle-user-home/") && !path.startsWith("selected-java/") &&
    !path.startsWith("actual-build-java/") && !path.startsWith("android-platform:") &&
    !path.startsWith("android-build-tools:") && !path.startsWith("android-ndk:") &&
    !path.includes(":") && !path.startsWith("/") && !path.split("/").some(part => part === ".."));
  for (const path of paths) {
    if (existsSync(join(root, path)) && !tracked.has(path) && path !== "local.properties")
      throw new Error(`Project input is absent from planning HEAD: ${path}`);
  }
  for (let index = 0; index < paths.length; index += 100) {
    const group = paths.slice(index, index + 100).filter(path => tracked.has(path));
    if (!group.length) continue;
    const result = spawnSync("git", ["-C", root, "diff", "--quiet", planningHead, "--", ...group],
      { encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024 });
    if (result.status !== 0 || result.error)
      throw new Error("Project build inputs differ from planning HEAD; refresh the proposal");
  }
}
