import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {projectInputBinding} from '../dist/adaptation/fingerprint.js';

function files(root) {
  return readdirSync(root, {withFileTypes:true}).flatMap(entry =>
    entry.isDirectory() ? files(join(root,entry.name)) : [join(root,entry.name)]);
}

test('repository included convention plugin is consumed by the product task and bound as an input',
  {timeout:180000}, () => {
    const root=mkdtempSync(join(tmpdir(),'orchestrator-included-plugin-'));
    try {
      const gradle=files(join(homedir(),'.gradle/wrapper/dists/gradle-9.4.1-all'))
        .find(file=>file.endsWith('/bin/gradle'));
      assert(gradle,'cached Gradle 9.4.1 is required for this integration');
      const put=(name,content)=>{
        const target=join(root,name);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,content);
      };
      put('settings.gradle',`pluginManagement { includeBuild('build-logic') }
rootProject.name='included-plugin-consumer'
include ':app'
`);
      put('build-logic/settings.gradle',"rootProject.name='build-logic'\n");
      put('build-logic/build.gradle',`plugins { id 'java-gradle-plugin' }
gradlePlugin { plugins { marker { id = 'fixture.convention'; implementationClass = 'FixturePlugin' } } }
`);
      const plugin=(value)=>`import org.gradle.api.Plugin;
import org.gradle.api.Project;
public class FixturePlugin implements Plugin<Project> {
  public void apply(Project project) {
    project.getTasks().register("productCheck", task -> task.doLast(action -> {
      try {
        java.nio.file.Path output = project.getLayout().getBuildDirectory().get().getAsFile().toPath().resolve("plugin-result.txt");
        java.nio.file.Files.createDirectories(output.getParent());
        java.nio.file.Files.writeString(output, "${value}");
      } catch (java.io.IOException error) { throw new RuntimeException(error); }
    }));
  }
}
`;
      put('build-logic/src/main/java/FixturePlugin.java',plugin('first'));
      put('app/build.gradle',"plugins { id 'fixture.convention' }\n");
      assert.equal(spawnSync('git',['init','-q'],{cwd:root}).status,0);
      const binding=()=>projectInputBinding({gitRoot:root,buildRoot:root,environment:{},
        fingerprintKey:'a'.repeat(64),entries:[':app:productCheck'],
        capabilities:{builds:[{root:'.',kind:'primary'},{root:'build-logic',kind:'plugin'}],modules:[]}});
      const before=binding();
      assert(before.files.includes('build-logic/src/main/java/FixturePlugin.java'));
      const run=()=>spawnSync(gradle,[':app:productCheck','--offline','--no-daemon','--console=plain'],
        {cwd:root,encoding:'utf8',timeout:120000});
      let result=run();assert.equal(result.status,0,result.stdout+result.stderr);
      assert.equal(readFileSync(join(root,'app/build/plugin-result.txt'),'utf8'),'first');
      put('build-logic/src/main/java/FixturePlugin.java',plugin('second'));
      assert.notEqual(binding().sha256,before.sha256);
      result=run();assert.equal(result.status,0,result.stdout+result.stderr);
      assert.equal(readFileSync(join(root,'app/build/plugin-result.txt'),'utf8'),'second');
    } finally {rmSync(root,{recursive:true,force:true});}
  });
