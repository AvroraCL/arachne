import {accessSync,constants,readdirSync,statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnOwnedWorker,stopOwnedWorker} from './owned-worker.mjs';

function windowsBlender(env){
  const roots=[env.ProgramW6432,env.ProgramFiles,env.LOCALAPPDATA&&path.join(env.LOCALAPPDATA,'Programs')];
  for(const root of new Set(roots.filter(value=>value&&path.isAbsolute(value)))){
    const foundation=path.join(root,'Blender Foundation');
    let versions=[];
    try{
      versions=readdirSync(foundation).filter(name=>/^Blender \d+(?:\.\d+)*$/.test(name))
        .sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
    }catch{}
    const candidates=[...versions,'Blender'].map(name=>path.join(foundation,name,'blender.exe'));
    candidates.push(path.join(root,'Blender','blender.exe'));
    for(const file of candidates){
      try{if(statSync(file).isFile())return file;}catch{}
    }
  }
  return 'blender.exe';
}

export function blenderExecutable(env=process.env,platform=process.platform){
  if(env.ARACHNE_BLENDER)return env.ARACHNE_BLENDER;
  if(platform==='win32')return windowsBlender(env);
  if(platform==='darwin'){
    const relative='Applications/Blender.app/Contents/MacOS/Blender';
    for(const file of [path.join('/',relative),path.join(os.homedir(),relative)]){
      try{accessSync(file,constants.X_OK);return file;}catch{}
    }
  }
  return 'blender';
}

export function blenderScriptArgs(script,args=[],{factory=true}={}){
  // Blender's embedded Python ignores PYTHONDONTWRITEBYTECODE in isolated mode.
  // Workers must leave the signed Mac application and installed sources read-only.
  return ['--background',...(factory?['--factory-startup']:[]),'--disable-autoexec','--python-exit-code','1',
    '--python-expr','import sys; sys.dont_write_bytecode = True','--python',script,'--',...args];
}

const cacheTime=3*60*1000,failureTime=5000;
let pending=null,cache=null,expires=0,child=null;
function checkCycles(){
  return new Promise(resolve=>{
    const unavailable=reason=>({available:false,version:null,gpus:[],renderPasses:false,reason});
    const script=path.join(import.meta.dirname,'blender_cycles_devices.py');
    try{
      child=spawnOwnedWorker(blenderExecutable(),blenderScriptArgs(script),{cyclesDeviceProbe:true});
    }catch(error){
      resolve(unavailable(error.message));return;
    }
    let bytes='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{bytes+=chunk;});
    child.stderr.resume();
    child.once('error',error=>resolve(unavailable(error.message)));
    child.once('close',code=>{
      child=null;
      if(code===0){
        try{resolve(JSON.parse(bytes));return;}catch{}
      }
      resolve(unavailable('无法读取 Cycles 设备探测结果。'));
    });
  });
}

export function cyclesDevices({refresh=false}={}){
  if(pending)return pending;
  const now=Date.now();
  if(cache&&now<expires&&(!refresh||now<cache.checkedAt+failureTime))return Promise.resolve(cache);
  pending=checkCycles().then(result=>{
    const checkedAt=Date.now();
    cache={...result,checkedAt};
    expires=checkedAt+(result.available?cacheTime:failureTime);
    return cache;
  }).finally(()=>{pending=null;});
  return pending;
}

export function stopCyclesDeviceProbe(){if(child)stopOwnedWorker(child);}
