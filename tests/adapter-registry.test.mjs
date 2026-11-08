import assert from 'node:assert/strict';
import test from 'node:test';
import {PROJECT_ADAPTER_REGISTRY, selectProjectAdapters} from '../dist/index.js';
import {parseAdapterFeatures} from '../dist/adaptation/probe.js';
import {mkdtempSync, mkdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const runtime=version=>({version:1,gradleVersion:'9.4.1',javaVersion:'21',javaHome:'/java',javaVendor:'fixture',
  plugins:version===null?[]:[{project:':app',id:'com.android.application',implementation:'AndroidPlugin',version,artifactSha256:null}],
  tests:[{task:':app:testDebugUnitTest',executable:'/java/bin/java',languageVersion:'21',vendor:'fixture'}]});
const model=()=>({version:1,buildRoot:'.',modules:[{gradlePath:':app',directory:'app',buildFile:'app/build.gradle',
  type:'application',namespace:'fixture.app',applicationId:null,dependencies:[],sources:[{name:'main',kind:'production',paths:['app/src/main/**']}],
  tasks:[{path:':app:testDebugUnitTest',kind:'unit',variant:'Debug'},
    {path:':app:assembleDebug',kind:'assemble',variant:'Debug'}]}]});
const features=()=>({version:1,root:'/fixture',sourceModel:true,
  tests:[{task:':app:testDebugUnitTest',filtering:true,listener:true,junitXml:true}]});
const choose=(version,project=model(),feature=features(),registry)=>selectProjectAdapters(runtime(version),project,feature,registry);

test('version nominates an adapter but confirmed features decide availability',()=>{
  const legacy=choose('4.2.2');
  assert.equal(legacy[0].id,'android-dsl-legacy');
  assert.equal(legacy[0].status,'available');
  assert.equal(legacy[1].status,'available');
  const newVersion=choose('10.7.0');
  assert.equal(newVersion[0].id,'android-dsl');
  assert.equal(newVersion[0].status,'available');
  assert.equal(choose(null)[0].status,'unknown');
  const missing=features();missing.tests[0].listener=false;
  assert.equal(choose('4.2.2',model(),missing)[1].status,'unsupported');
  const noReport=features();noReport.tests[0].junitXml=false;
  assert.equal(choose('8.9.1',model(),noReport)[1].status,'unsupported');
  const absent=features();absent.tests=[];
  assert.equal(choose('4.2.2',model(),absent)[1].status,'unknown');
  const broken=features();broken.sourceModel=false;
  assert.equal(choose('4.2.2',model(),broken)[0].status,'unsupported');
  const noTasks=model();noTasks.modules[0].tasks=[];
  assert(choose('4.2.2',noTasks,broken).every(adapter=>adapter.status==='unsupported'));
});

test('registry records input/output contracts and refuses ambiguous or failed candidates',()=>{
  assert(PROJECT_ADAPTER_REGISTRY.every(entry=>entry.requiredCapabilities.length&&entry.inputEvidenceFormat&&entry.outputEvidenceFormat));
  const alt={...PROJECT_ADAPTER_REGISTRY[1],id:'android-dsl-alt',priority:120,
    candidate:()=>true,probe:()=>({status:'available',reason:'Independent feature probe passed.',
      capabilities:['evaluated-modules','source-sets','registered-tasks']})};
  const selected=choose('10.7.0',model(),features(),[...PROJECT_ADAPTER_REGISTRY,alt]);
  assert.equal(selected[0].id,'android-dsl-alt');
  assert.equal(selected[0].status,'available');
  assert.match(selected[0].reason,/Candidates:/);
  const weak=choose('10.7.0',model(),features(),[...PROJECT_ADAPTER_REGISTRY,
    {...alt,probe:()=>({status:'available',reason:'Claims a weak model.',capabilities:['evaluated-modules']})}]);
  assert.equal(weak[0].id,'android-dsl');
  assert.match(weak[0].reason,/android-dsl-alt@1:unsupported/);
  const tied=choose('10.7.0',model(),features(),[...PROJECT_ADAPTER_REGISTRY,{...alt,priority:50}]);
  assert.equal(tied[0].status,'probeFailed');
  const failed=choose('10.7.0',model(),features(),[...PROJECT_ADAPTER_REGISTRY.filter(entry=>entry.family!=='android-model'),
    {...alt,probe:()=>{throw new Error('private probe detail');}}]);
  assert.equal(failed[0].status,'probeFailed');
  assert.equal(failed[0].reason.includes('private probe detail'),false);
  const device=PROJECT_ADAPTER_REGISTRY.find(entry=>entry.family==='device-evidence');
  const blocked=choose('10.7.0',model(),features(),PROJECT_ADAPTER_REGISTRY.map(entry=>entry===device ?
    {...entry,probe:()=>({status:'environmentBlocked',reason:'No owned device is available.',capabilities:[]})}:entry));
  assert.equal(blocked[2].status,'environmentBlocked');
  const stale=choose('10.7.0',model(),features(),PROJECT_ADAPTER_REGISTRY.map(entry=>entry===device ?
    {...entry,probe:()=>({status:'stale',reason:'Device input fingerprint changed.',capabilities:[]})}:entry));
  assert.equal(stale[2].status,'stale');
  assert.throws(()=>choose('10.7.0',model(),features(),[...PROJECT_ADAPTER_REGISTRY,PROJECT_ADAPTER_REGISTRY[0]]),/duplicate/);
});

test('public framework options distinguish JUnit Platform from unsupported or unknown collectors',()=>{
  const platform={...features(),version:2,tests:[{...features().tests[0],framework:'junit-platform'}]};
  const line='ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify(platform);
  assert.equal(parseAdapterFeatures(line,'/fixture').tests[0].framework,'junit-platform');
  assert.equal(choose('8.9.1',model(),platform)[1].status,'available');
  const unknown={...platform,tests:[{...platform.tests[0],framework:'unknown'}]};
  assert.equal(choose('8.9.1',model(),unknown)[1].status,'unknown');
  const testng={...platform,tests:[{...platform.tests[0],framework:'testng'}]};
  assert.equal(choose('8.9.1',model(),testng)[1].status,'unsupported');
  assert.throws(()=>parseAdapterFeatures('ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify({...platform,
    tests:[{...platform.tests[0],framework:'unrecognized'}]}),'/fixture'),/Invalid or duplicate/);
});

