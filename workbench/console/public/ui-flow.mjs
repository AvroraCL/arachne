import {planUIGesture} from './uv-selection-geometry.mjs';
import {validateViewport,viewportReadOnly} from './viewport-commands.mjs';
import {validateDuplicate} from './ui-duplicate.mjs';
// v1 has no DOM, CSS, script evaluation, timers for synchronization or project
// mutators. Hosts supply the control catalogue, state reader and presentation.
const operations=new Set(['click','set','reveal','view','objects','assert','wait','checkpoint','pause','stroke','drag','duplicate']);
const scalar=v=>typeof v==='boolean'||typeof v==='string'&&v.length<=4096||Number.isFinite(v);
const bounded=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const fields={
  objects:['value'],duplicate:['value','writes'],
  stroke:['target','value','writes'],drag:['target','value','writes'],
  click:['target','writes','bind'],set:['target','value','writes'],reveal:['target'],
  view:['value'],assert:['target','path','equals'],wait:['target','path','equals'],
  checkpoint:['name'],pause:['ms']
};
function camera(c){
  if(typeof c==='string')return ['fit','front','back','left','right','top','bottom','oblique','selection'].includes(c);
  const vec=v=>Array.isArray(v)&&v.length===3&&v.every(n=>bounded(n,-1e9,1e9));
  return ['perspective','orthographic'].includes(c?.projection)&&vec(c.eye)&&vec(c.target)&&vec(c.up)&&
    Math.hypot(...c.up)>1e-8&&Math.hypot(...c.eye.map((n,i)=>n-c.target[i]))>1e-8&&
    bounded(c.fov,1,179)&&bounded(c.orthoHeight,1e-10,1e10);
}
export function validateFlow(script){
  if(script?.version!==1||!Array.isArray(script.steps)||!script.steps.length||script.steps.length>1000)
    throw Error('需要 version 1 脚本，包含 1–1000 步');
  const names=new Set();
  for(const [i,s] of script.steps.entries()){
    const fail=what=>{throw Error('第 '+(i+1)+' 步无效 · '+what);};
    if(!operations.has(s?.op))fail('操作');
    const keys=['op','caption','timeout',...fields[s.op]];
    for(const k of Object.keys(s))if(!keys.includes(k))fail(k);
    if(s.caption!==undefined&&(typeof s.caption!=='string'||s.caption.length>300))fail('caption');
    if(s.timeout!==undefined&&!bounded(s.timeout,1,120000))fail('timeout');
    if(s.target!==undefined||['click','set','reveal'].includes(s.op)){
      if(typeof s.target!=='string'||!s.target.length||s.target.length>512||/[\x00-\x1f]/.test(s.target))fail('target');
    }
    if(s.writes!==undefined&&![0,1].includes(s.writes))fail('writes');
    if(s.bind!==undefined&&(!['material.paint','viewport.paintLayer','material.fill','material.folder'].includes(s.target)||
      typeof s.bind!=='string'||!s.bind||s.bind.length>128||s.writes!==1))fail('bind');
    if(s.op==='stroke'||s.op==='drag'){
      if((s.op==='stroke'||['layer','layout','objects','keys'].includes(s.value?.kind))&&s.writes!==1)fail('writes');
      try{planUIGesture(s);}catch(error){fail(error.message);}
    }
    if(s.op==='duplicate'){
      if(s.writes!==1)fail('writes');
      try{validateDuplicate(s.value);}catch(error){fail(error.message);}
    }
    if(s.op==='set'&&!scalar(s.value))fail('value');
    if(s.op==='view'&&!camera(s.value))fail('view');
    if(s.op==='objects'){
      try{validateViewport(s.value);}catch(error){fail(error.message);}
      if(viewportReadOnly(s.value))fail('请用 assert 查询视口状态');
    }
    if(s.op==='pause'&&!bounded(s.ms,0,60000))fail('ms');
    if(s.op==='checkpoint'){
      if(typeof s.name!=='string'||!/^[\p{L}\p{N}_-]{1,64}$/u.test(s.name)||names.has(s.name))fail('检查点名称或重名');
      names.add(s.name);
    }
    if(['wait','assert'].includes(s.op)){
      if(!scalar(s.equals)&&s.equals!==null)fail('equals');
      if(typeof s.path!=='string'||!s.path||s.path.length>512||s.path.split('.').some(k=>!k||['__proto__','constructor','prototype'].includes(k)))fail('path');
    }
  }
  return script;
}
export function readPath(value,path){
  for(const key of path.split('.')){
    if(value==null||!Object.hasOwn(value,key))return undefined;
    value=value[key];
  }
  return value;
}
export function delay(ms,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    function stop(){clearTimeout(timer);reject(signal.reason);}
    signal.addEventListener('abort',stop,{once:true});
  });
}
export async function until(read,signal){
  for(;;){
    signal.throwIfAborted();
    const value=await read();
    if(value)return value;
    await delay(32,signal);
  }
}
// Switching workspaces rebuilds the editors and can drain queued 4K draws
// before the browser acknowledges the click. Never retry a delivered action.
export const WORKSPACE_SWITCH_MS=45000;

