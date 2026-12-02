import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,truncateSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {projectInputBinding,recheckProjectProfileInputs} from '../dist/adaptation/fingerprint.js';

test('declared literal file reads close only the exact bounded input and still detect drift',()=>{
  const root=mkdtempSync(join(tmpdir(),'declared-literal-input-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    mkdirSync(join(root,'automation'));mkdirSync(join(root,'private'));
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='literal-input'\n");
    writeFileSync(join(root,'build.gradle'),"def token = file('private/token.txt').readText()\n");
    writeFileSync(join(root,'private/token.txt'),'first-private-value');
    const declaration=files=>writeFileSync(join(root,'automation/project-inputs.json'),JSON.stringify({version:1,
      files,environmentKeys:['ORCHESTRATOR_PRIVATE_TOKEN']}));
    const environment={ORCHESTRATOR_PRIVATE_TOKEN:'first-private-environment'};
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment});
    assert.equal(binding().complete,false,'a literal configuration read requires an exact declaration');
    const initialScript=readFileSync(join(root,'build.gradle'));
    const initialDigest=createHash('sha256').update(initialScript).digest('hex');
    assert(binding().unknownInputs.includes(
      `undeclared-literal-file-read:build.gradle:sha256=${initialDigest}:requires=private/token.txt`));
    declaration(['private/wrong.txt']);
    assert.equal(binding().complete,false,'another declared path cannot discharge this read');
    writeFileSync(join(root,'private/second.txt'),'second-private-value');
    const twoReads="def one = file('private/token.txt').readText()\ndef two = file('private/second.txt').readBytes()\n";
    writeFileSync(join(root,'build.gradle'),twoReads);
    const twoDigest=createHash('sha256').update(twoReads).digest('hex');
    const unresolved=()=>binding().unknownInputs.filter(item=>item.startsWith('undeclared-literal-file-read:'));
    assert.deepEqual(unresolved(),[
      `undeclared-literal-file-read:build.gradle:sha256=${twoDigest}:requires=private/second.txt`,
      `undeclared-literal-file-read:build.gradle:sha256=${twoDigest}:requires=private/token.txt`,
    ]);
    declaration(['private/token.txt']);
    assert.deepEqual(unresolved(),[
      `undeclared-literal-file-read:build.gradle:sha256=${twoDigest}:requires=private/second.txt`,
    ],'a declaration clears only its matching read');
    declaration(['private/token.txt','private/second.txt']);
    assert.equal(binding().complete,true,'both exact declarations clear both reads');
    writeFileSync(join(root,'build.gradle'),initialScript);
    declaration(['private/token.txt']);
    const approved=binding();
    assert.equal(approved.complete,true,JSON.stringify(approved.unknownInputs));
    assert.equal(JSON.stringify(approved).includes('first-private-value'),false);
    assert.equal(JSON.stringify(approved).includes('first-private-environment'),false);
    const profile={project:{gitRoot:root,buildRoot:root},inputInvocation:{entries:[],gradleArguments:[]},
      inputsSha256:approved.sha256};
    assert.equal(recheckProjectProfileInputs(profile,environment).sha256,approved.sha256);
    writeFileSync(join(root,'private/token.txt'),'changed-private-value');
    assert.throws(()=>recheckProjectProfileInputs(profile,environment),/inputs changed/);
    assert.throws(()=>recheckProjectProfileInputs(profile,{ORCHESTRATOR_PRIVATE_TOKEN:'changed'}),/inputs changed/);
    writeFileSync(join(root,'build.gradle'),"def token = file('private/token.txt').readBytes()\ndef other = file(pathFromPlugin).readText()\n");
    assert.equal(binding().complete,false,'declaring one input cannot discharge a separate dynamic read');
    writeFileSync(join(root,'build.gradle'),"def token = System.getenv(keyFromPlugin)\n");
    assert(binding().unknownInputs.includes('dynamic-environment-read:build.gradle'));
    writeFileSync(join(root,'build.gradle'),"def token = file('private/token.txt').readBytes()\n");
    assert.equal(binding().complete,true);
    unlinkSync(join(root,'private/token.txt'));
    assert.equal(binding().complete,false,'missing declared input remains blocked');
    writeFileSync(join(root,'private/other.txt'),'other');
    symlinkSync(join(root,'private/other.txt'),join(root,'private/token.txt'));
    assert.equal(binding().complete,false,'a declaration cannot approve a symlink');
    unlinkSync(join(root,'private/token.txt'));writeFileSync(join(root,'private/token.txt'),'regular');
    writeFileSync(join(root,'automation/project-inputs.json'),'{"version":1,"files":["private/token.txt"],"environmentKeys":[],"trustAll":true}');
    assert.equal(binding().complete,false,'a malformed declaration cannot discharge the read');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Gradle user init inventory binds script changes but rejects indirect reads',()=>{
  const base=mkdtempSync(join(tmpdir(),'gradle-user-init-input-'));
  const root=join(base,'project'),home=join(base,'gradle-home');
  try {
    mkdirSync(root);mkdirSync(join(home,'init.d'),{recursive:true});
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='init-input'\n");
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,
      environment:{GRADLE_USER_HOME:home},fingerprintKey:'k'.repeat(64)});
    const empty=binding();
    assert.equal(empty.complete,true,JSON.stringify(empty.unknownInputs));
    const userProperties=join(home,'gradle.properties');
    writeFileSync(userProperties,'org.gradle.parallel=false\n');
    const properties=binding();
    assert.notEqual(properties.sha256,empty.sha256,'new user properties change the binding');
    writeFileSync(userProperties,'org.gradle.parallel=true\n');
    assert.notEqual(binding().sha256,properties.sha256,'user properties are reread');
    unlinkSync(userProperties);
    assert.equal(binding().sha256,empty.sha256,'removing user properties restores the inventory');
    for(const name of ['init.gradle','init.gradle.kts']) {
      const script=join(home,name);
      writeFileSync(script,"allprojects { version='one' }\n");
      const benignScript=binding();
      assert.equal(benignScript.complete,true,JSON.stringify(benignScript.unknownInputs));
      writeFileSync(script,"allprojects { version='two' }\n");
      assert.notEqual(binding().sha256,benignScript.sha256,`${name} bytes are reread`);
      writeFileSync(script,"def hidden = file('/tmp/private-token').readText()\n");
      const unsafeScript=binding();
      assert.equal(unsafeScript.complete,false);
      assert(unsafeScript.unknownInputs.includes(`user-init-indirect-input:gradle-user-home/${name}`));
      unlinkSync(script);
      assert.equal(binding().sha256,empty.sha256,`${name} removal restores the inventory`);
    }
    const init=join(home,'init.d/override.gradle');
    writeFileSync(init,"allprojects { version='one' }\n");
    const benign=binding();
    assert.equal(benign.complete,true,JSON.stringify(benign.unknownInputs));
    assert.notEqual(benign.sha256,empty.sha256,'new init script changes the inventory');
    writeFileSync(init,"allprojects { version='two' }\n");
    assert.notEqual(binding().sha256,benign.sha256,'init bytes are reread');
    writeFileSync(init,"def privateValue = file('/tmp/private-token').readText()\n");
    const unsafe=binding();
    assert.equal(unsafe.complete,false);
    assert(unsafe.unknownInputs.includes('user-init-indirect-input:gradle-user-home/init.d/override.gradle'));
    assert.equal(JSON.stringify(unsafe).includes('/tmp/private-token'),false);
    unlinkSync(init);
    assert.equal(binding().sha256,empty.sha256,'removing the script restores the original inventory');
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('declared private values never enter a public fallback fingerprint when its HMAC key is unavailable',()=>{
  const root=mkdtempSync(join(tmpdir(),'private-input-binding-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    mkdirSync(join(root,'automation'));mkdirSync(join(root,'private'));
    writeFileSync(join(root,'settings.gradle'),"include ':app'\n");
    writeFileSync(join(root,'automation/project-inputs.json'),JSON.stringify({version:1,
      files:['private/secret.txt'],environmentKeys:['ORCHESTRATOR_PRIVATE_TOKEN']}));
    writeFileSync(join(root,'private/secret.txt'),'secret-file-one\n');
    mkdirSync(join(root,'.git/automation-runtime'));
    chmodSync(join(root,'.git/automation-runtime'),0o777);
    const bind=token=>projectInputBinding({gitRoot:root,buildRoot:root,
      environment:{ORCHESTRATOR_PRIVATE_TOKEN:token}});
    const first=bind('secret-token-one');
    assert(first.unknownInputs.includes('fingerprint-key-unavailable'));
    assert(first.unknownInputs.includes('private-input-binding-unavailable'));
    assert.equal(first.complete,false);
    assert.equal(first.sha256,bind('secret-token-two').sha256);
    assert.equal(JSON.stringify(first).includes('secret-token-one'),false);
    assert.equal(JSON.stringify(first).includes('secret-file-one'),false);
    writeFileSync(join(root,'private/secret.txt'),'secret-file-two\n');
    assert.equal(first.sha256,bind('secret-token-one').sha256);
    const keyed=token=>projectInputBinding({gitRoot:root,buildRoot:root,
      environment:{ORCHESTRATOR_PRIVATE_TOKEN:token},fingerprintKey:'k'.repeat(64)});
    assert.notEqual(keyed('secret-token-one').sha256,keyed('secret-token-two').sha256);
    const beforeFile=keyed('secret-token-one').sha256;
    writeFileSync(join(root,'private/secret.txt'),'secret-file-three\n');
    assert.notEqual(keyed('secret-token-one').sha256,beforeFile);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('literal Gradle files collections bind external library bytes without exposing their paths',()=>{
  const base=mkdtempSync(join(tmpdir(),'external-gradle-input-'));
  const root=join(base,'project'),external=join(base,'private-library.jar');
  try {
    mkdirSync(root);
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='external-input'\n");
    writeFileSync(external,'library-one');
    writeFileSync(join(root,'build.gradle'),`dependencies { testImplementation files(${JSON.stringify(external)}) }\n`);
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},fingerprintKey:'k'.repeat(64)});
    const first=binding();
    assert.equal(first.complete,true,JSON.stringify(first.unknownInputs));
    assert(first.files.some(file=>file.startsWith('external-file:')));
    assert.equal(JSON.stringify(first).includes(external),false);
    assert.equal(JSON.stringify(first).includes('library-one'),false);
    writeFileSync(external,'library-two');
    assert.notEqual(binding().sha256,first.sha256);
    writeFileSync(join(root,'build.gradle'),`dependencies { testImplementation file(${JSON.stringify(external)}) }\n`);
    const single=binding();
    assert.equal(single.complete,true,JSON.stringify(single.unknownInputs));
    assert(single.files.some(file=>file.startsWith('external-file:')));
    assert.equal(JSON.stringify(single).includes(external),false);
    writeFileSync(external,'library-three');
    assert.notEqual(binding().sha256,single.sha256);
    writeFileSync(join(root,'build.gradle'),"dependencies { testImplementation files(provider { externalJar }) }\n");
    assert(binding().unknownInputs.includes('dynamic-file-collection:build.gradle'));
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('dependency file trees bind added library bytes and reject dynamic directories',()=>{
  const base=mkdtempSync(join(tmpdir(),'dependency-file-tree-'));
  const root=join(base,'project'),libraries=join(base,'private-libraries');
  try {
    mkdirSync(root);mkdirSync(libraries);
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='tree-input'\n");
    writeFileSync(join(root,'build.gradle'),`dependencies { implementation fileTree(dir: ${JSON.stringify(libraries)}, include: ['*.jar']) }\n`);
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},fingerprintKey:'k'.repeat(64)});
    const empty=binding();
    assert.equal(empty.complete,true,JSON.stringify(empty.unknownInputs));
    writeFileSync(join(libraries,'library.jar'),'first-library');
    const first=binding();
    assert.notEqual(first.sha256,empty.sha256);
    assert(first.files.some(file=>file.startsWith('external-file:')));
    assert.equal(JSON.stringify(first).includes(libraries),false);
    writeFileSync(join(libraries,'library.jar'),'second-library');
    assert.notEqual(binding().sha256,first.sha256);
    unlinkSync(join(libraries,'library.jar'));
    assert.equal(binding().sha256,empty.sha256,'removing a tree member restores the empty inventory');
    writeFileSync(join(libraries,'library.jar'),'second-library');
    let nested=libraries;
    for(let index=0;index<33;index++) {nested=join(nested,'nested');mkdirSync(nested);}
    assert(binding().unknownInputs.includes('dependency-file-tree-limit:build.gradle'));
    rmSync(join(libraries,'nested'),{recursive:true,force:true});
    for(let index=0;index<2049;index++)
      writeFileSync(join(libraries,`extra-${String(index).padStart(4,'0')}.jar`),'bounded');
    assert(binding().unknownInputs.includes('dependency-file-tree-limit:build.gradle'));
    writeFileSync(join(root,'build.gradle'),"dependencies { implementation fileTree(dir: System.getenv('LIB_DIR'), include: ['*.jar']) }\n");
    assert(binding().unknownInputs.includes('dynamic-dependency-file-tree:build.gradle'));
    writeFileSync(join(root,'build.gradle'),"tasks.register('cleanMaps', Delete) { delete(fileTree(dir: 'maps', includes: ['*.map'])) }\n");
    assert.equal(binding().complete,true,JSON.stringify(binding().unknownInputs));
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('literal flatDir repositories bind local artifacts and unknown repositories cannot claim complete inputs',()=>{
  const base=mkdtempSync(join(tmpdir(),'flat-directory-input-'));
  const root=join(base,'project'),libraries=join(base,'private-libraries');
  try {
    mkdirSync(root);mkdirSync(libraries);
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='flat-directory-input'\n");
    writeFileSync(join(root,'build.gradle'),`repositories { flatDir { dirs '${libraries}' } }\n`);
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},fingerprintKey:'k'.repeat(64)});
    const empty=binding();
    assert.equal(empty.complete,true,JSON.stringify(empty.unknownInputs));
    writeFileSync(join(libraries,'library.jar'),'first-library');
    const first=binding();
    assert.notEqual(first.sha256,empty.sha256);
    assert.equal(JSON.stringify(first).includes(libraries),false);
    writeFileSync(join(libraries,'library.jar'),'second-library');
    assert.notEqual(binding().sha256,first.sha256);
    const outside=join(base,'outside.jar');
    writeFileSync(outside,'unbound-library');
    symlinkSync(outside,join(libraries,'linked.jar'));
    assert(binding().unknownInputs.includes('unsafe-flat-directory:build.gradle'));
    unlinkSync(join(libraries,'linked.jar'));
    writeFileSync(join(root,'build.gradle'),"repositories { flatDir { dirs localLibraryPath } }\n");
    assert(binding().unknownInputs.includes('dynamic-flat-directory:build.gradle'));
    writeFileSync(join(root,'build.gradle'),"repositories { mavenLocal() }\n");
    assert(binding().unknownInputs.includes('unbound-maven-local:build.gradle'));
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('a configured plugin artifact is reread before an approved profile can be reused',()=>{
  const base=mkdtempSync(join(tmpdir(),'plugin-artifact-input-'));
  const root=join(base,'project'),artifact=join(base,'plugin.jar');
  try {
    mkdirSync(root);
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='plugin-input'\n");
    writeFileSync(artifact,'plugin-one');
    const plugin={project:':',id:'com.android.library',implementation:'test.Plugin',version:'1',
      artifactSha256:createHash('sha256').update('plugin-one').digest('hex'),artifactPath:artifact};
    const runtime={version:1,gradleVersion:'9.4.1',javaVersion:'21',javaHome:'/tmp/java',javaVendor:'test',
      plugins:[plugin],tests:[]};
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},
      fingerprintKey:'k'.repeat(64),runtime});
    const first=binding();
    assert.equal(first.complete,true,JSON.stringify(first.unknownInputs));
    assert(first.files.includes('plugin-artifact:::com.android.library'));
    assert.equal(JSON.stringify(first).includes(artifact),false);
    writeFileSync(artifact,'plugin-two');
    const changed=binding();
    assert(changed.unknownInputs.includes('plugin-artifact-changed:com.android.library'));
    assert.notEqual(changed.sha256,first.sha256);
    delete plugin.artifactPath;
    assert(binding().unknownInputs.includes('plugin-artifact-path-unavailable:com.android.library'));
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('modern plugin artifacts above the ordinary limit are bound and oversized artifacts fail closed',()=>{
  const base=mkdtempSync(join(tmpdir(),'large-plugin-artifact-'));
  const root=join(base,'project'),artifact=join(base,'kotlin-gradle-plugin.jar');
  try {
    mkdirSync(root);
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='large-plugin'\n");
    const bytes=Buffer.alloc(17 * 1024 * 1024, 0x41);
    writeFileSync(artifact,bytes);
    const plugin={project:':',id:'org.jetbrains.kotlin.android',implementation:'test.Plugin',version:'2.1.0',
      artifactSha256:createHash('sha256').update(bytes).digest('hex'),artifactPath:artifact};
    const runtime={version:1,gradleVersion:'8.11.1',javaVersion:'21',javaHome:'/tmp/java',javaVendor:'test',
      plugins:[plugin],tests:[]};
    const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},
      fingerprintKey:'k'.repeat(64),runtime});
    const first=binding();
    assert.equal(first.complete,true,JSON.stringify(first.unknownInputs));
    assert(first.files.includes('plugin-artifact:::org.jetbrains.kotlin.android'));
    bytes[0]=0x42;
    writeFileSync(artifact,bytes);
    assert(binding().unknownInputs.includes('plugin-artifact-changed:org.jetbrains.kotlin.android'));
    truncateSync(artifact,65 * 1024 * 1024);
    assert(binding().unknownInputs.includes('plugin-artifact-oversized:org.jetbrains.kotlin.android'));
  } finally { rmSync(base,{recursive:true,force:true}); }
});

test('literal Gradle environment reads bind excluded private keys while dynamic reads stay unknown',()=>{
  const root=mkdtempSync(join(tmpdir(),'gradle-environment-input-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='environment-input'\n");
    writeFileSync(join(root,'build.gradle'),"def token = System.getenv('ORCHESTRATOR_PRIVATE_TOKEN')\n");
    const binding=value=>projectInputBinding({gitRoot:root,buildRoot:root,
      environment:{ORCHESTRATOR_PRIVATE_TOKEN:value},fingerprintKey:'k'.repeat(64)});
    const first=binding('first-secret');
    assert.equal(first.complete,true,JSON.stringify(first.unknownInputs));
    assert(first.environmentKeys.includes('ORCHESTRATOR_PRIVATE_TOKEN'));
    assert.notEqual(first.sha256,binding('second-secret').sha256);
    assert.equal(JSON.stringify(first).includes('first-secret'),false);
    writeFileSync(join(root,'build.gradle'),"def token = System.getenv(propertyName)\n");
    assert(binding('first-secret').unknownInputs.includes('dynamic-environment-read:build.gradle'));
    writeFileSync(join(root,'build.gradle'),"def value = System.getProperty('private.repo')\n");
    assert(binding('first-secret').unknownInputs.includes('unbound-system-property:build.gradle'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('supported probe flags bind by meaning while changed or unknown arguments keep distinct bindings',()=>{
  const root=mkdtempSync(join(tmpdir(),'bounded-probe-args-'));
  try {
    assert.equal(spawnSync('git',['init','-q',root]).status,0);
    writeFileSync(join(root,'settings.gradle'),"rootProject.name='probe-args'\n");
    const binding=gradleArguments=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},
      fingerprintKey:'k'.repeat(64),gradleArguments});
    const two=binding(['--offline','--no-daemon']);
    assert.equal(two.complete,true,JSON.stringify(two.unknownInputs));
    assert.equal(binding(['--no-daemon','--offline']).sha256,two.sha256);
    assert.equal(binding(['--offline','--no-daemon','--offline']).sha256,two.sha256);
    assert.notEqual(binding(['--offline']).sha256,two.sha256);
    assert.notEqual(binding(['--offline','--init-script','a.gradle']).sha256,
      binding(['--init-script','a.gradle','--offline']).sha256);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('module property helpers bind the guarded root file and each literal fallback key', () => {
  const root = mkdtempSync(join(tmpdir(), 'module-property-helper-'));
  try {
    assert.equal(spawnSync('git', ['init', '-q', root]).status, 0);
    const module = join(root, 'library');
    mkdirSync(module);
    const file = join(module, 'build.gradle.kts');
    const script = `
val properties = Properties().apply {
    val source = rootProject.file("local.properties")
    if (source.exists()) { source.inputStream().use(::load) }
}
fun resolve(p: String, e: String, d: String = ""): String {
    return project.providers.gradleProperty(p).orNull ?: properties.getProperty(p) ?: System.getenv(e) ?: d
}
fun resolveInt(p: String, e: String, d: Int): Int {
    return resolve(p, e, d.toString()).toIntOrNull() ?: d
}
val value = resolveInt(p = "example.count", e = "ORCHESTRATOR_OPTION", d = 1)
`;
    const binding = (environment = {}) => projectInputBinding({
      gitRoot: root, buildRoot: root, environment, fingerprintKey: 'x'.repeat(64),
      staticDetection: { modules: [{ directory: module }] },
    });
    writeFileSync(file, script);
    const absent = binding();
    assert.equal(absent.complete, true, JSON.stringify(absent.unknownInputs));
    assert(absent.environmentKeys.includes('ORCHESTRATOR_OPTION'));
    assert(!absent.files.includes('library/local.properties'));
    const withEnv = binding({ORCHESTRATOR_OPTION: 'private-value'});
    assert.notEqual(withEnv.sha256, absent.sha256);
    assert(!JSON.stringify(withEnv).includes('private-value'));
    writeFileSync(join(root, 'local.properties'), 'example.count=4');
    assert.notEqual(binding().sha256, absent.sha256);
    for (const extra of ['::resolveInt', 'resolve("x", dynamicKey)', 'System.getenv(otherKey)',
      'resolveInt(p = "x", e = "PREFIX" + suffix, d = 1)']) {
      writeFileSync(file, script + '\nval other = ' + extra);
      assert(binding().unknownInputs.includes('dynamic-environment-read:library/build.gradle.kts'));
    }
    writeFileSync(file, script + '\nval other = file(dynamicPath).inputStream()');
    assert(binding().unknownInputs.includes('configuration-file-read:library/build.gradle.kts'));
  } finally { rmSync(root, {recursive: true, force: true}); }
});
