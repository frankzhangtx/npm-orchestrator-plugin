import { queuePolicy, type QueuePolicy } from "../config/queue-policy.js";
import { detectionWithCapabilities, validateProjectCapabilities, validateConfigurationModel, capabilityVerification, buildProtectedPaths, capabilityProtectedPaths, type ProjectCapabilities } from "./project-capabilities.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  isAbsolute,
  relative,
  sep,
} from "node:path";

import {
  detectAndroidProject,
  type AndroidModuleDetection,
  type AndroidModuleType,
  type AndroidProjectDetection,
  type GradleDsl,
} from "./android-project.js";
import {
  DEFAULT_LONG_COMMAND_TIMEOUT_MS,
  MAXIMUM_LONG_COMMAND_TIMEOUT_MS,
  MINIMUM_LONG_COMMAND_TIMEOUT_MS,
  isLongCommandTimeoutMs,
} from "../config/long-command-timeout.js";
import {
  DEFAULT_LINT_ENABLED,
  DEFAULT_UNIT_TESTS_ENABLED,
} from "../config/verification-policy.js";
import {
  DEFAULT_COMMIT_MESSAGE_PREFIX_MODE,
  isCommitMessagePrefixMode,
  type CommitMessagePrefixMode,
} from "../config/commit-message-prefix.js";

export type AdaptiveProjectTemplateErrorCode =
  | "INVALID_ANDROID_PROJECT"
  | "COMMIT_MESSAGE_PREFIX_MODE_INVALID"
  | "LINT_ENABLED_INVALID"
  | "LONG_COMMAND_TIMEOUT_INVALID"
  | "MODULE_SCOPE_INVALID"
  | "NESTED_GRADLE_ROOT_UNSUPPORTED"
  | "PRIMARY_MODULE_AMBIGUOUS"
  | "PRIMARY_MODULE_NOT_FOUND"
  | "PROJECT_PATH_OUTSIDE_GIT_ROOT"
  | "TEMPLATE_INVALID"
  | "UNIT_TESTS_ENABLED_INVALID";

export class AdaptiveProjectTemplateError extends Error {
  readonly code: AdaptiveProjectTemplateErrorCode;
  readonly details: readonly string[];

  constructor(
    code: AdaptiveProjectTemplateErrorCode,
    message: string,
    details: readonly string[] = [],
  ) {
    super(message);
    this.name = "AdaptiveProjectTemplateError";
    this.code = code;
    this.details = details;
  }
}

export interface AdaptiveProjectTemplateOptions {
  projectCapabilities?: ProjectCapabilities;
  queuePolicy?: QueuePolicy;
  /** Reuse an authoritative Gradle runtime detection instead of static settings/build parsing. */
  projectDetection?: AndroidProjectDetection;
  /** Select whether generated task contracts can modify every detected module or one primary module. */
  moduleScope?: ModuleScope;
  /** Select the only editable module in primary scope or the focused-test default in all scope. */
  primaryModule?: string;
  /** Override the packaged Gradle quality-gate task matrix. */
  gradleVerification?: GradleVerificationConfiguration;
  /** Run Android lint as part of task and integration verification. */
  buildTaskAllowlistEnabled?: boolean;
  lintEnabled?: boolean;
  /** Run focused and full unit tests as part of managed verification. */
  unitTestsEnabled?: boolean;
  /** Require the user-maintained commit prefix file or disable prefixing. */
  commitMessagePrefixMode?: CommitMessagePrefixMode;
  /** Timeout applied by the plugin to managed long-running shell commands. */
  longCommandTimeoutMs?: number;
}

export type ModuleScope = "all" | "primary";

export const DEFAULT_MODULE_SCOPE: ModuleScope = "all";

export function isModuleScope(value: unknown): value is ModuleScope {
  return value === "all" || value === "primary";
}

export interface GradleVerificationConfiguration {
  fullUnitTestTasks: readonly string[];
  focusedTestTasks: readonly string[];
  assembleTasks: readonly string[];
  lintTasks: readonly string[];
  deviceTestTasks: readonly string[];
}

