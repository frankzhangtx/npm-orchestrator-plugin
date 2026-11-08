import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const require=createRequire(import.meta.url);
const {parseInstrumentation}=require('../templates/automation/verification/device-instrumentation.cjs');
const {acquireDeviceLease,releaseDeviceLease}=require('../templates/automation/verification/device-lease.cjs');
const {runInstalledInstrumentation}=require('../templates/automation/verification/device-execution.cjs');
const {validateCollection}=require('../templates/automation/verification/inventory.cjs');
const request={runId:'12345678-1234-1234-1234-123456789abc',phase:'red',
  device:{serial:'emulator-5554',runner:'androidx.test.runner.AndroidJUnitRunner',
    applicationId:'sample.ui',testApplicationId:'sample.ui.test'},
  targets:[{gradleTask:':app:connectedDebugAndroidTest',filter:'sample.UiTest#changed'}],
  sourceRoots:['app/src/androidTest/java']};
const transcript=(result='failure',method='changed')=>[
  'INSTRUMENTATION_STATUS: class=sample.UiTest',
  `INSTRUMENTATION_STATUS: test=${method}`,
  'INSTRUMENTATION_STATUS: current=1',
  'INSTRUMENTATION_STATUS: numtests=1',
  'INSTRUMENTATION_STATUS_CODE: 1',
  'INSTRUMENTATION_STATUS: class=sample.UiTest',
  `INSTRUMENTATION_STATUS: test=${method}`,
  'INSTRUMENTATION_STATUS: current=1',
  'INSTRUMENTATION_STATUS: numtests=1',
  ...(result==='failure'?['INSTRUMENTATION_STATUS: stack=java.lang.AssertionError: missing behavior',
    '  at sample.UiTest.changed(UiTest.kt:42)']:[]),
  `INSTRUMENTATION_STATUS_CODE: ${result==='failure'?-2:0}`,
  'INSTRUMENTATION_CODE: -1',
].join('\n')+'\n';
const readyResponse=args=>args.at(-1)==='get-state' ? {status:0,stdout:'device\n',stderr:''} :
  args.includes('pm')&&args.includes('path') ? {status:0,stdout:'package:/data/app/verified.apk\n',stderr:''} :
  args.includes('pm')&&args.includes('instrumentation') ?
    {status:0,stdout:`instrumentation:${request.device.testApplicationId}/${request.device.runner} (target=${request.device.applicationId})\n`,stderr:''} : null;

test('fresh instrumentation events retain exact device identity and valid RED failure origin',()=>{
  const parsed=parseInstrumentation(transcript(),request);
  const collection=validateCollection(parsed.events,request,0);
  assert.equal(collection.cases.length,1);
  assert.equal(collection.cases[0].result,'FAILURE');
  assert.equal(collection.cases[0].failures[0].type,'java.lang.AssertionError');
  assert.equal(collection.cases[0].failures[0].stack[0],'sample.UiTest.changed(UiTest.kt:42)');
  assert.equal(parsed.events.at(-1).transcriptSha256,parsed.transcriptSha256);
  const green=parseInstrumentation(transcript('success'),{...request,phase:'green'});
  assert.equal(validateCollection(green.events,{...request,phase:'green'},0).cases[0].result,'SUCCESS');
});

test('instrumentation refuses extra cases, absent completion and transport failures',()=>{
  assert.throws(()=>parseInstrumentation(transcript('success','other'),request),/sealed filters/);
  assert.throws(()=>parseInstrumentation(transcript().replace('INSTRUMENTATION_CODE: -1',''),request),/complete successfully/);
  assert.throws(()=>parseInstrumentation('INSTRUMENTATION_FAILED: device offline\n'+transcript(),request),/runner, transport or process failure/);
  assert.throws(()=>validateCollection(parseInstrumentation(transcript('success'),request).events,request,1),
    error=>error.code==='EXECUTION_FAILURE');
});

