import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {applyProjectPolicy,applyProjectPolicyWithinScope,previewProjectPolicy,rollbackProjectPolicy} from '../dist/index.js';
import {projectIdentity} from '../dist/adaptation/fingerprint.js';
import {recoverLock} from '../dist/queue/storage.js';

function fixture() {
  const root=mkdtempSync(join(tmpdir(),'project-policy-'));
  assert.equal(spawnSync('git',['init','-q',root]).status,0);
  mkdirSync(join(root,'app'));
  writeFileSync(join(root,'settings.gradle'),"include ':app'\n");
  writeFileSync(join(root,'app/build.gradle'),"plugins { id 'com.android.application' }\n");
  return {root,policy:{version:1,projectIdentity:projectIdentity(root,root),buildMode:'compatible',
    allowedTaskPaths:[':app:testDebugUnitTest',':app:assembleDebug'],
    allowedEnvironmentKeys:['ANDROID_HOME'],enabledKinds:['unit','assemble']}};
}

test('project policy preview, compare-and-swap apply, history and rollback preserve exact versions',()=>{
  const f=fixture();
  try {
    const path=join(f.root,'automation/project-verification-policy.json');
    const first=previewProjectPolicy(f.root,f.policy);
    assert.equal(first.authority,'none');
    assert.equal(first.status,'requiresReview');
    assert.equal(first.currentSha256,null);
    assert.deepEqual(first.differences.map(item=>item.code),['NEW_POLICY']);
    assert.equal(existsSync(path),false);
    applyProjectPolicy(f.root,f.policy,null,first.candidateSha256);
    const old=previewProjectPolicy(f.root,f.policy);
    assert.equal(old.status,'unchanged');
    const modified=statSync(path).mtimeMs;
    applyProjectPolicy(f.root,f.policy,old.currentSha256,old.candidateSha256);
    assert.equal(statSync(path).mtimeMs,modified);
    const narrowed={...f.policy,allowedTaskPaths:[':app:testDebugUnitTest']};
    const narrower=previewProjectPolicy(f.root,narrowed);
    assert.equal(narrower.status,'withinExistingScope');
    assert.deepEqual(narrower.differences,[]);
    assert.throws(()=>applyProjectPolicy(f.root,narrowed,'a'.repeat(64),narrower.candidateSha256),/changed after preview/);
    applyProjectPolicy(f.root,narrowed,narrower.currentSha256,narrower.candidateSha256);
    const history=join(f.root,'.git/automation-runtime/project-policy-history',`${narrower.currentSha256}.json`);
    assert.equal(existsSync(history),true);
    assert.deepEqual(JSON.parse(readFileSync(history,'utf8')),f.policy);
    const narrowedCurrent=previewProjectPolicy(f.root,narrowed);
    rollbackProjectPolicy(f.root,narrower.currentSha256,narrowedCurrent.currentSha256);
    assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),f.policy);
    const restored=previewProjectPolicy(f.root,f.policy);
    rollbackProjectPolicy(f.root,null,restored.currentSha256);
    assert.equal(existsSync(path),false);
    assert.equal(existsSync(join(f.root,'.git/automation-runtime/project-policy-history',`${restored.currentSha256}.json`)),true);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('policy apply fails closed for active queue, foreign identity and widened scope',()=>{
  const f=fixture();
  try {
    const file=join(f.root,'automation/project-verification-policy.json');
    const preview=previewProjectPolicy(f.root,f.policy);
    const queue=join(f.root,'.git/automation-runtime/inbox/queue.json');
    mkdirSync(join(f.root,'.git/automation-runtime/inbox'),{recursive:true});
    writeFileSync(queue,JSON.stringify({active:{id:'running'},items:[]}));
    assert.throws(()=>applyProjectPolicy(f.root,f.policy,null,preview.candidateSha256),/queue work or sealed tasks remain active/);
    assert.equal(existsSync(file),false);
    writeFileSync(queue,JSON.stringify({active:null,items:[{state:'QUEUED'}]}));
    assert.throws(()=>applyProjectPolicy(f.root,f.policy,null,preview.candidateSha256),/queue work or sealed tasks remain active/);
    writeFileSync(queue,JSON.stringify({active:null,items:[{state:'COMPLETED'}]}));
    applyProjectPolicy(f.root,f.policy,null,preview.candidateSha256);
    assert.throws(()=>previewProjectPolicy(f.root,{...f.policy,projectIdentity:'another-project'}),/another project/);
    const wider={...f.policy,allowedTaskPaths:[...f.policy.allowedTaskPaths,':app:publishRelease']};
    const widened=previewProjectPolicy(f.root,wider);
    assert.equal(widened.status,'requiresReview');
    assert(widened.differences.some(item=>item.code==='TASKS_ADDED'));
    assert.throws(()=>applyProjectPolicy(f.root,wider,widened.currentSha256,'b'.repeat(64)),/changed after preview/);
    assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),f.policy);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('project-policy CLI exposes machine-readable preview, explicit apply and rollback',()=>{
  const f=fixture();
  try {
    const candidate=join(f.root,'candidate-policy.json');
    writeFileSync(candidate,JSON.stringify(f.policy));
    const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
    const help=spawnSync(process.execPath,[cli,'project-policy','--help'],{encoding:'utf8'});
    assert.equal(help.status,0,help.stderr);
    assert.match(help.stdout,/auto-apply/);
    const run=(...args)=>spawnSync(process.execPath,[cli,'project-policy',...args],{encoding:'utf8'});
    const before=run('preview',f.root,candidate);
    assert.equal(before.status,0,before.stderr);
    const inspected=JSON.parse(before.stdout);
    assert.equal(inspected.status,'requiresReview');
    const applied=run('apply',f.root,candidate,'absent',inspected.candidateSha256);
    assert.equal(applied.status,0,applied.stderr);
    const current=run('preview',f.root,candidate);
    assert.equal(current.status,0,current.stderr);
    const same=JSON.parse(current.stdout);
    assert.equal(same.status,'unchanged');
    const rolled=run('rollback',f.root,'absent',same.currentSha256);
    assert.equal(rolled.status,0,rolled.stderr);
    assert.equal(existsSync(join(f.root,'automation/project-verification-policy.json')),false);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('concurrent policy applies serialize and only one reviewed compare-and-swap wins',async()=>{
  const f=fixture();
  try {
    const candidate=join(f.root,'candidate-policy.json');
    writeFileSync(candidate,JSON.stringify(f.policy));
    const preview=previewProjectPolicy(f.root,f.policy);
    const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
    const invoke=()=>new Promise(resolve=>{
      const child=spawn(process.execPath,[cli,'project-policy','apply',f.root,candidate,
        'absent',preview.candidateSha256],{stdio:['ignore','pipe','pipe']});
      let stdout='',stderr='';
      child.stdout.on('data',bytes=>{stdout+=bytes;});
      child.stderr.on('data',bytes=>{stderr+=bytes;});
      child.on('close',code=>resolve({code,stdout,stderr}));
    });
    const results=await Promise.all([invoke(),invoke()]);
    assert.deepEqual(results.map(item=>item.code).sort(),[0,1]);
    assert(results.some(item=>item.stderr.includes('changed after preview')));
    assert.deepEqual(JSON.parse(readFileSync(join(f.root,'automation/project-verification-policy.json'),'utf8')),f.policy);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('opt-in automatic policy application only narrows an existing idle policy',()=>{
  const f=fixture();
  try {
    const config=join(f.root,'automation/project-policy-automation.json');
    const first=previewProjectPolicy(f.root,f.policy);
    applyProjectPolicy(f.root,f.policy,null,first.candidateSha256);
    const narrowed={...f.policy,allowedTaskPaths:[':app:testDebugUnitTest']};
    assert.throws(()=>applyProjectPolicyWithinScope(f.root,narrowed),/explicitly enabled|requires a bounded/);
    writeFileSync(config,JSON.stringify({version:1,enabled:true}));
    assert.equal(applyProjectPolicyWithinScope(f.root,narrowed).status,'withinExistingScope');
    assert.equal(applyProjectPolicyWithinScope(f.root,narrowed).status,'unchanged');
    assert.throws(()=>applyProjectPolicyWithinScope(f.root,f.policy),/requires explicit review/);
    assert.deepEqual(JSON.parse(readFileSync(join(f.root,'automation/project-verification-policy.json'),'utf8')),narrowed);
    const queue=join(f.root,'.git/automation-runtime/inbox/queue.json');
    mkdirSync(join(f.root,'.git/automation-runtime/inbox'),{recursive:true});
    writeFileSync(queue,JSON.stringify({active:null,items:[{state:'QUEUED'}]}));
    assert.throws(()=>applyProjectPolicyWithinScope(f.root,narrowed),/queue work/);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('reopened policy ignores an interrupted temporary write',()=>{
  const f=fixture();
  try {
    const first=previewProjectPolicy(f.root,f.policy);
    applyProjectPolicy(f.root,f.policy,null,first.candidateSha256);
    const path=join(f.root,'automation/project-verification-policy.json');
    writeFileSync(`${path}.interrupted.tmp`,'partial candidate');
    const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
    writeFileSync(join(f.root,'candidate-policy.json'),JSON.stringify(f.policy));
    const valid=spawnSync(process.execPath,[cli,'project-policy','preview',f.root,
      join(f.root,'candidate-policy.json')],{encoding:'utf8'});
    assert.equal(valid.status,0,valid.stderr);
    assert.equal(JSON.parse(valid.stdout).status,'unchanged');
    assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),f.policy);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('force-killed policy apply reopens one complete version after explicit dead-owner recovery',()=>{
  const f=fixture();
  try {
    const candidate=join(f.root,'candidate-policy.json');
    writeFileSync(candidate,JSON.stringify(f.policy));
    const preview=previewProjectPolicy(f.root,f.policy);
    const target=join(f.root,'automation/project-verification-policy.json');
    const preload=join(f.root,'kill-after-policy-rename.mjs');
    writeFileSync(preload,`import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const rename=fs.renameSync;
fs.renameSync=(from,to)=>{rename(from,to);if(String(to).endsWith('/automation/project-verification-policy.json'))process.kill(process.pid,'SIGKILL');};
syncBuiltinESMExports();\n`);
    const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
    const killed=spawnSync(process.execPath,[cli,'project-policy','apply',f.root,candidate,
      'absent',preview.candidateSha256],{encoding:'utf8',timeout:15000,
      env:{...process.env,NODE_OPTIONS:`--import=${preload}`}});
    assert.equal(killed.signal,'SIGKILL',JSON.stringify({status:killed.status,stdout:killed.stdout,stderr:killed.stderr}));
    assert.deepEqual(JSON.parse(readFileSync(target,'utf8')),f.policy);
    const lock=join(f.root,'.git/automation-runtime/locks/queue.transaction.lock');
    assert.equal(existsSync(lock),true);
    assert.equal(recoverLock(lock),true);
    const reopened=spawnSync(process.execPath,[cli,'project-policy','preview',f.root,candidate],
      {encoding:'utf8',timeout:15000});
    assert.equal(reopened.status,0,reopened.stderr);
    const current=JSON.parse(reopened.stdout);
    assert.equal(current.status,'unchanged');
    const repeat=spawnSync(process.execPath,[cli,'project-policy','apply',f.root,candidate,
      current.currentSha256,current.candidateSha256],{encoding:'utf8',timeout:15000});
    assert.equal(repeat.status,0,repeat.stderr);
    assert.equal(JSON.parse(repeat.stdout).status,'unchanged');
    assert.deepEqual(JSON.parse(readFileSync(target,'utf8')),f.policy);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
