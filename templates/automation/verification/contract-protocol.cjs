"use strict";
const inventoryVersion = version => [4, 5, 6, 7, 8, 9, 10].includes(version);
const continuityVersion = version => [8, 9, 10].includes(version);
const buildPolicyVersion = version => [9, 10].includes(version);
const adaptationVersion = version => version === 10;
const assert = (ok, message) => { if (!ok) throw new Error(message); };
function configuredBuildMode(config) {
  const enabled = config.buildTaskAllowlistEnabled ?? false;
  assert(typeof enabled === "boolean", "buildTaskAllowlistEnabled must be boolean");
  return enabled;
}
// Execution must never consult mutable configuration to change sealed authority.
function buildMode(contract) {
  if (!buildPolicyVersion(contract.schemaVersion)) {
    assert(contract.buildPolicy === undefined, "Build policy requires a new V9 approval");
    return "legacyStrict";
  }
  const p = contract.buildPolicy;
  assert(p && Object.keys(p).sort().join() === "buildTaskAllowlistEnabled,policySha256,rules,version" &&
    p.version === 1 && typeof p.buildTaskAllowlistEnabled === "boolean" && Array.isArray(p.rules) && p.rules.length <= 256,
    "V9 requires an explicit sealed build policy");
  if (!p.buildTaskAllowlistEnabled) {
    assert(p.policySha256 === null && p.rules.length === 0, "Compatibility mode does not grant explicit cleanup rules");
    return "compatible";
  }
  assert(typeof p.policySha256 === "string" && /^[a-f0-9]{64}$/.test(p.policySha256), "Allowlist policy requires its source digest");
  assert(p.rules.length > 0 && p.rules.length <= 64 && p.rules.every(rule => rule &&
    Object.keys(rule).sort().join() === "entryTasks,sha256,stage" && ["focused","build","prepare"].includes(rule.stage) &&
    Array.isArray(rule.entryTasks) && rule.entryTasks.length > 0 && rule.entryTasks.length <= 32 &&
    rule.entryTasks.every(task => typeof task === "string" && /^(?::[A-Za-z0-9_.-]+)+$/.test(task)) &&
    /^[a-f0-9]{64}$/.test(rule.sha256)), "Allowlist requires exact stage closure snapshots");
  return "allowlist";
}
module.exports = { inventoryVersion, continuityVersion, buildPolicyVersion, adaptationVersion, configuredBuildMode, buildMode };
