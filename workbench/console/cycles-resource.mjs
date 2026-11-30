import {createSerialWorkerQueue} from './geometry-queue.mjs';

const cancelled=()=>Object.assign(Error('渲染任务已取消'),{name:'AbortError',cancelled:true,status:409});

// Blender and 4K compositors share the Mac's unified memory. Formal jobs
// take the next slot ahead of queued previews; cancelling a wait frees it.
export function createCyclesResource(){
  const queue=createSerialWorkerQueue(cancelled,{defer:true});
  return {run:(kind,action,{signal,onQueued}={})=>
    queue.submit(action,signal,{priority:kind==='production'?1:0,onQueued})};
}

export const cyclesResource=createCyclesResource();
