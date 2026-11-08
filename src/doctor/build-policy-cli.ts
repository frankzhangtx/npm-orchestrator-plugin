import {createRequire} from 'node:module';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {invariant,git,atomicJson} from '../queue/storage.js';
const shared=createRequire(import.meta.url)('../../templates/automation/verification/build-policy.cjs');
export function buildPolicyCli(args:string[]): unknown {
  const [action,directory,input,...extra]=args;
  invariant(directory && ['suggest','apply','show','select','diff'].includes(action ?? ''), 'Usage: build-policy suggest|apply|show|select|diff DIRECTORY [REPORT_OR_POLICY_JSON] [focused|build|prepare|POLICY_JSON]');
  const root=resolve(directory);
  invariant(extra.length<=1,'Unexpected build-policy arguments');
  if(action==='show')return shared.readPolicy(root);
  invariant(input,'A report or policy file is required');
  const value=JSON.parse(readFileSync(resolve(input),'utf8'));
  if(action==='select') return {buildPolicy:shared.selectPolicy(root,value)};
  if(action==='diff') {
    const config=JSON.parse(readFileSync(join(root,'automation/config.json'),'utf8'));
    const buildRoot=createRequire(import.meta.url)('../../templates/automation/verification/project.cjs').gradleBuildRoot(config,root);
    invariant(value.root===buildRoot && value.fingerprint===shared.inputFingerprint(buildRoot,value.entries,value.args),
      'Analysis is stale or belongs to another build');
    const policy=extra[0] ? JSON.parse(readFileSync(resolve(extra[0]),'utf8')) :
      existsSync(join(root,'automation/build-task-policy.json')) ? shared.readPolicy(root).policy : null;
    return {materialDifferences:shared.materialDifferences(value,policy),authority:'none'};
  }
  if(action==='suggest') {
    const config=JSON.parse(readFileSync(join(root,'automation/config.json'),'utf8'));
    const buildRoot=createRequire(import.meta.url)('../../templates/automation/verification/project.cjs').gradleBuildRoot(config,root);
    invariant(value.root===buildRoot && value.fingerprint===shared.inputFingerprint(buildRoot,value.entries,value.args),'Analysis is stale or belongs to another build');
    return {policy:shared.suggest(value,{buildRoot:relative(root,buildRoot)||'.',stage:extra[0]??'focused',source:`operator-reviewed:${shared.digest(value)}`}),
      instruction:'Review this proposal, save its policy object as JSON, then use build-policy apply. Analysis never grants permission.'};
  }
  invariant(!extra.length,'Unexpected apply arguments');
  invariant([1,2].includes(value.version) && Object.keys(value).sort().join()==='rules,version','Invalid project build policy');
  shared.validateRules(value.rules);
  invariant(value.rules.every((rule:Record<string,unknown>)=>Object.hasOwn(rule,'buildId')===(value.version===2)),
    'Mixed build policy rule versions');
  const file=shared.contained(root,'automation/build-task-policy.json');
  // This command is an explicit operator update. Preserve every previous policy.
  const runtime=git(root,['rev-parse','--path-format=absolute','--git-path','automation-runtime/build-policy-history']);
  mkdirSync(runtime,{recursive:true,mode:0o700});
  if(existsSync(file)) {
    const before=readFileSync(file);
    const history=join(runtime,`${shared.digest(before.toString('utf8'))}.json`);
    if(!existsSync(history))writeFileSync(history,before,{flag:'wx',mode:0o600});
  }
  atomicJson(file,value,0o644);
  return {path:file,sha256:shared.digest(value),enabled:false,note:'Commit the policy with planning inputs. Applying a policy does not enable strict mode or change approved contracts.'};
}
