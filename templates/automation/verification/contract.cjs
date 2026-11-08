"use strict";

// One V4/V5 validator is used by both the queue and the installed shell entry.
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && value.length > 0 && !/[\u0000\r\n]/.test(value);
const fields = (value, required, optional = []) => object(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const identity = value => JSON.stringify([value.taskPath, value.className, value.name]);
function matchesPath(pattern, path) {
  const expression = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0001").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")
    .replace(/\u0001\//g, "(?:.*/)?").replace(/\u0001/g, ".*");
  return new RegExp(`^${expression}${pattern.endsWith("/") ? ".*" : ""}$`).test(path);
}
function validateContract(contract, config) {
  const adaptation = require('./adaptation-contract.cjs').validateAdaptation(contract);
  const deviceVerification = adaptation?.verificationKind === 'device';
  const preservation = adaptation?.taskKind === 'preservation';
  assert(fields(contract, ["schemaVersion", "id", "title", "designApproved", "planPath", "ambiguityPolicy",
    "maxFixLoops", "maxChangedFiles", "allowedPaths", "forbiddenPaths", "allowedWorkflowSkills",
    "acceptanceCriteria", "nonGoals", "targetTests", "deviceTestsRequired", "testPolicy", "verification"],
    require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) ? ["testPolicyReason", "recovery", "execution", "stageRecovery", "continuity", "modelContinuation", "buildPolicy", "revisionPolicy", ...(adaptation ? ['adaptation'] : [])] : contract.schemaVersion === 8 ? ["testPolicyReason", "recovery", "execution", "stageRecovery", "continuity", "modelContinuation"] : contract.schemaVersion === 7 ? ["testPolicyReason", "recovery", "execution", "stageRecovery"] : contract.schemaVersion === 6 ? ["testPolicyReason", "recovery", "execution"] : contract.schemaVersion === 5 ? ["testPolicyReason", "recovery"] : ["testPolicyReason"]), "Invalid inventory contract fields");
  assert(require("./contract-protocol.cjs").inventoryVersion(contract.schemaVersion) && /^TASK-[A-Z0-9-]+$/.test(contract.id), "Invalid inventory contract identity");
  require("./contract-protocol.cjs").buildMode(contract);
  if (contract.revisionPolicy !== undefined) {
    const p=contract.revisionPolicy;
    assert(require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) && fields(p,["version","maxCompatibilityRevisions","maxSupplementalRevisions","autoWithinScope"]) &&
      p.version===1 && Number.isInteger(p.maxCompatibilityRevisions) && p.maxCompatibilityRevisions>=0 && p.maxCompatibilityRevisions<=2 &&
      Number.isInteger(p.maxSupplementalRevisions) && p.maxSupplementalRevisions>=0 && p.maxSupplementalRevisions<=1 && typeof p.autoWithinScope==="boolean", "Invalid bounded revision policy");
  }
  if (contract.schemaVersion >= 5) require("./recovery.cjs").validateRecoveryPolicy(contract.recovery);
  if (contract.schemaVersion >= 6) require("./recovery.cjs").validateExecutionPolicy(contract.execution);
  if (contract.schemaVersion >= 7) require("./recovery.cjs").validateStageRecoveryPolicy(contract.stageRecovery);
  if (contract.schemaVersion === 8 || (require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) && contract.continuity !== undefined)) {
    const policy = contract.continuity;
    assert(fields(policy, ["version", "isolatedAutoIntegration", "planningRefresh", "planningInputs"]) && policy.version === 1 &&
      typeof policy.isolatedAutoIntegration === "boolean" && ["reject", "completedQueueTasks"].includes(policy.planningRefresh), "Invalid continuity policy");
    assert(Array.isArray(policy.planningInputs) && policy.planningInputs.length > 0 && policy.planningInputs.length <= 128 &&
      new Set(policy.planningInputs).size === policy.planningInputs.length && policy.planningInputs.every(p =>
        typeof p === "string" && p.length <= 512 && /^[A-Za-z0-9._/?*-]+$/.test(p) &&
        !p.startsWith("/") && !p.includes("..") && p.split("/").every(part => part && part !== "." && part !== ".git")), "Invalid planning inputs");
  }
  if (Object.hasOwn(contract, "modelContinuation")) {
    const p = contract.modelContinuation;
    assert(require("./contract-protocol.cjs").continuityVersion(contract.schemaVersion) && fields(p, ["version", "maxContinuations", "maxCalls", "maxElapsedMs", "stepLimit"]) &&
      p.version === 1 && Number.isInteger(p.maxContinuations) && p.maxContinuations >= 0 && p.maxContinuations <= 1 &&
      Number.isInteger(p.maxCalls) && p.maxCalls >= 1 && p.maxCalls <= 16 &&
      Number.isSafeInteger(p.maxElapsedMs) && p.maxElapsedMs >= 1000 && p.maxElapsedMs <= contract.execution.maxRunMs &&
      Number.isInteger(p.stepLimit) && p.stepLimit >= 1 && p.stepLimit <= 256, "Invalid bounded model continuation policy");
  }
  assert(text(contract.title) && contract.designApproved === true && contract.ambiguityPolicy === "BLOCKED", "An approved bounded design is required");
  assert(contract.planPath === `docs/plans/${contract.id}.md`, "Invalid task plan path");
  assert(Number.isInteger(contract.maxFixLoops) && contract.maxFixLoops >= 0 && contract.maxFixLoops <= 1, "Invalid fix-loop limit");
  assert(Number.isInteger(contract.maxChangedFiles) && contract.maxChangedFiles >= 1 && contract.maxChangedFiles <= 12, "Invalid file limit");
  for (const key of ["allowedPaths", "forbiddenPaths", "acceptanceCriteria", "nonGoals"])
    assert(Array.isArray(contract[key]) && contract[key].length > 0 && contract[key].every(text), `Invalid ${key}`);
  for (const path of [...contract.allowedPaths, ...contract.forbiddenPaths])
    assert(/^[A-Za-z0-9._/?*-]+$/.test(path) && !path.startsWith("/") && !path.includes(".."), "Unsafe contract path");
  for (const path of config.protectedPaths) {
    assert(!contract.allowedPaths.some(pattern => matchesPath(pattern, path)), `Allowed paths overlap protected path: ${path}`);
    assert(contract.forbiddenPaths.some(pattern => matchesPath(pattern, path)), `Forbidden paths must cover: ${path}`);
  }
  assert(JSON.stringify(contract.allowedWorkflowSkills) === JSON.stringify(["test-driven-development", "systematic-debugging", "verification-before-completion"].map(name => `android-orchestrator-${name}`)), "Invalid workflow skill allowlist");
  assert(typeof contract.deviceTestsRequired === "boolean" && contract.testPolicy === "required", "Inventory verification requires tests");
  assert(!contract.deviceTestsRequired || config.gradleVerification.deviceTestTasks?.length > 0,
    "Device tests are required by this contract but no device test tasks are available");
  assert(deviceVerification || config.unitTestsEnabled !== false, "Inventory verification requires unitTestsEnabled=true");
  assert(!Object.hasOwn(contract, "testPolicyReason") || typeof contract.testPolicyReason === "string", "Invalid test policy reason");
  assert(Array.isArray(contract.targetTests) && contract.targetTests.length > 0, "Focused tests are required");
  const targets = new Set();
  for (const target of contract.targetTests) {
    assert(fields(target, ["gradleTask", "filter"]) && /^(?::[A-Za-z0-9_.-]+)+$/.test(target.gradleTask), "Inventory verification requires a fully qualified Test task path");
    assert((deviceVerification ? config.gradleVerification.deviceTestTasks : config.gradleVerification.focusedTestTasks)?.includes(target.gradleTask), "Focused test task is not configured");
    assert(typeof target.filter === "string" && /^[A-Za-z0-9_.#$*-]+$/.test(target.filter), "Unsafe test filter");
    if (deviceVerification) assert(/^[A-Za-z_$][A-Za-z0-9_.$]*(?:#[A-Za-z_$][A-Za-z0-9_$]*)?$/.test(target.filter), 'Device filters require an exact class or method');
    const key = JSON.stringify([target.gradleTask, target.filter]);
    assert(!targets.has(key), "Focused test targets must be unique"); targets.add(key);
  }
  const verification = contract.verification;
  assert(fields(verification, ["version", "maxPreparationFixes", "cases", "inventory"], ["criteriaEvidence", "supplementalTests", "scope", ...(require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) ? ["compatibility"] : [])]) && verification.version === 2, "Inventory verification requires verification version 2 with explicit inventory policy");
  if (Object.hasOwn(verification, "scope")) {
    assert(contract.schemaVersion >= 7, "Impact verification requires V7 execution and recovery approval");
    require("./project.cjs").validateVerificationScope(verification.scope);
    assert(config.androidProject?.capabilities, "Impact verification requires refreshed Gradle discovery");
  }
  if (verification.compatibility !== undefined) {
    const policy = verification.compatibility;
    assert(require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) && fields(policy, ["version", "maxAttempts", "runtimeDiscovery"]) &&
      policy.version === 1 && Number.isInteger(policy.maxAttempts) && policy.maxAttempts >= 0 && policy.maxAttempts <= 2 &&
      ["none", "approvedTargets"].includes(policy.runtimeDiscovery), "Invalid finite compatibility policy");
  }
  const bounded = verification.scope?.version === 3;
  assert(!require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion) || bounded, "V9 requires bounded verification scope");
  const baselineExecuted = !bounded || verification.scope.baseline === "execute";
  assert(!preservation || baselineExecuted, 'Preservation requires an executed passing baseline');
  if (bounded) {
    require("./bounded-scope.cjs").validateTargets(contract.targetTests, "targetTests", false);
    assert(!Object.hasOwn(verification, "supplementalTests"), "Bounded verification requires supplemental tests to be included in the approved targets; runtime scope expansion is not allowed");
  }
  if (Object.hasOwn(verification, "supplementalTests")) assert(fields(verification.supplementalTests, ["mode", "maxRevisions"]) &&
    verification.supplementalTests.mode === "baselinePassingNewFiles" && verification.supplementalTests.maxRevisions === 1,
    "Supplemental tests require explicit baselinePassingNewFiles authorization and one revision");
  assert(Number.isInteger(verification.maxPreparationFixes) && verification.maxPreparationFixes >= 0 && verification.maxPreparationFixes <= 1, "Invalid preparation retry budget");
  const policy = verification.inventory;
  assert(fields(policy, ["mode", "existingSkips", "emptyBaseline"]) && policy.mode === "focusedBaseline" &&
    ["reject", "preserve"].includes(policy.existingSkips) && ["reject", "allow"].includes(policy.emptyBaseline), "Invalid inventory coverage, existing-skip or empty-baseline policy");
  assert(Array.isArray(verification.cases) && verification.cases.length > 0, "Behavior cases are required");
  const ids = new Set(), identities = new Set();
  for (const item of verification.cases) {
    assert(fields(item, ["id", "criterion", "intent", "before", "after", "source", "test"], ["expectedFailure"]), "Invalid behavior case fields");
    assert(typeof item.id === "string" && /^[A-Z][A-Z0-9-]{2,63}$/.test(item.id) && !ids.has(item.id), "Behavior IDs must be unique and stable"); ids.add(item.id);
    assert(Number.isInteger(item.criterion) && item.criterion >= 1 && item.criterion <= contract.acceptanceCriteria.length && item.after === "pass", "Invalid behavior criterion or GREEN expectation");
    assert(fields(item.test, ["target", "className", "name"]) && Number.isInteger(item.test.target) && item.test.target >= 0 &&
      item.test.target < contract.targetTests.length && text(item.test.className) && text(item.test.name), "Invalid exact test identity (include each parameter instance)");
    const key = identity({ taskPath: contract.targetTests[item.test.target].gradleTask, ...item.test });
    assert(!identities.has(key), "Behavior identities overlap across target filters"); identities.add(key);
    if (item.intent === "preserve") assert(item.before === "pass" && (baselineExecuted ? ["existingTest", "baselineCapture", "measuredFact"].includes(item.source) : item.source === "existingTest") && !Object.hasOwn(item, "expectedFailure"),
      baselineExecuted ? "Preserved behavior must pass on a measured baseline" : "Snapshot-only baseline requires existingTest preservation checked during RED; measured baseline claims are not allowed");
    else if (item.intent === "change") assert(item.before === "fail" && item.source === "userRequirement" && object(item.expectedFailure), "Changed behavior requires an approved expected failure");
    else assert(item.intent === "observe" && item.before === "observe" && ["userRequirement", "existingTest", "baselineCapture", "measuredFact"].includes(item.source), "Invalid observed behavior");
    if (Object.hasOwn(item, "expectedFailure")) {
      const failure = item.expectedFailure;
      const origin = failure.origin;
      const structuredOrigin = fields(origin, ["className", "methodName"], ["fileName", "lineNumber"]) &&
        text(origin.className) && /^[A-Za-z_$][A-Za-z0-9_.$]*$/.test(origin.className) && text(origin.methodName) &&
        !/[().]/.test(origin.methodName) && (!Object.hasOwn(origin, "fileName") || text(origin.fileName) && !/[\\/]/.test(origin.fileName)) &&
        (!Object.hasOwn(origin, "lineNumber") || Object.hasOwn(origin, "fileName") && Number.isSafeInteger(origin.lineNumber) && origin.lineNumber > 0);
      assert(fields(failure, ["type", "origin"], ["messageIncludes"]) && text(failure.type) &&
        (structuredOrigin || text(origin) && origin.length >= 12) &&
        (!Object.hasOwn(failure, "messageIncludes") || (text(failure.messageIncludes) && failure.messageIncludes.length >= 3)), "Invalid expected failure");
    }
  }
  if (preservation) assert(verification.cases.every(item => item.intent === 'preserve'), 'Preservation cannot contain changed or observed behavior');
  else assert(verification.cases.some(item => item.intent === "change"), "At least one changed behavior must provide genuine RED");
  const covered = new Set(verification.cases.map(item => item.criterion));
  if (Object.hasOwn(verification, "criteriaEvidence")) {
    assert(Array.isArray(verification.criteriaEvidence), "Invalid criterion evidence mapping");
    const explicit = new Set();
    const v10Evidence = require("./contract-protocol.cjs").adaptationVersion(contract.schemaVersion);
    for (const evidence of verification.criteriaEvidence) {
      assert(fields(evidence, ["criterion", "kind", "references", ...(v10Evidence ? ["obligation"] : [])]) && Number.isInteger(evidence.criterion) &&
        evidence.criterion >= 1 && evidence.criterion <= contract.acceptanceCriteria.length && !explicit.has(evidence.criterion), "Invalid or duplicate criterion evidence");
      explicit.add(evidence.criterion);
      assert(Array.isArray(evidence.references) && evidence.references.length > 0 && new Set(evidence.references).size === evidence.references.length, "Criterion evidence requires unique references");
      if (v10Evidence) {
        assert(evidence.obligation === (evidence.kind === "build" ? "compile" : "behavior") &&
          (evidence.kind === "behavior" || evidence.kind === "build" || deviceVerification && evidence.kind === "device"),
        "V10 criterion evidence requires an applicable behavior or compile obligation");
        if (evidence.kind === "behavior") assert(evidence.references.every(ref =>
          verification.cases.some(item => item.id === ref && item.criterion === evidence.criterion)),
        "Behavior evidence must reference a case for the same acceptance criterion");
        if (evidence.kind === "build") assert(evidence.references.every(ref =>
          verification.scope?.tasks?.assembleTasks?.includes(ref) &&
          adaptation.commands.some(command => command.purpose === "auxiliary" && command.kind === "assemble" && command.task === ref)),
        "Compile evidence must reference a selected and sealed assemble task");
      }
      const available = evidence.kind === "behavior" ? [...ids] : evidence.kind === "build" ? config.gradleVerification.assembleTasks :
        evidence.kind === "lint" && config.lintEnabled === true ? config.gradleVerification.lintTasks :
        evidence.kind === "device" && contract.deviceTestsRequired ? config.gradleVerification.deviceTestTasks : undefined;
      assert(Array.isArray(available) && evidence.references.every(ref => available.includes(ref)), "Criterion evidence must reference approved behavior cases or mandatory enabled verification tasks");
      covered.add(evidence.criterion);
    }
  }
  assert(contract.acceptanceCriteria.every((_, index) => covered.has(index + 1)), "Every acceptance criterion requires an explicit behavior or verification evidence mapping");
  if (bounded) {
    const project = require("./project.cjs");
    require("./bounded-scope.cjs").selectBoundedVerification(config, contract, [], true, {
      concreteBuilds: project.concreteBuilds, sourceMatchesVariant: project.sourceMatchesVariant
    });
  }
  const templateText = JSON.stringify(contract, (key, value) => key === "type" &&
    value === "org.gradle.internal.serialize.PlaceholderAssertionError" ? "gradle-serialized-assertion" : value);
  assert(!/replace with|TASK-EXAMPLE|\btodo\b|\btbd\b|placeholder/i.test(templateText), "Contract contains placeholders");
}
module.exports = { validateContract, identity, matchesPath, assert };
if (require.main === module) {
  try { const fs = require("node:fs"); validateContract(JSON.parse(fs.readFileSync(process.argv[2], "utf8")), JSON.parse(fs.readFileSync(process.argv[3], "utf8"))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