export interface AdaptiveAndroidModuleConfiguration {
  gradlePath: string;
  directory: string;
  buildFile: string;
  dsl: "kotlin" | "groovy";
  type: AndroidModuleType;
  namespace: string | null;
  applicationId: string | null;
}

export interface AdaptiveAndroidProjectConfiguration {
  capabilities?: ProjectCapabilities;
  name: string;
  gradleDsl: Exclude<GradleDsl, "unknown">;
  settingsFile: string;
  moduleScope: ModuleScope;
  /** Default module for focused-test rendering; it does not narrow all-module scope. */
  primaryModule: string;
  modules: readonly AdaptiveAndroidModuleConfiguration[];
  productionPaths: readonly string[];
  testPaths: readonly string[];
}

export interface AdaptiveAutomationConfiguration {
  readonly [key: string]: unknown;
  schemaVersion: 6;
  androidProject: AdaptiveAndroidProjectConfiguration;
  gradleVerification: GradleVerificationConfiguration;
  buildTaskAllowlistEnabled: boolean;
  lintEnabled: boolean;
  unitTestsEnabled: boolean;
  commitMessagePrefixMode: CommitMessagePrefixMode;
  longCommandTimeoutMs: number;
  protectedPaths: readonly string[];
}

export interface AdaptiveTargetTest {
  gradleTask: string;
  filter: string;
}

export interface AdaptiveTaskContractExample {
  readonly [key: string]: unknown;
  schemaVersion: 4 | 9;
  allowedPaths: readonly string[];
  forbiddenPaths: readonly string[];
  targetTests: readonly AdaptiveTargetTest[];
}

export interface AdaptiveProjectTemplatePlan {
  detection: AndroidProjectDetection;
  projectRoot: string;
  moduleScope: ModuleScope;
  primaryModule: AdaptiveAndroidModuleConfiguration;
  automationConfig: AdaptiveAutomationConfiguration;
  automationConfigContent: string;
  taskContractExample: AdaptiveTaskContractExample;
  taskContractExampleContent: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readObjectTemplate(relativePath: string): Record<string, unknown> {
  const templateUrl = new URL(`../../templates/${relativePath}`, import.meta.url);
  let value: unknown;

  try {
    value = JSON.parse(readFileSync(templateUrl, "utf8")) as unknown;
  } catch (error) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Unable to parse packaged template: ${relativePath}`,
      [error instanceof Error ? error.message : String(error)],
    );
  }

  if (!isRecord(value)) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Packaged template must contain a JSON object: ${relativePath}`,
    );
  }
  return value;
}

function stringArrayProperty(
  value: Record<string, unknown>,
  propertyName: string,
  relativePath: string,
): readonly string[] {
  const property = value[propertyName];
  if (
    !Array.isArray(property) ||
    property.length === 0 ||
    property.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Packaged template property ${propertyName} must be a non-empty string array: ${relativePath}`,
    );
  }
  return property as readonly string[];
}

function repositoryPath(gitRoot: string, absolutePath: string): string {
  const relativePath = relative(gitRoot, absolutePath);
  if (
    isAbsolute(relativePath) ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw new AdaptiveProjectTemplateError(
      "PROJECT_PATH_OUTSIDE_GIT_ROOT",
      "Detected Android project paths must remain inside the Git root.",
      [absolutePath],
    );
  }
  return relativePath.length === 0
    ? "."
    : relativePath.split(sep).join("/");
}

function unique(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

const GRADLE_TASK_PATTERN =
  /^(?:[A-Za-z][A-Za-z0-9_.-]*|(?::[A-Za-z0-9_.-]+)+)$/;

const GRADLE_VERIFICATION_PROPERTIES = [
  "fullUnitTestTasks",
  "focusedTestTasks",
  "assembleTasks",
  "lintTasks",
  "deviceTestTasks",
] as const;

function gradleTaskList(
  value: Record<string, unknown>,
  propertyName: (typeof GRADLE_VERIFICATION_PROPERTIES)[number],
  source: string,
): readonly string[] {
  const property = value[propertyName];
  if (
    !Array.isArray(property) ||
    (property.length === 0 && propertyName !== "lintTasks" && propertyName !== "deviceTestTasks") ||
    property.some(
      (entry) =>
        typeof entry !== "string" ||
        !GRADLE_TASK_PATTERN.test(entry),
    ) ||
    new Set(property).size !== property.length
  ) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Gradle verification property ${propertyName} must be a unique task array (only lintTasks and deviceTestTasks may be empty): ${source}`,
    );
  }
  return property as readonly string[];
}

