import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import test from 'node:test';

const require=createRequire(import.meta.url);
const {validateCollection}=require('../templates/automation/verification/inventory.cjs');
const collector=fileURLToPath(new URL('../templates/automation/verification/collect.init.gradle',import.meta.url));
function files(root){return existsSync(root)?readdirSync(root,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(root,e.name)):[join(root,e.name)]):[];}
function jar(group,artifact){const result=files(join(homedir(),'.gradle/caches/modules-2/files-2.1',group,artifact))
  .find(file=>file.endsWith('.jar')&&!/-sources|-javadoc/.test(file));assert(result);return result;}

test('same test identity in main and included business build collects independently', {timeout:180000},()=>{
  const root=mkdtempSync(join(tmpdir(),'orchestrator-included-collection-'));
  try {
    const gradle=files(join(homedir(),'.gradle/wrapper/dists/gradle-9.4.1-all'))
      .find(file=>file.endsWith('/bin/gradle'));assert(gradle);
    const put=(file,content)=>{const target=join(root,file);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,content);};
    put('settings.gradle',"rootProject.name='main'\nincludeBuild 'business'\n");
    put('business/settings.gradle',"rootProject.name='business'\n");
    const build=`plugins { id 'java' }
dependencies { testImplementation files(${JSON.stringify(jar('junit','junit'))},${JSON.stringify(jar('org.hamcrest','hamcrest-core'))}) }
tasks.withType(Test).configureEach { useJUnit() }
`;
    put('build.gradle',build);put('business/build.gradle',build);
    const java=`package example; import org.junit.*;
public class SharedTest { @Test public void shared() { Assert.assertTrue(true); } }
`;
    put('src/test/java/example/SharedTest.java',java);
    put('business/src/test/java/example/SharedTest.java',java);
    const request={runId:randomUUID(),phase:'baseline',targets:[
      {gradleTask:':test',filter:'example.SharedTest.shared'},
      {gradleTask:':business:test',filter:'example.SharedTest.shared'}],output:join(root,'events.jsonl')};
    put('request.json',JSON.stringify(request));put('events.jsonl','');
    const result=spawnSync(gradle,[':test',':business:test','--offline','--no-daemon','--console=plain',
      '--init-script',collector,`-Dorchestrator.inventoryRequest=${join(root,'request.json')}`,
      `-Dorchestrator.buildIdentities=${JSON.stringify({[root]:':',[join(root,'business')]:':business'})}`],
      {cwd:root,encoding:'utf8',timeout:120000});
    assert.equal(result.status,0,result.stdout+result.stderr);
    const events=readFileSync(request.output,'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.filter(event=>event.kind==='task').map(event=>event.taskPath).sort(),
      [':business:test',':test'],result.stdout+result.stderr);
    const collection=validateCollection(events,request,result.status);
    assert.deepEqual(collection.tasks.map(task=>task.taskPath).sort(),[':business:test',':test']);
    assert.equal(collection.cases.length,2);
    assert.notEqual(collection.cases[0].taskPath,collection.cases[1].taskPath);
    const tampered=structuredClone(events);
    for(const event of tampered)if(event.taskPath===':business:test')event.taskPath=':test';
    assert.throws(()=>validateCollection(tampered,request,0),/Resolved Test tasks|Repeated case identity/);
    const withoutIdentity={...request,runId:randomUUID(),output:join(root,'unbound-events.jsonl')};
    put('unbound-request.json',JSON.stringify(withoutIdentity));put('unbound-events.jsonl','');
    const unbound=spawnSync(gradle,[':test',':business:test','--offline','--no-daemon','--console=plain',
      '--init-script',collector,`-Dorchestrator.inventoryRequest=${join(root,'unbound-request.json')}`],
      {cwd:root,encoding:'utf8',timeout:120000});
    assert.equal(unbound.status,0,unbound.stdout+unbound.stderr);
    const unboundEvents=readFileSync(withoutIdentity.output,'utf8').trim().split('\n').map(JSON.parse);
    assert.throws(()=>validateCollection(unboundEvents,withoutIdentity,0),/Resolved Test tasks/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