test('device runner feature selects only a confirmed AndroidJUnitRunner collector',()=>{
  const project=model();project.modules[0].tasks.push({path:':app:connectedDebugAndroidTest',kind:'device',variant:'Debug'});
  const known={...features(),version:3,tests:[{...features().tests[0],framework:'junit4'}],
    devices:[{task:':app:connectedDebugAndroidTest',runner:'androidx.test.runner.AndroidJUnitRunner',collector:'android-junit-runner'}]};
  const parsed=parseAdapterFeatures('ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify(known),'/fixture');
  assert.equal(parsed.devices[0].collector,'android-junit-runner');
  const selected=choose('9.2.1',project,known)[2];
  assert.equal(selected.id,'android-instrumentation');
  assert.equal(selected.status,'unknown');
  assert(selected.capabilities.includes('exact-runner-filter'));
  const custom={...known,devices:[{task:':app:connectedDebugAndroidTest',runner:'example.CustomRunner',collector:'unknown'}]};
  assert.equal(choose('9.2.1',project,custom)[2].capabilities.includes('exact-runner-filter'),false);
  assert.throws(()=>parseAdapterFeatures('ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify({...known,
    devices:[{...known.devices[0],runner:'example.CustomRunner'}]}),'/fixture'),/Invalid or duplicate/);
});

test('included business test features retain build identity and reject incomplete records', t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'adapter-builds-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'business'));mkdirSync(join(root,'build-logic'));
  const builds=[{id:':',root:'.',kind:'main'},
    {id:':business',root:'business',kind:'business'},
    {id:':build-logic',root:'build-logic',kind:'plugin'}];
  const project={version:2,buildRoot:'.',builds};
  const record=(relative,task)=>({version:3,root:realpathSync(join(root,relative)),sourceModel:true,
    tests:[{task,filtering:true,listener:true,junitXml:true,framework:'junit4'}],devices:[]});
  const records=[record('.',':test'),record('business',':test'),record('build-logic',':test')];
  const output=records.map(item=>'ORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify(item)).join('\n');
  const parsed=parseAdapterFeatures(output,root,project,root);
  assert.deepEqual(parsed.tests.map(item=>item.task),[':business:test',':test']);
  assert.throws(()=>parseAdapterFeatures(output.split('\n').slice(0,2).join('\n'),root,project,root),/incomplete/);
  assert.throws(()=>parseAdapterFeatures(output+'\nORCHESTRATOR_ADAPTER_FEATURES='+JSON.stringify(records[1]),root,project,root),/duplicate/);
});
