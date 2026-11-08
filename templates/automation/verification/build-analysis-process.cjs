"use strict";
// Supervise the analysis process group so timeout/output limits also stop the
// wrapper's JVM descendants. This helper emits only one bounded JSON result.
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const spec=JSON.parse(process.argv[2]);
let stdout='',stderr='',size=0,error=null,ended=false,forced;
const child=spawn(spec.executable,spec.args,{cwd:spec.cwd,detached:true,stdio:['ignore','pipe','pipe']});
function stop(reason) {
  if(error)return;
  error=reason;
  try{process.kill(-child.pid,'SIGTERM');}catch{}
  forced=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{}},1000);
}
const collect=(name,chunk)=>{
  size+=chunk.length;
  if(size>8*1024*1024){stop('Analysis output budget exceeded');return;}
  if(name==='stdout')stdout+=chunk.toString();else stderr+=chunk.toString();
};
child.stdout.on('data',chunk=>collect('stdout',chunk));child.stderr.on('data',chunk=>collect('stderr',chunk));
child.on('error',err=>{error=err.message;});
const timer=setTimeout(()=>stop('Analysis time budget exhausted'),spec.timeoutMs);
const ownerWatch=Number.isInteger(spec.parentPid)&&spec.parentPid>0
  ? setInterval(()=>{try{process.kill(spec.parentPid,0);}catch{stop('Analysis owner exited');}},250)
  : null;
const cancelWatch=typeof spec.cancelFile==='string'&&require('node:path').isAbsolute(spec.cancelFile)
  ? setInterval(()=>{if(fs.existsSync(spec.cancelFile))stop('Analysis cancel requested');},100)
  : null;
function finish(status,signal){
  if(ended)return;ended=true;clearTimeout(timer);if(ownerWatch)clearInterval(ownerWatch);if(cancelWatch)clearInterval(cancelWatch);
  // If cancellation began, let the kill deadline run even if the wrapper exits
  // before a descendant that still holds the process group.
  const emit=()=>process.stdout.write(JSON.stringify({status,signal,stdout,stderr,error}));
  if(error&&forced)setTimeout(emit,1100);else emit();
}
child.on('close',finish);
process.on('SIGTERM',()=>stop('Analysis supervisor interrupted'));
