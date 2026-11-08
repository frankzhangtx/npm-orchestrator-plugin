"use strict";

// AndroidJUnitRunner raw instrumentation protocol, consumed only from a fresh
// adb invocation. No XML, cached report or caller-supplied event stream is used.
const crypto = require("node:crypto");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fields = (value, required) => object(value) && Object.keys(value).length === required.length && required.every(key => Object.hasOwn(value, key));
const qualified = value => typeof value === "string" && /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(value);
const packageName = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value);
const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };
const assert = (condition, code, message) => { if (!condition) fail(code, message); };
const fingerprint = value => crypto.createHash("sha256").update(value).digest("hex");

function validateDevicePolicy(policy) {
  assert(fields(policy, ["serial", "runner", "applicationId", "testApplicationId"]), "DEVICE_POLICY_INVALID", "Device policy requires exact serial, runner and application identifiers");
  assert(typeof policy.serial === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(policy.serial), "DEVICE_POLICY_INVALID", "Device serial must be exact and cannot contain shell syntax");
  assert(qualified(policy.runner) && packageName(policy.applicationId) && packageName(policy.testApplicationId) && policy.applicationId !== policy.testApplicationId,
    "DEVICE_POLICY_INVALID", "Device runner and application identifiers must be exact and distinct");
  return policy;
}

function parseFilter(filter) {
  assert(typeof filter === "string" && filter.length <= 512, "DEVICE_POLICY_INVALID", "A bounded exact device class or method is required");
  const values = filter.split("#");
  assert(values.length <= 2 && qualified(values[0]) && (values.length === 1 || /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(values[1])),
    "DEVICE_POLICY_INVALID", "Device filters must be an exact class or Class#method; no wildcards or parameter expressions");
  return { className: values[0], methodName: values[1] ?? null };
}

function validateDeviceTargets(targets) {
  assert(Array.isArray(targets) && targets.length > 0 && targets.length <= 128, "DEVICE_POLICY_INVALID", "At least one bounded device target is required");
  const seen = new Set(), classes = new Map();
  for (const target of targets) {
    assert(fields(target, ["gradleTask", "filter"]) && typeof target.gradleTask === "string" && /^(?::[A-Za-z0-9_.-]+)+$/.test(target.gradleTask),
      "DEVICE_POLICY_INVALID", "Device targets require exact configured task identities");
    const parsed = parseFilter(target.filter), key = JSON.stringify([target.gradleTask, target.filter]);
    assert(!seen.has(key), "DEVICE_POLICY_INVALID", "Duplicate device target"); seen.add(key);
    const classKey = JSON.stringify([target.gradleTask, parsed.className]);
    const methods = classes.get(classKey) ?? [];
    assert(!methods.includes(null) && (parsed.methodName !== null || methods.length === 0), "DEVICE_POLICY_INVALID", "Overlapping class and method filters are not allowed");
    methods.push(parsed.methodName); classes.set(classKey, methods);
  }
  assert(new Set(targets.map(target => target.gradleTask)).size === 1, "DEVICE_POLICY_INVALID", "Each device collection binds one concrete variant task and one installed artifact pair");
  return targets;
}

function matchesDeviceFilter(filter, className, name) {
  const parsed = parseFilter(filter);
  // Parameter identities remain distinct in the evidence. A method filter
  // selects its instances; the contract evaluator must approve each instance.
  return parsed.className === className && (parsed.methodName === null || parsed.methodName === name.replace(/\[[^\]]*\]$/, ""));
}

function validateRequest(request) {
  assert(object(request) && typeof request.runId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(request.runId),
    "DEVICE_POLICY_INVALID", "Device collection requires a fresh run UUID");
  assert(["baseline", "red", "green"].includes(request.phase), "DEVICE_POLICY_INVALID", "Unknown device verification phase");
  validateDevicePolicy(request.device); validateDeviceTargets(request.targets);
  assert(Array.isArray(request.sourceRoots) && request.sourceRoots.length > 0 && request.sourceRoots.every(root => typeof root === "string" && root.length > 0),
    "DEVICE_POLICY_INVALID", "Device collection requires discovered source roots");
  return request;
}

function failureFromStack(trace) {
  assert(typeof trace === "string" && trace.trim().length > 0, "INCOMPLETE_COLLECTION", "A failed device test did not report its failure stack");
  const lines = trace.replace(/\r\n/g, "\n").split("\n");
  const first = lines.shift().trim();
  const match = /^([A-Za-z_$][A-Za-z0-9_.$]*)(?::\s?(.*))?$/.exec(first);
  assert(match, "INCOMPLETE_COLLECTION", "Device failure type cannot be established");
  const stack = [];
  for (const line of lines) {
    if (/^\s*(?:Caused by:|Suppressed:)/.test(line)) break;
    const frame = /^\s*at\s+(.+)$/.exec(line);
    if (frame) stack.push(frame[1]);
  }
  assert(stack.length > 0, "INCOMPLETE_COLLECTION", "Device failure has no usable origin stack");
  return { type: match[1], message: match[2] ?? "", stack };
}

