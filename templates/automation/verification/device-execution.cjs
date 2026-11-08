"use strict";

const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const crypto = require("node:crypto");
const {validateRequest,parseInstrumentation} = require("./device-instrumentation.cjs");
const {acquireDeviceLease,releaseDeviceLease} = require("./device-lease.cjs");
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const fail = (code,message) => {const error=new Error(message);error.code=code;throw error;};

/** Runs only an already installed, exactly identified test package. APK
 * installation and build attestation belong to the caller's sealed stage. */
function runInstalledInstrumentation(request, options) {
  validateRequest(request);
  if (!options || typeof options.adbExecutable !== "string" || !path.isAbsolute(options.adbExecutable) ||
      typeof options.directory !== "string" || !path.isAbsolute(options.directory) ||
      !Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 86400000)
    fail("DEVICE_POLICY_INVALID", "Device execution requires an absolute adb path, attempt directory and bounded timeout");
  const run = options.runProcess ?? ((args,timeoutMs) => cp.spawnSync(options.adbExecutable,args,
    {encoding:"utf8",timeout:timeoutMs,maxBuffer:32*1024*1024,env:options.environment ?? process.env}));
  const serial=request.device.serial;
  const call=(args,timeoutMs)=>run(["-s",serial,...args],timeoutMs);
  const state=call(["get-state"],Math.min(10000,options.timeoutMs));
  if(state.error || state.status!==0 || state.stdout?.trim()!=="device")
    fail("DEVICE_UNAVAILABLE", "The sealed device is not online and ready for instrumentation");
  fs.mkdirSync(options.directory,{recursive:true,mode:0o700});
  const lease=acquireDeviceLease(request.device,request.runId,
    options.leaseDirectory ? {leaseDirectory:options.leaseDirectory,env:options.environment} : {env:options.environment});
  let started=false,completed=false;
  try {
    for(const applicationId of [request.device.applicationId,request.device.testApplicationId]) {
      const installed=call(["shell","pm","path",applicationId],Math.min(10000,options.timeoutMs));
      if(installed.error || installed.status!==0 ||
          !(installed.stdout ?? "").split(/\r?\n/).some(line=>line.startsWith("package:/")))
        fail("DEVICE_PACKAGE_MISSING", `The sealed device package is not installed: ${applicationId}`);
    }
    const runners=call(["shell","pm","list","instrumentation"],Math.min(10000,options.timeoutMs));
    const expected=`instrumentation:${request.device.testApplicationId}/${request.device.runner} (target=${request.device.applicationId})`;
    if(runners.error || runners.status!==0 ||
        !(runners.stdout ?? "").split(/\r?\n/).some(line=>line.trim()===expected))
      fail("DEVICE_RUNNER_MISMATCH", "Installed instrumentation runner or target application differs from the sealed request");
    const filters=request.targets.map(target=>target.filter).join(",");
    const args=["shell","am","instrument","-w","-r","-e","class",filters,
      `${request.device.testApplicationId}/${request.device.runner}`];
    started=true;
    const result=call(args,options.timeoutMs);
    const transcript=(result.stdout ?? "")+(result.stderr ?? "");
    const file=path.join(options.directory,"instrumentation.log");
    fs.writeFileSync(file,transcript,{flag:"wx",mode:0o600});
    if(result.error || result.signal || result.status!==0)
      fail("EXECUTION_FAILURE", "Instrumentation process failed or exceeded its time budget");
    const parsed=parseInstrumentation(transcript,request);
    releaseDeviceLease(lease,{kind:"instrumentation-completed",runId:request.runId,
      processExitCode:result.status,instrumentationCode:parsed.instrumentationCode,
      transcriptSha256:parsed.transcriptSha256});
    completed=true;
    return {...parsed,processExitCode:result.status,transcriptFile:file};
  } catch(error) {
    // Never remove a lease solely because the local adb process exited. A
    // failed transcript may mean remote instrumentation is still running.
    if(!completed) {
      try {
        if(!started)releaseDeviceLease(lease,{kind:"not-started",runId:request.runId,instrumentationStarted:false});
        else {
          // Instrumentation commonly runs inside the target application's
          // process. Absence of the test APK process alone proves nothing.
          const observed=[request.device.applicationId,request.device.testApplicationId].map(applicationId=>({
            applicationId,result:call(["shell","pidof",applicationId],Math.min(10000,options.timeoutMs))}));
          if(observed.every(item=>item.result.status===1 && !item.result.error &&
              !(item.result.stdout ?? "").trim()))
            releaseDeviceLease(lease,{kind:"instrumentation-absent",runId:request.runId,serial,
              terminationConfirmed:true,observationSha256:hash(JSON.stringify(observed)),
              observedAt:new Date().toISOString()});
        }
      }catch { /* Leave ownership evidence for recovery. */ }
    }
    throw error;
  }
}

module.exports={runInstalledInstrumentation};