test('device lease remains exclusive and releases only with matching ownership evidence',()=>{
  const root=mkdtempSync(join(tmpdir(),'device-lease-test-'));
  try {
    const lease=acquireDeviceLease(request.device,request.runId,{leaseDirectory:root});
    assert.throws(()=>acquireDeviceLease(request.device,request.runId,{leaseDirectory:root}),
      error=>error.code==='DEVICE_BUSY');
    assert.throws(()=>releaseDeviceLease(lease,{kind:'not-started',runId:request.runId,instrumentationStarted:true}),
      error=>error.code==='DEVICE_OWNERSHIP_FAILURE');
    assert.deepEqual(releaseDeviceLease(lease,{kind:'not-started',runId:request.runId,instrumentationStarted:false}).released,true);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('installed instrumentation uses argv, records a fresh transcript and releases its lease',()=>{
  const root=mkdtempSync(join(tmpdir(),'installed-device-test-'));
  try {
    const calls=[];
    const result=runInstalledInstrumentation(request,{adbExecutable:'/fixture/adb',directory:join(root,'attempt'),
      leaseDirectory:join(root,'leases'),timeoutMs:120000,
      runProcess:(args)=>{calls.push(args);return readyResponse(args) ??
        {status:0,stdout:transcript(),stderr:''};}});
    assert.equal(result.cases[0].result,'FAILURE');
    assert.deepEqual(calls.at(-1),['-s','emulator-5554','shell','am','instrument','-w','-r','-e','class',
      'sample.UiTest#changed','sample.ui.test/androidx.test.runner.AndroidJUnitRunner']);
    assert.equal(readFileSync(result.transcriptFile,'utf8'),transcript());
    assert.deepEqual(readdirSync(join(root,'leases')),[]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('failed instrumentation retains ownership when remote process remains active',()=>{
  const root=mkdtempSync(join(tmpdir(),'failed-device-test-'));
  try {
    const calls=[];
    assert.throws(()=>runInstalledInstrumentation(request,{adbExecutable:'/fixture/adb',directory:join(root,'attempt'),
      leaseDirectory:join(root,'leases'),timeoutMs:120000,
      runProcess:(args)=>{calls.push(args);return readyResponse(args) ?? (args.includes('pidof') ?
          {status:0,stdout:'456\n',stderr:''}:{status:0,stdout:transcript().replace('INSTRUMENTATION_CODE: -1',''),stderr:''});}}),
      /complete successfully/);
    assert(calls.some(args=>args.includes('pidof')));
    assert.equal(readdirSync(join(root,'leases')).length,1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('failed instrumentation releases lease only after remote absence is observed',()=>{
  const root=mkdtempSync(join(tmpdir(),'absent-device-test-'));
  try {
    assert.throws(()=>runInstalledInstrumentation(request,{adbExecutable:'/fixture/adb',directory:join(root,'attempt'),
      leaseDirectory:join(root,'leases'),timeoutMs:120000,
      runProcess:(args)=>readyResponse(args) ?? (args.includes('pidof') ? {status:1,stdout:'',stderr:''} :
          {status:0,stdout:transcript().replace('INSTRUMENTATION_CODE: -1',''),stderr:''})}),
      /complete successfully/);
    assert.deepEqual(readdirSync(join(root,'leases')),[]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('failed instrumentation retains lease when the target application process survives',()=>{
  const root=mkdtempSync(join(tmpdir(),'target-process-device-test-'));
  try {
    const calls=[];
    assert.throws(()=>runInstalledInstrumentation(request,{adbExecutable:'/fixture/adb',directory:join(root,'attempt'),
      leaseDirectory:join(root,'leases'),timeoutMs:120000,
      runProcess:(args)=>{calls.push(args);return readyResponse(args) ?? (args.includes('pidof') ?
          args.at(-1)===request.device.applicationId ? {status:0,stdout:'456\n',stderr:''} :
            {status:1,stdout:'',stderr:''} :
          {status:0,stdout:transcript().replace('INSTRUMENTATION_CODE: -1',''),stderr:''});}}),
      /complete successfully/);
    assert(calls.some(args=>args.includes('pidof')&&args.at(-1)===request.device.applicationId));
    assert(calls.some(args=>args.includes('pidof')&&args.at(-1)===request.device.testApplicationId));
    assert.equal(readdirSync(join(root,'leases')).length,1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('device preflight rejects missing packages and runner target drift before instrumentation',()=>{
  for(const failure of ['package','runner']) {
    const root=mkdtempSync(join(tmpdir(),`device-preflight-${failure}-`));
    try {
      const calls=[];
      assert.throws(()=>runInstalledInstrumentation(request,{adbExecutable:'/fixture/adb',directory:join(root,'attempt'),
        leaseDirectory:join(root,'leases'),timeoutMs:120000,
        runProcess:(args)=>{calls.push(args);
          if(failure==='package'&&args.includes('pm')&&args.includes('path')&&args.at(-1)===request.device.applicationId)
            return {status:1,stdout:'',stderr:''};
          if(failure==='runner'&&args.includes('pm')&&args.includes('instrumentation'))
            return {status:0,stdout:`instrumentation:${request.device.testApplicationId}/${request.device.runner} (target=another.app)\n`,stderr:''};
          return readyResponse(args) ?? {status:0,stdout:transcript(),stderr:''};}}),
        error=>error.code===(failure==='package'?'DEVICE_PACKAGE_MISSING':'DEVICE_RUNNER_MISMATCH'));
      assert.equal(calls.some(args=>args.includes('am')&&args.includes('instrument')),false);
      assert.deepEqual(readdirSync(join(root,'leases')),[]);
    }finally{rmSync(root,{recursive:true,force:true});}
  }
});
