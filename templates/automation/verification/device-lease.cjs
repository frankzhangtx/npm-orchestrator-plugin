"use strict";

const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
function regularDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail("DEVICE_OWNERSHIP_FAILURE", "Device lease directory must be an ordinary directory");
}
function readOwner(directory) {
  regularDirectory(directory);
  const file = path.join(directory, "owner.json"), stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) fail("DEVICE_OWNERSHIP_FAILURE", "Device lease owner is not an ordinary file");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function acquireDeviceLease(policy, runId, options = {}) {
  require("./device-instrumentation.cjs").validateDevicePolicy(policy);
  if (typeof runId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(runId)) fail("DEVICE_POLICY_INVALID", "Device lease requires a run UUID");
  const env = options.env ?? process.env;
  const root = options.leaseDirectory ?? path.join(fs.realpathSync(os.tmpdir()), "opencode-android-orchestrator-device-leases");
  if (!path.isAbsolute(root)) fail("DEVICE_POLICY_INVALID", "Device lease root must be absolute");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 }); regularDirectory(root);
  const endpointSha256 = hash(JSON.stringify([env.ADB_SERVER_SOCKET ?? null, env.ANDROID_ADB_SERVER_PORT ?? "5037", policy.serial]));
  const directory = path.join(root, endpointSha256);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if (error.code === "EEXIST") fail("DEVICE_BUSY", "Device has an existing execution lease; inspect ownership and recovery before reuse"); throw error; }
  const owner = { version: 1, token: crypto.randomUUID(), runId, serial: policy.serial, endpointSha256,
    pid: process.pid, processStartedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(), createdAt: new Date().toISOString() };
  try { fs.writeFileSync(path.join(directory, "owner.json"), JSON.stringify(owner) + "\n", { flag: "wx", mode: 0o600 }); }
  catch (error) { try { fs.rmdirSync(directory); } catch {} throw error; }
  return { directory, owner };
}
function releaseDeviceLease(handle, proof) {
  if (!handle || typeof handle.directory !== "string" || !handle.owner) fail("DEVICE_OWNERSHIP_FAILURE", "Missing device lease handle");
  const actual = readOwner(handle.directory);
  if (JSON.stringify(actual) !== JSON.stringify(handle.owner)) fail("DEVICE_OWNERSHIP_FAILURE", "Device lease belongs to another execution or has changed");
  // Recovery callers must first observe the remote process/resource, retain
  // that tool evidence, and supply its digest. A local adb exit is not proof.
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const owned = actual.pid === process.pid;
  const valid = proof && proof.runId === actual.runId && (
    proof.kind === "not-started" && owned && proof.instrumentationStarted === false ||
    proof.kind === "instrumentation-completed" && owned && proof.processExitCode === 0 && proof.instrumentationCode === -1 && digest(proof.transcriptSha256) ||
    ["owned-emulator-exited", "instrumentation-absent"].includes(proof.kind) && proof.terminationConfirmed === true &&
      proof.serial === actual.serial && digest(proof.observationSha256) && typeof proof.observedAt === "string" && Number.isFinite(Date.parse(proof.observedAt))
  );
  if (!valid) fail("DEVICE_OWNERSHIP_FAILURE", "Releasing a device requires matching execution ownership and remote termination evidence");
  const entries = fs.readdirSync(handle.directory);
  if (entries.length !== 1 || entries[0] !== "owner.json") fail("DEVICE_OWNERSHIP_FAILURE", "Device lease contains unexpected state; retain it for recovery");
  fs.unlinkSync(path.join(handle.directory, "owner.json")); fs.rmdirSync(handle.directory);
  return { released: true, runId: actual.runId, endpointSha256: actual.endpointSha256 };
}
module.exports = { acquireDeviceLease, releaseDeviceLease };