function parseInstrumentation(stdout, request) {
  validateRequest(request);
  assert(typeof stdout === "string" && Buffer.byteLength(stdout) <= 32 * 1024 * 1024 && !stdout.includes("\0"), "INCOMPLETE_COLLECTION", "Invalid or excessive instrumentation output");
  assert(!/(?:^|\n)(?:INSTRUMENTATION_FAILED:|Error:|error:)/.test(stdout) && !/Process crashed (?:before|while)/.test(stdout),
    "EXECUTION_FAILURE", "Instrumentation reported a runner, transport or process failure");
  const taskPath = request.targets[0].gradleTask;
  const filters = request.targets.map(target => target.filter).sort();
  const cases = [], identities = new Set();
  let bundle = {}, resultBundle = {}, previous = null, pending = null, total = null, finalCode = null;
  const number = (value, name) => {
    assert(typeof value === "string" && /^[1-9][0-9]*$/.test(value) && Number(value) <= 100000, "INCOMPLETE_COLLECTION", `Invalid instrumentation ${name}`);
    return Number(value);
  };
  for (const line of stdout.replace(/\r\n/g, "\n").split("\n")) {
    let match;
    if ((match = /^INSTRUMENTATION_STATUS: ([A-Za-z0-9_.]+)=(.*)$/.exec(line))) {
      assert(finalCode === null && !Object.hasOwn(bundle, match[1]), "INCOMPLETE_COLLECTION", "Repeated or late instrumentation status field");
      bundle[match[1]] = match[2]; previous = { type: "status", key: match[1] };
    } else if ((match = /^INSTRUMENTATION_STATUS_CODE: (-?[0-9]+)$/.exec(line))) {
      assert(finalCode === null, "INCOMPLETE_COLLECTION", "Instrumentation status after final completion");
      const code = Number(match[1]), current = number(bundle.current, "current"), count = number(bundle.numtests, "numtests");
      assert(qualified(bundle.class) && typeof bundle.test === "string" && bundle.test.length > 0 && bundle.test.length <= 512 && !/[\r\n\0]/.test(bundle.test),
        "INCOMPLETE_COLLECTION", "Device test identity is missing or malformed");
      assert(request.targets.some(target => matchesDeviceFilter(target.filter, bundle.class, bundle.test)), "COVERAGE_MISMATCH", "Device executed a case outside the sealed filters");
      assert(total === null || total === count, "INCOMPLETE_COLLECTION", "Instrumentation test count changed during execution"); total = count;
      const key = JSON.stringify([bundle.class, bundle.test]);
      if (code === 1) {
        assert(pending === null && current === cases.length + 1 && !identities.has(key), "INCOMPLETE_COLLECTION", "Repeated, overlapping or unordered device test start");
        pending = { key, current, className: bundle.class, name: bundle.test };
      } else {
        assert([0, -1, -2, -3, -4].includes(code) && pending && pending.key === key && pending.current === current,
          "INCOMPLETE_COLLECTION", "Device completion has no matching test start");
        const result = code === 0 ? "SUCCESS" : code === -3 || code === -4 ? "SKIPPED" : "FAILURE";
        if (result === "SUCCESS") assert(!bundle.stack, "INCOMPLETE_COLLECTION", "Successful device result contains a failure stack");
        cases.push({ taskPath, className: bundle.class, name: bundle.test, displayName: `${bundle.test}(${bundle.class})`,
          result, failures: result === "FAILURE" ? [failureFromStack(bundle.stack)] : [] });
        identities.add(key); pending = null;
      }
      bundle = {}; previous = null;
    } else if ((match = /^INSTRUMENTATION_RESULT: ([A-Za-z0-9_.]+)=(.*)$/.exec(line))) {
      assert(finalCode === null && Object.keys(bundle).length === 0 && !Object.hasOwn(resultBundle, match[1]), "INCOMPLETE_COLLECTION", "Repeated or malformed instrumentation result field");
      resultBundle[match[1]] = match[2]; previous = { type: "result", key: match[1] };
    } else if ((match = /^INSTRUMENTATION_CODE: (-?[0-9]+)$/.exec(line))) {
      assert(finalCode === null && Object.keys(bundle).length === 0, "INCOMPLETE_COLLECTION", "Repeated or unfinished instrumentation completion");
      finalCode = Number(match[1]); previous = null;
    } else if (/^INSTRUMENTATION_(?:STATUS|RESULT|CODE)/.test(line)) {
      fail("INCOMPLETE_COLLECTION", "Malformed instrumentation protocol record");
    } else if (previous && line !== "") {
      const target = previous.type === "status" ? bundle : resultBundle;
      target[previous.key] += `\n${line}`;
    }
  }
  assert(finalCode === -1 && pending === null && Object.keys(bundle).length === 0 && !resultBundle.shortMsg && !resultBundle.longMsg && !resultBundle.Error,
    "INCOMPLETE_COLLECTION", "Instrumentation did not complete successfully or reported a runner failure");
  assert(total !== null && total > 0 && cases.length === total, "INCOMPLETE_COLLECTION", "Instrumentation completion omitted cases or contained no actual tests");
  const events = [
    { kind: "start", phase: request.phase, executionKind: "adb-instrumentation", deviceSerial: request.device.serial },
    { kind: "task", taskPath, filters, sourceRoots: request.sourceRoots, testClassesDirs: [], executionKind: "adb-instrumentation" },
    ...cases.map(item => ({ kind: "case", ...item })),
    { kind: "suite", taskPath, tests: cases.length, failures: cases.filter(item => item.result === "FAILURE").length, skipped: cases.filter(item => item.result === "SKIPPED").length },
    { kind: "taskEnd", taskPath, executed: true, skipped: false, noSource: false, upToDate: false, failure: null, executionKind: "adb-instrumentation" },
    { kind: "end", failure: null, instrumentationCode: finalCode, transcriptSha256: fingerprint(stdout) },
  ].map(item => ({ ...item, runId: request.runId }));
  return { events, cases, transcriptSha256: fingerprint(stdout), instrumentationCode: finalCode };
}

module.exports = { validateDevicePolicy, validateDeviceTargets, validateRequest, parseFilter, matchesDeviceFilter, failureFromStack, parseInstrumentation };
