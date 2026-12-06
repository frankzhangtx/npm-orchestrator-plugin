"use strict";
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto');
const {buildMode} = require('./contract-protocol.cjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const digest = value => hash(canonical(value));
const taskPath = value => typeof value === 'string' && /^(?::[A-Za-z0-9_.-]+)+$/.test(value);
const safeRelative = value => typeof value === 'string' && value.length > 0 && !path.isAbsolute(value) &&
  !value.includes('\\') && value.split('/').every(p => p && p !== '.' && p !== '..' && !['.git','.gradle','.automation-plugin'].includes(p));
function contained(root, relative) {
  assert(safeRelative(relative), 'Invalid build policy path');
  const realRoot = fs.realpathSync(root), target = path.resolve(realRoot, relative);
  for (let cursor = target; cursor !== realRoot; cursor = path.dirname(cursor)) {
    try { assert(!fs.lstatSync(cursor).isSymbolicLink(), 'Build policy path contains a symbolic link'); } catch(error) { if(error.code !== 'ENOENT')throw error; }
  }
  let existing = target;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const real = fs.realpathSync(existing);
  assert(real !== realRoot ? real.startsWith(realRoot + path.sep) : existing === realRoot, 'Build policy symlink escapes root');
  assert(target.startsWith(realRoot + path.sep), 'Build policy escapes root');
  return target;
}
function inputFingerprint(root, entries, args = [], environment = process.env) {
  root = fs.realpathSync(root);
  assert(entries.length > 0 && entries.length <= 32 && entries.every(taskPath), 'Exact Gradle entries required');
  const top=cp.spawnSync('git',['-C',root,'rev-parse','--show-toplevel'],{encoding:'utf8'});
  assert(top.status===0,'Build analysis requires a Git root');
  const repository=fs.realpathSync(top.stdout.trim());
  // git supplies tracked plus untracked build inputs; ignored generated outputs are excluded.
  const result = cp.spawnSync('git', ['-C', repository, 'ls-files', '-co', '--exclude-standard', '-z'], {encoding:'utf8',maxBuffer:16*1024*1024});
  assert(result.status === 0, 'Build analysis requires a readable Git workspace');
  const files = [...new Set(result.stdout.split('\0').filter(Boolean))].filter(file =>
    !file.split('/').some(part => ['.git','.gradle','.automation-plugin','.opencode','node_modules'].includes(part)) &&
    /(^|\/)(settings|build)\.gradle(\.kts)?$|\.gradle(\.kts)?$|(^|\/)gradle\.properties$|(^|\/)gradlew(\.bat)?$|(^|\/)(gradle|buildSrc|build-logic|convention-plugins)\//.test(file)).sort();
  const inputs = files.map(file => {
    const full = contained(repository,file);
    return [file, fs.existsSync(full) ? hash(fs.readFileSync(full)) : 'missing'];
  });
  const home = environment.GRADLE_USER_HOME || path.join(require('node:os').homedir(),'.gradle');
  const settingsRoots=[...new Set(files.filter(file=>/(^|\/)settings\.gradle(\.kts)?$/.test(file))
    .map(file=>path.dirname(path.join(repository,file))))];
  const external = [...settingsRoots.map(directory=>path.join(directory,'local.properties')),
    path.join(root,'local.properties'),path.join(home,'gradle.properties'),path.join(home,'init.gradle'),path.join(home,'init.gradle.kts')];
  const init = path.join(home,'init.d');
  if(fs.existsSync(init)) for(const file of fs.readdirSync(init).sort()) if(/\.gradle(\.kts)?$/.test(file))external.push(path.join(init,file));
  const externalInputs=external.map(file=>[file.startsWith(root+path.sep)?path.relative(root,file):file,fs.existsSync(file)?hash(fs.readFileSync(file)):'missing']);
  const env = Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !/^(AUTOMATION_|OPENCODE_|ORCHESTRATOR_|PWD$|OLDPWD$|SHLVL$|_$|TERM|COLORTERM|NODE_TEST_CONTEXT)/.test(key)).sort(([a],[b])=>a.localeCompare(b)));
  const java = cp.spawnSync(environment.JAVA_HOME ? path.join(environment.JAVA_HOME,'bin/java') : 'java', ['-version'],
    {encoding:'utf8',timeout:10000,env:environment});
  return digest({version:2,selectedBuildRoot:path.relative(repository,root).split(path.sep).join('/')||'.',
    analyzerSha256:hash(fs.readFileSync(path.join(__dirname,'build-graph.init.gradle'))),entries:[...entries].sort(),args,
    inputs,externalInputs,environment:digest(env),java:{status:java.status,output:java.stderr,error:java.error?.code}});
}
function validateRules(rules) {
  assert(Array.isArray(rules) && rules.length <= 4096, 'Invalid build policy rules');
  const ids = new Set();
  for (const rule of rules) {
    const legacy='buildRoot,deleteTargets,dependencies,entryTasks,finalizers,id,inputFingerprint,source,stage,task,type,variant';
    const composite='buildId,buildRoot,deleteTargets,dependencies,dependencyRefs,entryTasks,finalizerRefs,finalizers,id,inputFingerprint,localTask,source,stage,task,type,variant';
    assert(rule && [legacy,composite].includes(Object.keys(rule).sort().join()), 'Invalid build rule fields');
    const qualified=Object.hasOwn(rule,'buildId');
    assert(typeof rule.id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(rule.id) && !ids.has(rule.id), 'Invalid or duplicate rule id');ids.add(rule.id);
    assert(taskPath(rule.task) && typeof rule.type === 'string' && /^[A-Za-z0-9_.$]+$/.test(rule.type), 'Invalid build task identity');
    assert(rule.buildRoot === '.' || safeRelative(rule.buildRoot), 'Invalid build root');
    if(qualified) {
      assert((rule.buildId===':' || taskPath(rule.buildId)) && taskPath(rule.localTask) &&
        (rule.buildId === ':' ? rule.localTask : rule.buildId + rule.localTask) === rule.task,
        'Invalid composite build task identity');
      for(const key of ['dependencyRefs','finalizerRefs']) {
        assert(Array.isArray(rule[key]) && rule[key].every(ref=>ref && Object.keys(ref).sort().join()==='buildRoot,task' &&
          (ref.buildRoot==='.' || safeRelative(ref.buildRoot)) && taskPath(ref.task)), 'Invalid composite dependency identity');
        assert(new Set(rule[key].map(ref=>canonical(ref))).size===rule[key].length,'Duplicate composite dependency identity');
      }
    }
    assert(['focused','build','prepare'].includes(rule.stage) && typeof rule.variant === 'string' && rule.variant.length <= 128, 'Invalid rule context');
    for(const key of ['entryTasks','dependencies','finalizers']) assert(Array.isArray(rule[key]) && (key !== 'entryTasks' || rule[key].length > 0) && rule[key].every(taskPath) && new Set(rule[key]).size === rule[key].length, 'Invalid rule graph edges');
    assert(/^[a-f0-9]{64}$/.test(rule.inputFingerprint) && typeof rule.source === 'string' && rule.source.length > 0, 'Rule requires input fingerprint and authorization source');
    assert(Array.isArray(rule.deleteTargets), 'Invalid delete targets');
    for(const target of rule.deleteTargets) {
      assert(target && Object.keys(target).sort().join() === 'excludes,includes,kind,root' && safeRelative(target.root) && ['tree','path'].includes(target.kind), 'Invalid deletion root');
      for(const key of ['includes','excludes']) assert(Array.isArray(target[key]) && target[key].every(p => typeof p === 'string' && /^[A-Za-z0-9_.*?/-]+$/.test(p) && !p.startsWith('/') && !p.split('/').includes('..')), 'Invalid deletion pattern');
      assert(target.kind !== 'path' || (target.includes.length === 0 && target.excludes.length === 0), 'Path deletion cannot be represented as filtered tree');
    }
  }
}
function readPolicy(root) {
  const file = contained(root, 'automation/build-task-policy.json');
  assert(!fs.lstatSync(file).isSymbolicLink(), 'Policy must be a regular file');
  const policy = JSON.parse(fs.readFileSync(file,'utf8'));
  assert([1,2].includes(policy.version) && Object.keys(policy).sort().join() === 'rules,version', 'Invalid project build policy');
  assert(policy.rules.every(rule=>Object.hasOwn(rule,'buildId') === (policy.version===2)), 'Mixed build policy rule versions');
  validateRules(policy.rules);return {policy,sha256:digest(policy)};
}
function checkSnapshot(contract, root) {
  if (buildMode(contract) !== 'allowlist') return;
  const {policy,sha256} = readPolicy(root);
  assert(sha256 === contract.buildPolicy.policySha256, 'Project build policy changed after approval');
  for (const closure of contract.buildPolicy.rules) {
    const selected=policy.rules.filter(rule=>rule.stage===closure.stage && canonical([...rule.entryTasks].sort())===canonical([...closure.entryTasks].sort()));
    assert(selected.length>0 && digest(selected)===closure.sha256, 'Contract contains an unauthorized build closure');
  }
}
function runtimeRules(contract, root, buildRoot, entries, stage) {
  checkSnapshot(contract,root);
  const fingerprint = inputFingerprint(buildRoot, entries);
  const closure = contract.buildPolicy.rules.find(rule => rule.stage === stage && canonical([...rule.entryTasks].sort()) === canonical([...entries].sort()));
  assert(closure, 'No authorized build closure for the requested stage and entries');
  const rules = readPolicy(root).policy.rules.filter(rule => rule.stage === stage && canonical([...rule.entryTasks].sort()) === canonical([...entries].sort()));
  assert(rules.length > 0, 'No authorized build closure for the requested stage and entries');
  const relative = path.relative(root,buildRoot).split(path.sep).join('/') || '.';
  for(const rule of rules) {
    assert((Object.hasOwn(rule,'buildId') || rule.buildRoot === relative) && rule.inputFingerprint === fingerprint,
      'Build analysis fingerprint changed; refresh and approve the policy');
    const owner = rule.buildRoot === '.' ? root : contained(root,rule.buildRoot);
    for(const target of rule.deleteTargets)contained(owner,target.root);
  }
  return rules;
}
function joinBuildGraphs(records, selectedRoot) {
  assert(records.length > 0 && records.length <= 128, 'Invalid number of build graphs');
  const reports = records.map(record => JSON.parse(record[1]));
  if (reports.length === 1 && reports[0].version === 1) return reports[0];
  assert(reports.every(report => report.version === 2 && typeof report.root === 'string' &&
    Array.isArray(report.includes) && Array.isArray(report.nodes)), 'Mixed or malformed build graph records');
  const git = cp.spawnSync('git',['-C',selectedRoot,'rev-parse','--show-toplevel'],{encoding:'utf8'});
  assert(git.status === 0, 'Build graph requires a Git root');
  const repository = fs.realpathSync(git.stdout.trim());
  const safeRoot = value => {
    assert(path.isAbsolute(value), 'Included build root must be absolute');
    const absolute = path.resolve(value), canonicalRoot = fs.realpathSync(absolute);
    assert(canonicalRoot === repository || canonicalRoot.startsWith(repository + path.sep), 'Included build escapes the repository');
    const checked = absolute === repository || absolute.startsWith(repository + path.sep) ? absolute : canonicalRoot;
    for(let cursor=checked;cursor!==repository;cursor=path.dirname(cursor))
      assert(!fs.lstatSync(cursor).isSymbolicLink(), 'Included build root contains a symbolic link');
    return canonicalRoot;
  };
  const selected = safeRoot(selectedRoot);
  const byRoot = new Map();
  for(const report of reports) {
    const root = safeRoot(report.root);
    assert(!byRoot.has(root), 'Duplicate build graph identity');
    byRoot.set(root,report);
  }
  assert(byRoot.has(selected), 'Selected build graph is missing');
  const ids = new Map([[selected,':']]), queue = [selected];
  while(queue.length) {
    const parent = queue.shift(), report = byRoot.get(parent);
    if(!report) continue;
    for(const include of report.includes) {
      assert(include && typeof include.name === 'string' && /^[A-Za-z0-9_.-]+$/.test(include.name), 'Invalid included build alias');
      const child = safeRoot(include.root), id = ids.get(parent) === ':' ? `:${include.name}` : `${ids.get(parent)}:${include.name}`;
      assert(!ids.has(child) || ids.get(child) === id, 'Ambiguous included build identity');
      if(!ids.has(child)) {ids.set(child,id);queue.push(child);}
    }
  }
  assert([...byRoot.keys()].every(root => ids.has(root)), 'Unregistered build graph output');
  const qualified = (root, local) => {
    assert(taskPath(local) && ids.has(root), 'Unknown graph task identity');
    const buildId = ids.get(root);
    return buildId === ':' ? local : buildId + local;
  };
  const composite = reports.length > 1 || reports.some(report => report.nodes.some(node =>
    [...(node.dependencyRefs??[]),...(node.finalizerRefs??[])].some(ref => safeRoot(ref.root) !== selected)));
  const nodes = reports.flatMap(report => {
    const owner = safeRoot(report.root), buildId = ids.get(owner);
    return report.nodes.map(node => {
      assert(taskPath(node.task) && Array.isArray(node.dependencies) && Array.isArray(node.finalizers), 'Malformed task graph node');
      const mapped = (refs, legacy) => {
        assert(Array.isArray(refs) && refs.length === legacy.length &&
          refs.every(ref => ref && taskPath(ref.task) && typeof ref.root === 'string'), 'Missing graph dependency identity');
        assert(canonical(refs.map(ref=>ref.task).sort()) === canonical([...legacy].sort()), 'Graph dependency identity differs from task graph');
        return refs.map(ref=>qualified(safeRoot(ref.root),ref.task)).sort();
      };
      const {dependencyRefs,finalizerRefs,...rest} = node;
      const relativeRoot = root => path.relative(repository,root).split(path.sep).join('/') || '.';
      const refs = source => source.map(ref=>({buildRoot:relativeRoot(safeRoot(ref.root)),task:ref.task}));
      return {...rest,task:qualified(owner,node.task),dependencies:mapped(dependencyRefs,node.dependencies),
        finalizers:mapped(finalizerRefs,node.finalizers),...(composite?{buildId,localTask:node.task,
          buildRoot:relativeRoot(owner),dependencyRefs:refs(dependencyRefs),finalizerRefs:refs(finalizerRefs)}:{})};
    });
  }).sort((a,b)=>a.task.localeCompare(b.task));
  assert(new Set(nodes.map(node=>node.task)).size === nodes.length, 'Duplicate qualified graph task');
  return {version:composite?2:1,root:selected,nodes};
}
function analyze(root, entries, options = {}) {
  root = fs.realpathSync(root);
  const args = options.args ?? [];
  assert(Array.isArray(args) && args.every(arg => typeof arg === 'string' && /^(-P[A-Za-z0-9_.-]+=[^\r\n\0]*|--offline|--no-daemon)$/.test(arg)), 'Unsupported analysis arguments');
  const fingerprint = inputFingerprint(root,entries,args);
  const timeout = options.timeoutMs ?? 120000;
  assert(Number.isInteger(timeout) && timeout >= 1000 && timeout <= 300000, 'Analysis timeout outside budget');
  const started = Date.now();
  const supervised = cp.spawnSync(process.execPath, [path.join(__dirname,'build-analysis-process.cjs'), JSON.stringify({
    executable:path.join(root,'gradlew'),args:[...entries,...args,'--dry-run','--no-configuration-cache',...(args.includes('--no-daemon') ? [] : ['--no-daemon']),'--console=plain','--init-script',path.join(__dirname,'build-graph.init.gradle')],cwd:root,timeoutMs:timeout,
    parentPid:process.pid,cancelFile:options.cancelFile??null})],
    {cwd:root,env:options.environment??process.env,encoding:'utf8',timeout:timeout+15000,maxBuffer:20*1024*1024});
  const result = supervised.status === 0 ? JSON.parse(supervised.stdout) : {status:null,signal:supervised.signal,error:{message:supervised.error?.message ?? 'Analysis supervisor failed'},stdout:'',stderr:supervised.stderr};
  if(typeof result.error === 'string') result.error={message:result.error};
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  const records = [...output.matchAll(/^ORCHESTRATOR_BUILD_GRAPH=(.+)$/gm)];
  let graph = null, diagnostic = result.error?.message ?? null;
  try { graph=joinBuildGraphs(records,root); } catch(error) { diagnostic ??= error.message || 'Malformed build graph'; }
  if(graph && (![1,2].includes(graph.version) || graph.root !== fs.realpathSync(root) || !Array.isArray(graph.nodes))) {graph=null;diagnostic='Invalid graph identity';}
  const changed = inputFingerprint(root,entries,args) !== fingerprint;
  const ok = result.status === 0 && !result.error && graph !== null && !changed;
  return {version:1,root:fs.realpathSync(root),entries,args,fingerprint,generatedAt:new Date().toISOString(),durationMs:Date.now()-started,
    result:{ok,exitCode:result.status,signal:result.signal,error:changed?'Build inputs changed during analysis':diagnostic,outputSha256:hash(output)},
    nodes:graph?.nodes ?? [],unknown:graph?.nodes.flatMap(n=>n.unknown.map(reason=>({task:n.task,reason}))) ?? [],log:output};
}
function suggest(report, {buildRoot='.',stage='focused',variant='',source} = {}) {
  assert(report.result.ok, 'Cannot authorize failed or unknown analysis');
  assert(report.unknown.length === 0, 'Cannot authorize unknown build actions: '+
    report.unknown.slice(0,16).map(item=>`${item.task}: ${item.reason}`).join('; '));
  const composite=report.nodes.some(node=>node.buildId!==undefined);
  assert(!composite || report.nodes.every(node=>node.buildId!==undefined),'Mixed composite graph identities');
  const rules=report.nodes.filter(node=>composite || !node.test).map(node=>({id:hash(canonical([report.fingerprint,stage,node.task])).slice(0,24),task:node.task,type:node.type,
    buildRoot:composite?node.buildRoot:buildRoot,entryTasks:report.entries,stage,variant,deleteTargets:node.deleteTargets,
    dependencies:node.dependencies,finalizers:node.finalizers,inputFingerprint:report.fingerprint,source,
    ...(composite?{buildId:node.buildId,localTask:node.localTask,dependencyRefs:node.dependencyRefs,finalizerRefs:node.finalizerRefs}:{})}));
  validateRules(rules);return {version:composite?2:1,rules};
}
// A diagnostic view only. The graph and policy still need their normal
// fingerprint, closure and execution checks before any task can run.
function materialDifferences(report, policy = null) {
  assert(report && Array.isArray(report.entries) && Array.isArray(report.nodes) &&
    report.result && typeof report.result.ok === 'boolean', 'Invalid build analysis report');
  if(policy !== null)validateRules(policy.rules);
  const differences = [];
  const add = (code, task, detail) => differences.push({code,task,detail});
  if(!report.result.ok)add('ANALYSIS_NOT_READY',null,report.result.error ?? 'Build graph analysis did not complete');
  const rules = policy?.rules ?? [];
  for(const node of report.nodes) {
    const matches = rules.filter(rule => rule.task === node.task &&
      rule.inputFingerprint === report.fingerprint &&
      (!Object.hasOwn(rule,'buildId') || rule.buildId === node.buildId &&
        rule.buildRoot === node.buildRoot && rule.localTask === node.localTask) &&
      canonical([...rule.entryTasks].sort()) === canonical([...report.entries].sort()));
    if(node.unknown?.length) for(const reason of node.unknown)add('UNKNOWN_ACTION',node.task,String(reason));
    if(!matches.length && rules.length && !node.test)add('TASK_OUTSIDE_POLICY',node.task,'No exact task closure matches this graph');
    const approved = matches.some(rule => rule.type === node.type &&
      canonical(rule.deleteTargets) === canonical(node.deleteTargets));
    if(!approved && node.deleteTargets?.length)add('DELETE_SCOPE_CHANGE',node.task,
      'Deletion roots or patterns require an exact reviewed rule');
    if(!approved && /(?:^|\.)(?:Exec|JavaExec|ExecOperations)(?:$|\.)/.test(node.type))
      add('EXEC_ACTION_CHANGE',node.task,'Process execution requires a reviewed task graph');
    if(!approved && (/(?:^|:)(?:publish|upload)(?:[A-Z:]|$)/i.test(node.task) ||
      /(?:Publish|Upload|Deploy)/.test(node.type)))
      add('PUBLISH_ACTION_CHANGE',node.task,'Publication requires a reviewed task graph');
  }
  return {version:1,status:differences.length?'requiresRevision':rules.length===0?'noReviewedPolicy':'withinReviewedScope',differences};
}
module.exports = {canonical,digest,contained,inputFingerprint,validateRules,readPolicy,checkSnapshot,runtimeRules,analyze,suggest,materialDifferences};
function cacheDirectory(root) {
  const result=cp.spawnSync('git',['-C',root,'rev-parse','--path-format=absolute','--git-path','automation-runtime/build-analysis'],{encoding:'utf8'});
  assert(result.status===0,'Cannot locate build analysis cache');return result.stdout.trim();
}
function cachedAnalysis(root,entries,args=[]) {
  const file=path.join(cacheDirectory(root),digest({entries:[...entries].sort(),args})+'.json');
  if(!fs.existsSync(file))return {status:'missing',file};
  try {
    assert(!fs.lstatSync(file).isSymbolicLink(),'Analysis report is a symbolic link');
    const report=JSON.parse(fs.readFileSync(file,'utf8'));
    assert(report.version===1 && Array.isArray(report.nodes) && report.result && report.root===fs.realpathSync(root) &&
      canonical(report.entries)===canonical(entries) && canonical(report.args)===canonical(args),'Malformed analysis report');
    const fingerprint=inputFingerprint(root,entries,args);
    return {status:report.fingerprint!==fingerprint?'stale':report.result.ok?'current':'failed',file,report};
  }catch(error){return {status:'invalid',file,error:error.message};}
}
function saveAnalysis(root,entries,options={}) {
  const report=analyze(root,entries,options),directory=cacheDirectory(root);
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  assert(!fs.lstatSync(directory).isSymbolicLink(),'Analysis cache is a symbolic link');
  const key=digest({entries:[...entries].sort(),args:options.args??[]});
  const {log,...record}=report;
  const history=path.join(directory,`${key}-${Date.now()}-${crypto.randomUUID()}`);
  fs.writeFileSync(history+'.log',log,{flag:'wx',mode:0o600});
  fs.writeFileSync(history+'.json',JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  const temporary=history+'.tmp';fs.writeFileSync(temporary,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temporary,path.join(directory,key+'.json'));
  return {report:record,evidence:history+'.json',log:history+'.log'};
}
module.exports.cachedAnalysis=cachedAnalysis;
module.exports.saveAnalysis=saveAnalysis;

function closureSnapshots(policy) {
  validateRules(policy.rules);
  const groups=new Map();
  for(const rule of policy.rules) {
    const key=canonical({stage:rule.stage,entryTasks:[...rule.entryTasks].sort()});
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(rule);
  }
  return [...groups].map(([key,rules])=>({...JSON.parse(key),sha256:digest(rules)}));
}
function selectPolicy(root,contract) {
  const {policy,sha256}=readPolicy(root),scope=contract.verification.scope;
  const targets=contract.targetTests,regressions=scope.regressionTests;
  const groups=[targets,regressions,regressions.filter(t=>!targets.some(x=>x.gradleTask===t.gradleTask&&x.filter===t.filter))]
    .filter(group=>group.length).map(group=>({stage:'focused',entryTasks:[...new Set(group.map(t=>t.gradleTask))].sort()}));
  for(const tasks of Object.values(scope.tasks))if(tasks.length)groups.push({stage:'build',entryTasks:[...tasks].sort()});
  if(scope.buildMode==='clean')groups.push({stage:'prepare',entryTasks:require('./bounded-execution.cjs').cleanTasks(contract)});
  const closures=closureSnapshots(policy);
  const required=[...new Map(groups.map(group=>[canonical(group),group])).values()];
  return {version:1,buildTaskAllowlistEnabled:true,policySha256:sha256,rules:required.map(group=>{
    const closure=closures.find(closure=>closure.stage===group.stage&&canonical(closure.entryTasks)===canonical(group.entryTasks));
    assert(closure,'Missing authorized stage closure: '+canonical(group));return closure;
  })};
}
module.exports.closureSnapshots=closureSnapshots;
module.exports.selectPolicy=selectPolicy;
