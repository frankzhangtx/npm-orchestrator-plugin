"use strict";
const cp=require('node:child_process');
const {matchesPath}=require('./contract.cjs');
const snapshot=require('./baseline-snapshot.cjs');
// Read committed test conventions, never the worker's mutable tests. This is a
// compatibility preview, not evidence that a future test has executed.
function inspect(root,head,contract,config) {
  if(!require("./contract-protocol.cjs").buildPolicyVersion(contract.schemaVersion))return null;
  if(!/^[a-f0-9]{40,64}$/.test(head))throw new Error('Framework preflight requires a fixed commit');
  const git=args=>{
    const result=cp.spawnSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:8*1024*1024});
    if(result.status!==0)throw new Error('Cannot read committed test conventions');return result.stdout;
  };
  const paths=config.androidProject?.capabilities?.modules.filter(module=>contract.targetTests.some(t=>t.gradleTask.startsWith(module.gradlePath+':')))
    .flatMap(module=>module.sources.filter(s=>s.kind==='test').flatMap(s=>s.paths)) ?? config.androidProject?.testPaths ?? [];
  const files=git(['ls-tree','-rz','--name-only',head]).split('\0').filter(file=>/\.(kt|java)$/.test(file)&&paths.some(pattern=>matchesPath(pattern,file)));
  // Include exact target classes and conventional bases before sampling neighbors.
  const names=contract.targetTests.map(t=>t.filter.split('.').at(-1));
  files.sort((a,b)=>Number(/Base.*Test|Test.*Base/.test(b)||names.some(n=>b.endsWith('/'+n+'.kt')||b.endsWith('/'+n+'.java')))-Number(/Base.*Test|Test.*Base/.test(a)||names.some(n=>a.endsWith('/'+n+'.kt')||a.endsWith('/'+n+'.java')))||a.localeCompare(b));
  const selected=files.slice(0,128),sources={};let bytes=0;
  for(const file of selected){const source=git(['show',`${head}:${file}`]);bytes+=Buffer.byteLength(source);if(bytes>2*1024*1024)break;sources[file]=source;}
  const definitions=Object.entries(sources).map(([file,source])=>snapshot.describeTestSource(source,file,{sources})).filter(Boolean);
  const conventions={inherited:0,robolectric:0,parameterized:0,dynamic:0};
  for(const source of Object.values(sources)) {
    if(/\bclass\s+\w+[^\{]*(?::|extends)\s*\w+/.test(source))conventions.inherited++;
    if(/Robolectric/.test(source))conventions.robolectric++;
    if(/Parameterized|ParameterizedTest/.test(source))conventions.parameterized++;
    if(/TestFactory|TestTemplate|RepeatedTest/.test(source))conventions.dynamic++;
  }
  return {version:1,planningHead:head,testsExecuted:false,futureTestsDiscovered:false,filesInspected:Object.keys(sources).length,
    partial:Object.keys(sources).length<files.length,conventions,
    unresolved:definitions.filter(d=>d.mapping==='unsupported').slice(0,16).map(({path,reason})=>({path,reason})),
    recommendation:conventions.parameterized||conventions.dynamic?'Approve exact runtime baseline/discovery before relying on dynamic identities.':
      'Known ordinary inherited tests can use source snapshots; all actual cases must match sealed declarations and runtime results.'};
}
module.exports={inspect};
