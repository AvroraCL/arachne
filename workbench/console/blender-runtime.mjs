import {spawnBlenderWorker,stopOwnedWorker} from './owned-worker.mjs';

const cacheTime=3*60*1000,failureTime=5000;
let pending=null,cache=null,expires=0,child=null;
function checkCycles(){
  return new Promise(resolve=>{
    const unavailable=reason=>({available:false,version:null,gpus:[],renderPasses:false,reason});
    try{
      child=spawnBlenderWorker('devices');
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
