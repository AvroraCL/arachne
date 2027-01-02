import {availableParallelism} from 'node:os';
import {Worker} from 'node:worker_threads';
import {geometryFields} from './public/uv-selection-geometry.mjs';
import {bindAttributes} from './geometry-attributes.mjs';

// One extra kernel per active mesh worker, no persistent process. Keep both
// chunks bounded and merge in sample order, independent of scheduling.
const chunk=8192;
let worker,idle,busy=false;
function dispatch(job){
  clearTimeout(idle);
  worker??=new Worker(new URL('./geometry-field-worker.mjs',import.meta.url));
  const thread=worker;
  thread.ref();
  return new Promise(resolve=>{
    const fail=()=>{
      worker=undefined;
      finish(null);
      void thread.terminate();
    };
    const finish=reply=>{
      thread.off('error',fail);
      thread.off('exit',fail);
      thread.off('message',finish);
      if(reply){
        thread.unref();
        idle=setTimeout(()=>{worker=undefined;void thread.terminate();},15000);
        idle.unref();
      }
      resolve(reply);
    };
    thread.once('exit',fail);
    thread.once('error',fail);
    thread.once('message',finish);
    try{thread.postMessage(job,[job.rows.buffer]);}catch{fail();}
  });
}
export async function sampleFields(field,samples,records,info){
  if(!field.length)return new Float64Array(samples.length).fill(1);
  // Single precision is opt-in. Leave conditional topology and named
  // attributes on the exact WASM path, even when GPU fields are requested.
  if(process.env.ARACHNE_GPU_FIELDS==='1'&&samples.length>=65536&&samples.length<=1800000&&
    field.length<=32&&field.filter(op=>op.type==='noise').length*samples.length>=1000000&&
    !field.some(op=>['named','exists','switch'].includes(op.type))){
    try{
      const {computeFields}=await import('./gpu-fields.mjs');
      const {backend,values}=await computeFields({field,rows:samples});
      info.fieldBackend=backend;
      return values;
    }catch(error){
      if(process.env.ARACHNE_GPU_TRACE==='1')console.warn('GPU fields:',error.message);
    }
  }
  const out=new Float64Array(samples.length);
  function pack(at){
    const count=Math.min(chunk,samples.length-at),rows=new Float64Array(count*9);
    for(let j=0;j<count;j++)rows.set(samples[at+j],9*j);
    return {field:bindAttributes(field,records?.slice(at,at+count)),rows};
  }
  function run(at){
    const job=pack(at);
    out.set(geometryFields(job.field,job.rows),at);
  }
  // Avoid paying worker startup costs on small or inexpensive fields.
  const parallel=!busy&&availableParallelism()>1&&samples.length>=chunk*4&&
    field.some(x=>x.type==='noise'||x.operation==='power'||field.length>=12);
  if(parallel)busy=true;
  try{
    let i=0;
    if(parallel)for(;i+chunk*2<=samples.length;i+=chunk*2){
      let pending;
      try{pending=dispatch(pack(i+chunk));}catch{break;}
      let reply;
      try{run(i);}finally{reply=await pending;}
      if(!reply){run(i+chunk);i+=chunk*2;break;}
      if(reply.error)throw Error(reply.error);
      out.set(reply.result,i+chunk);
      info.parallel=true;
    }
    for(;i<samples.length;i+=chunk)run(i);
  }finally{
    if(parallel)busy=false;
  }
  return out;
}