export async function playFlow(script,host,{signal,start=0,show,progress=()=>{}}){
  validateFlow(script);
  const trace=[],checkpoints=[],initial=host.snapshot();
  if(!start)host.resetBindings?.();
  let i=start,issued=false,observed;
  const check=()=>{
    signal.throwIfAborted();
    if(host.snapshot().project!==initial.project)throw Error('工程已切换');
  };
  try{
    for(;i<script.steps.length;i++){
      const step=host.resolve?.(script.steps[i])??script.steps[i],begin=performance.now();
      issued=false;observed=undefined;
      check();
      progress(i,step);
      const gesture=step.op==='stroke'||step.op==='drag';
      const switching=step.op==='click'&&step.target.startsWith('workspace.');
      const budget=switching?WORKSPACE_SWITCH_MS:show&&gesture?75000:15000;
      const timeout=AbortSignal.timeout(Math.round(step.timeout??(step.ms??0)+budget));
      const guard=AbortSignal.any([signal,timeout]);
      await host.idle(guard);
      check();
      const before=host.snapshot();
      const condition=()=>{
        const value=host.read(step.target,step.path);
        observed=typeof value==='object'&&value!==null?'[object]':value??(value===null?null:'[missing]');
        return value===step.equals;
      };
      const control=gesture||['click','set','reveal'].includes(step.op)?await host.locate(step,guard):null;
      const ids=step.bind&&host.layerIds();
      await show?.before(step,control,guard);
      guard.throwIfAborted();check();
      if((gesture||['click','set','view','objects','duplicate'].includes(step.op))&&host.snapshot().revision!==before.revision)
        throw Error('定位期间工程已变化，请核对后继续');
      switch(step.op){
        case 'assert':
          if(!condition())throw Error('断言不符 · '+step.path);
          if(!step.target&&step.path.startsWith('paint.'))await host.verify(step.path,step.equals,guard);
          break;
        case 'wait':await until(condition,guard);break;
        case 'pause':await delay(step.ms,guard);break;
        case 'checkpoint':{
          const point={name:step.name,step:i+1,...host.snapshot()};
          await host.checkpoint(point,guard);checkpoints.push(point);break;
        }
        case 'reveal':break;
        default:
          await host.perform(step,control,guard,()=>{issued=true;},show);
          await host.idle(guard);
          if(step.writes===1)await until(()=>host.snapshot().revision>before.revision,guard);
          if(step.writes!==undefined&&host.snapshot().revision!==before.revision+step.writes)
            throw Error('工程修订增量不符');
          if(step.bind)host.bind(step.bind,ids);
      }
      check();guard.throwIfAborted();
      trace.push({step:i+1,op:step.op,target:step.target,revision:host.snapshot().revision,ms:Math.round(performance.now()-begin)});
      await show?.after(step,signal);
    }
    return {passed:true,initial,final:host.snapshot(),checkpoints,trace};
  }catch(error){
    // Never retry a command whose delivery or write status is uncertain.
    return {passed:false,initial,final:host.snapshot(),checkpoints,trace,step:i+1,
      failed:script.steps[i],observed,error:error.message,canResume:!issued&&!signal.aborted};
  }
}
