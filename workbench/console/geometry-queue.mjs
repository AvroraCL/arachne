import {createPreviewQueueState} from './project-transaction.mjs';

const cancelled=()=>Object.assign(Error('任务已取消'),{cancelled:true,status:409});

// A cancelled preview stops waiting for the shared surface build. Other
// consumers (the live viewport or another project) can still use its result.
export function waitForGeometry(promise,signal){
  if(!signal)return promise;
  if(signal.aborted)return Promise.reject(cancelled());
  return new Promise((resolve,reject)=>{
    const abort=()=>{cleanup();reject(cancelled());};
    const cleanup=()=>signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(value=>{cleanup();resolve(value);},error=>{cleanup();reject(error);});
  });
}

export function createGeometryQueue(){
  const state=createPreviewQueueState(Infinity),tasks=new Map();
  let closed=false;

  function detach(id){
    const task=tasks.get(id);
    tasks.delete(id);
    task.signal?.removeEventListener('abort',task.abort);
    return task;
  }

  async function drain(){
    for(let id=state.take();id;id=state.take()){
      const task=detach(id),generation=state.generation();
      try{
        if(task.signal?.aborted)throw cancelled();
        task.resolve(await task.run());
      }
      catch(error){task.reject(error);}
      finally{state.complete(generation,id);}
    }
  }

  return {
    submit(run,signal,{priority=0}={}){
      if(closed||signal?.aborted)return Promise.reject(cancelled());
      return new Promise((resolve,reject)=>{
        const id=state.submit(priority);
        if(!id){reject(Error('后台任务编号已用尽'));return;}
        const abort=()=>{
          if(state.remove(id,false)==='waiting')detach(id).reject(cancelled());
        };
        tasks.set(id,{run,resolve,reject,signal,abort});
        signal?.addEventListener('abort',abort,{once:true});
        void drain();
      });
    },
    close(){
      closed=true;
      for(let id=state.discardWaiting();id;id=state.discardWaiting()){
        detach(id).reject(cancelled());
      }
      state.reset();
    },
  };
}
