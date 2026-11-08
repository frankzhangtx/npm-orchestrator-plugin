"use strict";

const protocol = require('./contract-protocol.cjs');
const { createHash } = require('node:crypto');
const assert = (value, message) => { if (!value) throw new Error(`Invalid adaptation contract: ${message}`); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, required, optional = []) => object(value) && required.every(k => Object.hasOwn(value, k)) &&
  Object.keys(value).every(k => required.includes(k) || optional.includes(k));
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identifier = value => typeof value === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(value);
const taskPath = value => typeof value === 'string' && /^(?::[A-Za-z0-9_.-]+)+$/.test(value);
const exactFilter = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[A-Za-z0-9_.$#-]+$/.test(value);
const relativeRoot = value => value === '.' || typeof value === 'string' && value.length > 0 &&
  !value.startsWith('/') && !value.includes('\\') && value.split('/').every(part => part && part !== '.' && part !== '..');
function validateCommands(commands, policy, contract) {
  assert(Array.isArray(commands) && commands.length > 0 && commands.length <= 512,
    'structured commands are required');
  const observed = new Set(), behavior = new Set(), auxiliary = new Set();
  const expectedTargets = [...contract.targetTests, ...(contract.verification?.scope?.regressionTests ?? [])];
  const expectedAuxiliary = ['assembleTasks', 'lintTasks'].flatMap(group => contract.verification?.scope?.tasks?.[group] ?? []);
  for (const command of commands) {
    assert(fields(command, ['version', 'purpose', 'criterionId', 'buildId', 'targetBuildRoot',
      'invocationBuildRoot', 'wrapper', 'task', 'localTask', 'kind', 'filter', 'args', 'environmentKeys']) &&
      command.version === 1 && ['behavior', 'auxiliary'].includes(command.purpose) &&
      (command.criterionId === null || typeof command.criterionId === 'string' && /^[A-Z][A-Z0-9_-]{1,63}$/.test(command.criterionId)) &&
      (command.buildId === ':' || taskPath(command.buildId)) && taskPath(command.task) && taskPath(command.localTask) &&
      command.task === (command.buildId === ':' ? command.localTask : command.buildId + command.localTask) &&
      relativeRoot(command.targetBuildRoot) && relativeRoot(command.invocationBuildRoot) &&
      command.wrapper === (command.invocationBuildRoot === '.' ? 'gradlew' : command.invocationBuildRoot + '/gradlew') &&
      ['unit', 'device', 'assemble', 'lint'].includes(command.kind) &&
      (command.filter === null || exactFilter(command.filter)) &&
      Array.isArray(command.environmentKeys) && command.environmentKeys.every(key => policy.allowedEnvironmentKeys.includes(key)) &&
      new Set(command.environmentKeys).size === command.environmentKeys.length &&
      command.environmentKeys.every((key, index, keys) => index === 0 || keys[index - 1] < key),
    'invalid structured command identity or environment references');
    const filterArgs = command.filter === null ? [] : command.kind === 'unit' ? ['--tests', command.filter] :
      [`-Pandroid.testInstrumentationRunnerArguments.class=${command.filter}`];
    assert(Array.isArray(command.args) && JSON.stringify(command.args) === JSON.stringify([
      command.task, ...filterArgs, '--no-configuration-cache', '--console=plain']),
    'structured command arguments changed');
    assert(policy.allowedTaskPaths.includes(command.task) && policy.enabledKinds.includes(command.kind),
      'structured command exceeds project policy');
    const key = JSON.stringify([command.purpose, command.criterionId, command.task, command.filter]);
    assert(!observed.has(key), 'duplicate structured command'); observed.add(key);
    if (command.purpose === 'behavior') {
      assert(['unit', 'device'].includes(command.kind) && command.filter !== null && command.criterionId !== null,
        'behavior command requires an exact test target');
      const approvedCase = contract.verification?.cases?.some(item => item.id === command.criterionId &&
        Number.isInteger(item.test?.target) &&
        contract.targetTests[item.test.target]?.gradleTask === command.task &&
        contract.targetTests[item.test.target]?.filter === command.filter);
      const regression = contract.verification?.scope?.regressionTests?.some(target =>
        target.gradleTask === command.task && target.filter === command.filter);
      assert(approvedCase || regression,
        'behavior command criterion ID does not match an approved case and test target');
      behavior.add(JSON.stringify([command.task, command.filter]));
    } else {
      assert(['assemble', 'lint'].includes(command.kind) && command.filter === null && command.criterionId === null,
        'auxiliary command requires an approved build or lint task');
      auxiliary.add(command.task);
    }
  }
  assert(expectedTargets.every(target => behavior.has(JSON.stringify([target.gradleTask, target.filter]))) &&
    [...behavior].every(key => expectedTargets.some(target => key === JSON.stringify([target.gradleTask, target.filter]))),
  'structured behavior commands differ from approved test targets');
  assert(expectedAuxiliary.every(task => auxiliary.has(task)) &&
    [...auxiliary].every(task => expectedAuxiliary.includes(task)),
  'structured auxiliary commands differ from approved build tasks');
}
function verificationPlanDigest(contract) {
  return createHash('sha256').update(JSON.stringify({
    taskKind: contract.adaptation?.taskKind,
    verificationKind: contract.adaptation?.verificationKind,
    acceptanceCriteria: contract.acceptanceCriteria,
    targetTests: contract.targetTests,
    verification: contract.verification,
    deviceTestsRequired: contract.deviceTestsRequired,
    buildPolicy: contract.buildPolicy,
    commandsSha256: contract.adaptation?.commandsSha256,
  })).digest('hex');
}
function validateProjectPolicy(policy) {
  const path = value => typeof value === 'string' && /^(?::[A-Za-z0-9_.-]+)+$/.test(value);
  const environment = value => typeof value === 'string' && /^[A-Z_][A-Z0-9_]{0,127}$/.test(value);
  assert(fields(policy, ['version', 'projectIdentity', 'buildMode', 'allowedTaskPaths', 'allowedEnvironmentKeys', 'enabledKinds']) &&
    policy.version === 1 && typeof policy.projectIdentity === 'string' && policy.projectIdentity.length > 0 &&
    ['compatible', 'strict'].includes(policy.buildMode) &&
    Array.isArray(policy.allowedTaskPaths) && policy.allowedTaskPaths.length <= 10000 &&
    policy.allowedTaskPaths.every(path) && new Set(policy.allowedTaskPaths).size === policy.allowedTaskPaths.length &&
    Array.isArray(policy.allowedEnvironmentKeys) && policy.allowedEnvironmentKeys.length <= 128 &&
    policy.allowedEnvironmentKeys.every(environment) && new Set(policy.allowedEnvironmentKeys).size === policy.allowedEnvironmentKeys.length &&
    Array.isArray(policy.enabledKinds) && policy.enabledKinds.length <= 4 &&
    policy.enabledKinds.every(kind => ['unit', 'device', 'assemble', 'lint'].includes(kind)) &&
    new Set(policy.enabledKinds).size === policy.enabledKinds.length, 'invalid project verification policy');
  return policy;
}

function validateAdaptation(contract) {
  if (!protocol.adaptationVersion(contract.schemaVersion)) {
    assert(!Object.hasOwn(contract, 'adaptation'), 'adaptation requires a new V10 approval');
    return null;
  }
  const value = contract.adaptation;
  assert(value, 'V10 requires an explicit adaptation snapshot');
  assert(fields(value, ['version', 'profileSha256', 'inputFingerprint', 'projectPolicy', 'policySha256', 'verificationPlanSha256',
    'adapterIds', 'taskKind', 'verificationKind', 'commands', 'commandsSha256'], ['device']), 'unexpected snapshot fields');
  assert(value.version === 1 && sha(value.profileSha256) && sha(value.inputFingerprint) &&
    sha(value.policySha256) && sha(value.verificationPlanSha256) && sha(value.commandsSha256),
    'invalid profile, policy or verification digest');
  validateProjectPolicy(value.projectPolicy);
  assert(value.policySha256 === createHash('sha256').update(JSON.stringify(value.projectPolicy)).digest('hex'),
    'project policy digest changed after adaptation approval');
  if (contract.buildPolicy) assert(value.projectPolicy.buildMode ===
    (contract.buildPolicy.buildTaskAllowlistEnabled ? 'strict' : 'compatible'),
  'project verification policy and contract build mode differ');
  if (Array.isArray(contract.targetTests)) assert(contract.targetTests.every(target =>
    value.projectPolicy.allowedTaskPaths.includes(target.gradleTask)), 'target test is outside project verification policy');
  const scope = contract.verification?.scope;
  if (scope) {
    const selected = [...(scope.regressionTests ?? []).map(target => target.gradleTask),
      ...Object.values(scope.tasks ?? {}).flat()];
    assert(selected.every(task => value.projectPolicy.allowedTaskPaths.includes(task)),
      'selected verification task is outside project verification policy');
  }
  assert(value.projectPolicy.enabledKinds.includes(value.verificationKind === 'device' ? 'device' : 'unit'),
    'verification kind is outside project verification policy');
  assert(value.verificationPlanSha256 === verificationPlanDigest(contract), 'verification plan changed after adaptation approval');
  validateCommands(value.commands, value.projectPolicy, contract);
  assert(value.commands.filter(command => command.purpose === 'behavior').every(command =>
    command.kind === (value.verificationKind === 'device' ? 'device' : 'unit')),
  'behavior commands differ from the approved verification kind');
  assert(value.commandsSha256 === createHash('sha256').update(JSON.stringify(value.commands)).digest('hex'),
    'structured command digest changed after approval');
  assert(Array.isArray(value.adapterIds) && value.adapterIds.length > 0 && value.adapterIds.length <= 32 &&
    value.adapterIds.every(id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id)) &&
    new Set(value.adapterIds).size === value.adapterIds.length, 'invalid or duplicate adapter identities');
  assert(['behavior-change', 'preservation'].includes(value.taskKind), 'unknown task kind');
  assert(['jvm', 'device'].includes(value.verificationKind), 'unknown verification kind');
  if (value.verificationKind === 'device') {
    assert(contract.deviceTestsRequired === true, 'device verification requires deviceTestsRequired=true');
    const device = value.device;
    assert(fields(device, ['serial', 'runner', 'applicationId', 'testApplicationId']) &&
      typeof device.serial === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(device.serial) &&
      identifier(device.runner) && identifier(device.applicationId) && identifier(device.testApplicationId) &&
      device.applicationId !== device.testApplicationId, 'invalid exact device/runner/package identity');
  } else assert(!Object.hasOwn(value, 'device'), 'JVM verification cannot acquire device authority');
  return value;
}

function isDeviceContract(contract) {
  return protocol.adaptationVersion(contract.schemaVersion) && validateAdaptation(contract).verificationKind === 'device';
}
function isPreservationContract(contract) {
  return protocol.adaptationVersion(contract.schemaVersion) && validateAdaptation(contract).taskKind === 'preservation';
}
module.exports = { validateAdaptation, verificationPlanDigest, isDeviceContract, isPreservationContract };