function gradleVerificationConfiguration(
  value: unknown,
  source: string,
): GradleVerificationConfiguration {
  if (!isRecord(value)) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Gradle verification configuration must be an object: ${source}`,
    );
  }
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...GRADLE_VERIFICATION_PROPERTIES].sort();
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      `Gradle verification configuration has unexpected or missing properties: ${source}`,
      actualKeys,
    );
  }
  return {
    fullUnitTestTasks: gradleTaskList(
      value,
      "fullUnitTestTasks",
      source,
    ),
    focusedTestTasks: gradleTaskList(value, "focusedTestTasks", source),
    assembleTasks: gradleTaskList(value, "assembleTasks", source),
    lintTasks: gradleTaskList(value, "lintTasks", source),
    deviceTestTasks: gradleTaskList(value, "deviceTestTasks", source),
  };
}

function sourcePattern(directory: string, sourceSet: string): string {
  const prefix = directory === "." ? "" : `${directory}/`;
  return `${prefix}src/${sourceSet}/**`;
}

function selectPrimaryModule(
  modules: readonly AndroidModuleDetection[],
  requestedGradlePath: string | undefined,
  moduleScope: ModuleScope,
): AndroidModuleDetection {
  if (requestedGradlePath !== undefined) {
    const selected = modules.find(
      (module) => module.gradlePath === requestedGradlePath,
    );
    if (selected === undefined) {
      throw new AdaptiveProjectTemplateError(
        "PRIMARY_MODULE_NOT_FOUND",
        `Primary Android module was not detected: ${requestedGradlePath}`,
        modules.map((module) => module.gradlePath),
      );
    }
    return selected;
  }

  const applications = modules.filter(
    (module) => module.type === "application",
  );
  if (applications.length === 1) {
    return applications[0] as AndroidModuleDetection;
  }
  if (applications.length === 0 && modules.length === 1) {
    return modules[0] as AndroidModuleDetection;
  }

  const defaultModule = applications[0] ?? modules.find(m => m.type !== "jvm-library");
  if (moduleScope === "all" && defaultModule !== undefined) {
    return defaultModule;
  }

  throw new AdaptiveProjectTemplateError(
    "PRIMARY_MODULE_AMBIGUOUS",
    "Primary-module scope requires an explicit Android module before rendering templates.",
    (applications.length > 1 ? applications : modules).map(
      (module) => module.gradlePath,
    ),
  );
}

function taskTestFilter(module: AdaptiveAndroidModuleConfiguration): string {
  const packageName = [module.namespace, module.applicationId].find(
    (candidate) =>
      candidate !== null &&
      /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(candidate),
  );
  return packageName !== undefined
    ? `${packageName}.ReplaceWithFocusedTest`
    : "*ReplaceWithFocusedTest";
}

function taskForbiddenPath(protectedPath: string): string {
  return protectedPath.endsWith("/")
    ? `${protectedPath}**`
    : protectedPath;
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function planAdaptiveProjectTemplates(
  targetDirectory: string,
  options: AdaptiveProjectTemplateOptions = {},
): AdaptiveProjectTemplatePlan {
  let detection =
    options.projectDetection ?? detectAndroidProject(targetDirectory);
  if (options.projectCapabilities) detection = detectionWithCapabilities(detection, options.projectCapabilities);
  if (detection.capabilities && detection.gitRoot) validateProjectCapabilities(detection.capabilities, detection.gitRoot);
  if (
    !detection.isAndroidProject ||
    detection.gitRoot === null ||
    detection.projectRoot === null ||
    detection.projectName === null ||
    detection.settingsFile === null ||
    detection.dsl === "unknown"
  ) {
    throw new AdaptiveProjectTemplateError(
      "INVALID_ANDROID_PROJECT",
      "A Git-backed Android Gradle project is required to render templates.",
      [...detection.errors, ...detection.warnings],
    );
  }
  if (detection.projectRoot !== detection.gitRoot && !detection.capabilities) {
    throw new AdaptiveProjectTemplateError(
      "NESTED_GRADLE_ROOT_UNSUPPORTED",
      "Nested Gradle roots require authoritative Gradle capability discovery.",
      [detection.gitRoot, detection.projectRoot],
    );
  }

  const gitRoot = detection.gitRoot;

  const moduleScope = options.moduleScope ?? DEFAULT_MODULE_SCOPE;
  if (!isModuleScope(moduleScope)) {
    throw new AdaptiveProjectTemplateError(
      "MODULE_SCOPE_INVALID",
      `Unsupported Android module scope: ${String(moduleScope)}`,
      ["Expected one of: all, primary"],
    );
  }

  const selectedModule = selectPrimaryModule(
    detection.modules,
    options.primaryModule,
    moduleScope,
  );
  const modules = detection.modules.map<AdaptiveAndroidModuleConfiguration>(
    (module) => ({
      gradlePath: module.gradlePath,
      directory: repositoryPath(gitRoot, module.directory),
      buildFile: repositoryPath(gitRoot, module.buildFile),
      dsl: module.dsl,
      type: module.type,
      namespace: module.namespace,
      applicationId: module.applicationId,
    }),
  );
  const primaryModule = modules.find(
    (module) => module.gradlePath === selectedModule.gradlePath,
  );
  if (primaryModule === undefined) {
    throw new AdaptiveProjectTemplateError(
      "PRIMARY_MODULE_NOT_FOUND",
      `Primary Android module was not rendered: ${selectedModule.gradlePath}`,
    );
  }

  const modelPaths = (kind: "production" | "test", module?: string) => detection.capabilities!.modules
    .filter(m => module === undefined || m.gradlePath === module).flatMap(m => m.sources.filter(s => s.kind === kind).flatMap(s => s.paths));
  const productionPaths = unique(detection.capabilities ? modelPaths("production") :
    modules.map((module) => sourcePattern(module.directory, "main")));
  const testPaths = unique(detection.capabilities ? modelPaths("test") :
    modules.flatMap((module) => [
      sourcePattern(module.directory, "test"),
      sourcePattern(module.directory, "androidTest"),
    ]),
  );
  const androidProject: AdaptiveAndroidProjectConfiguration = {
    ...(detection.capabilities ? { capabilities: detection.capabilities } : {}),
    name: detection.projectName,
    gradleDsl: detection.dsl,
    settingsFile: repositoryPath(gitRoot, detection.settingsFile),
    moduleScope,
    primaryModule: primaryModule.gradlePath,
    modules,
    productionPaths,
    testPaths,
  };

  const configTemplatePath = "automation/config.json";
  const configTemplate = readObjectTemplate(configTemplatePath);
  const configuredGradleVerification = gradleVerificationConfiguration(
    options.gradleVerification ?? (detection.capabilities ? capabilityVerification(detection.capabilities, primaryModule.gradlePath) : configTemplate.gradleVerification),
    options.gradleVerification === undefined
      ? configTemplatePath
      : "AdaptiveProjectTemplateOptions.gradleVerification",
  );
  const gradleVerification = {
    ...configuredGradleVerification,
    // Keep configured legacy aliases available to already approved V1/V2/V3
    // contracts; new V4 examples choose a concrete task path first.
    focusedTestTasks: unique([
      ...configuredGradleVerification.focusedTestTasks.map((task) =>
        task.startsWith(":") ? task : `${primaryModule.gradlePath === ":" ? "" : primaryModule.gradlePath}:${task}`),
      ...configuredGradleVerification.focusedTestTasks,
    ]),
  };
  if (options.buildTaskAllowlistEnabled !== undefined && typeof options.buildTaskAllowlistEnabled !== "boolean") {
    throw new AdaptiveProjectTemplateError("TEMPLATE_INVALID", "buildTaskAllowlistEnabled must be boolean");
  }
  const lintEnabled =
    options.lintEnabled ?? configTemplate.lintEnabled ?? DEFAULT_LINT_ENABLED;
  if (typeof lintEnabled !== "boolean") {
    throw new AdaptiveProjectTemplateError(
      "LINT_ENABLED_INVALID",
      "Android lint verification must be enabled or disabled with a boolean value.",
    );
  }
  if (lintEnabled && gradleVerification.lintTasks.length === 0) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      "Android lint is required by policy but no lint tasks are available.",
    );
  }
  const unitTestsEnabled =
    options.unitTestsEnabled ??
    configTemplate.unitTestsEnabled ??
    DEFAULT_UNIT_TESTS_ENABLED;
  if (typeof unitTestsEnabled !== "boolean") {
    throw new AdaptiveProjectTemplateError(
      "UNIT_TESTS_ENABLED_INVALID",
      "Unit-test verification must be enabled or disabled with a boolean value.",
    );
  }
  const commitMessagePrefixMode =
    options.commitMessagePrefixMode ??
    configTemplate.commitMessagePrefixMode ??
    DEFAULT_COMMIT_MESSAGE_PREFIX_MODE;
  if (!isCommitMessagePrefixMode(commitMessagePrefixMode)) {
    throw new AdaptiveProjectTemplateError(
      "COMMIT_MESSAGE_PREFIX_MODE_INVALID",
      "Commit-message prefix mode must be either required or disabled.",
    );
  }
  const longCommandTimeoutMs =
    options.longCommandTimeoutMs ??
    configTemplate.longCommandTimeoutMs ??
    DEFAULT_LONG_COMMAND_TIMEOUT_MS;
  if (!isLongCommandTimeoutMs(longCommandTimeoutMs)) {
    throw new AdaptiveProjectTemplateError(
      "LONG_COMMAND_TIMEOUT_INVALID",
      `Long-command timeout must be an integer from ${MINIMUM_LONG_COMMAND_TIMEOUT_MS} to ${MAXIMUM_LONG_COMMAND_TIMEOUT_MS} milliseconds.`,
    );
  }
  const baseProtectedPaths = stringArrayProperty(
    configTemplate,
    "protectedPaths",
    configTemplatePath,
  );
  const protectedPaths = unique([
    ...baseProtectedPaths,
    ...(detection.capabilities?.version === 2 ? capabilityProtectedPaths(detection.capabilities) : []),
    ...(detection.capabilities?.buildRoot !== undefined && detection.capabilities.buildRoot !== "."
      ? buildProtectedPaths(detection.capabilities.buildRoot) : []),
    androidProject.settingsFile,
    ...modules.map((module) => module.buildFile),
  ]);
  const automationConfig = {
    ...configTemplate,
    ...queuePolicy(options.queuePolicy ?? configTemplate),
    buildTaskAllowlistEnabled: options.buildTaskAllowlistEnabled ?? false,
    lintEnabled,
    unitTestsEnabled,
    commitMessagePrefixMode,
    longCommandTimeoutMs,
    gradleVerification,
    androidProject,
    protectedPaths,
  } as unknown as AdaptiveAutomationConfiguration;
  validateConfigurationModel(automationConfig, gitRoot);

  const taskTemplatePath =
    "automation/tasks/TASK-TEMPLATE.json.example";
  const taskTemplate = readObjectTemplate(taskTemplatePath);
  const preferredTasks = detection.capabilities?.modules.find(module => module.gradlePath === primaryModule.gradlePath)?.tasks;
  const defaultFocusedTestTask = gradleVerification.focusedTestTasks.find(path => preferredTasks?.some(task => task.path === path && task.kind === "unit"))
    ?? gradleVerification.focusedTestTasks[0];
  if (defaultFocusedTestTask === undefined) {
    throw new AdaptiveProjectTemplateError(
      "TEMPLATE_INVALID",
      "Gradle verification configuration has no focused test task.",
    );
  }
  const focusedCapability = detection.capabilities?.modules.flatMap(module => module.tasks
    .filter(task => task.path === defaultFocusedTestTask && task.kind === "unit").map(task => ({ module, task })))[0];
  const focusedFilter = detection.capabilities ? taskTestFilter(primaryModule).replace(/^\*/, "example.") : taskTestFilter(primaryModule);
  const scopePaths = detection.capabilities ? (() => {
    const { sourceMatchesVariant } = createRequire(import.meta.url)("../../templates/automation/verification/project.cjs");
    const modules = focusedCapability ? [focusedCapability.module] : [];
    return unique(["production", "test"].flatMap(kind => modules.flatMap(m => m.sources
      .filter(s => s.kind === kind && !s.name.startsWith("androidTest") && (m.type === "jvm-library" ||
        sourceMatchesVariant(s, focusedCapability!.task.variant)))
      .flatMap(s => s.paths))));
  })() : undefined;
  const taskContractExample = {
    ...taskTemplate,
    ...(detection.capabilities ? {
      schemaVersion: 9,
      revisionPolicy: {version: 1, maxCompatibilityRevisions: 2, maxSupplementalRevisions: 1, autoWithinScope: true},
      buildPolicy: { version: 1, buildTaskAllowlistEnabled: options.buildTaskAllowlistEnabled ?? false,
        policySha256: options.buildTaskAllowlistEnabled ? "0".repeat(64) : null, rules: [] },
      recovery: { version: 1, scope: "baseline", maxEnvironmentRetries: 2, maxManualRetries: 1,
        maxElapsedMs: 1800000, initialDelayMs: 2000, maxDelayMs: 30000, maxSameFailureRetries: 2 },
      execution: { version: 1, maxRunMs: 7200000, maxStageMs: 3600000, terminationGraceMs: 10000 },
      stageRecovery: { version: 1, maxEnvironmentRetries: 2, maxElapsedMs: 1800000,
        initialDelayMs: 2000, maxDelayMs: 30000, maxSameFailureRetries: 2 },
    } : {}),
    allowedPaths: scopePaths ?? (
      moduleScope === "all"
        ? [...productionPaths, ...testPaths]
        : detection.capabilities ? unique([...modelPaths("production", primaryModule.gradlePath), ...modelPaths("test", primaryModule.gradlePath)]) : [
            sourcePattern(primaryModule.directory, "main"),
            sourcePattern(primaryModule.directory, "test"),
            sourcePattern(primaryModule.directory, "androidTest"),
          ]),
    forbiddenPaths: protectedPaths.map(taskForbiddenPath),
    targetTests: [
      {
        gradleTask: defaultFocusedTestTask,
        filter: focusedFilter,
      },
    ],
    verification: {
      ...(taskTemplate.verification as Record<string, unknown>),
      ...(detection.capabilities ? { compatibility: {version: 1, maxAttempts: 2, runtimeDiscovery: "none"}, scope: { version: 3, mode: "bounded", maxManualRetries: 1,
        baseline: "snapshot", buildMode: "incremental", regressionTests: [],
        tasks: { assembleTasks: [], lintTasks: lintEnabled ? focusedCapability?.module.tasks
          .filter(task => task.kind === "lint" && task.variant === focusedCapability.task.variant && gradleVerification.lintTasks.includes(task.path))
          .map(task => task.path) ?? [] : [], deviceTestTasks: [] } } } : {}),
      cases: [{
        ...((taskTemplate.verification as { cases: Record<string, unknown>[] }).cases[0] ?? {}),
        expectedFailure: {
          type: "java.lang.AssertionError",
          origin: { className: focusedFilter, methodName: "replace with observable behavior" },
        },
        test: {
          target: 0,
          className: focusedFilter,
          name: "replace with observable behavior",
        },
      }],
    },
  } as unknown as AdaptiveTaskContractExample;

  return {
    detection,
    projectRoot: detection.projectRoot,
    moduleScope,
    primaryModule,
    automationConfig,
    automationConfigContent: serialize(automationConfig),
    taskContractExample,
    taskContractExampleContent: serialize(taskContractExample),
  };
}
