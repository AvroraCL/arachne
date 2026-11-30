import {createPreviewQueueState} from './project-transaction.mjs';

export const paintAbortError=()=>Object.assign(Error('实时预览已取消'),{name:'AbortError'});

// Keep promises, timers, and configuration payloads in the host. The queue
// tracks request IDs and allows a cancelled active request to drain in order.
export function createPaintLiveQueue(createWorker,{limit=4,timeout=15000}={}){
  const state=createPreviewQueueState(limit),tasks=new Map();
  let worker=null;
  function settle(task,error,value){
    clearTimeout(task.timer);
    task.signal?.removeEventListener('abort',task.abort);
    tasks.delete(task.id);
    task.config=null;
    if(error)task.reject?.(error);else task.resolve?.(value);
    task.resolve=task.reject=null;
  }
  function fail(error){
    const previous=worker;
    worker=null;
    state.reset();
    for(const task of tasks.values())settle(task,error);
    previous?.stop();
  }
  function remove(task,error,timedOut){
    switch(state.remove(task.id,timedOut)){
      case 'waiting':
        settle(task,error);
        break;
      case 'detached':
        task.signal.removeEventListener('abort',task.abort);
        task.reject(error);
        task.resolve=task.reject=null;
        break;
      case 'terminate':
        fail(error);
        break;
    }
  }
  function pump(){
    if(!state.ready())return;
    if(!worker){
      const generation=state.generation();
      try{
        const created=createWorker({
          result(id,value,error){
            if(!state.complete(generation,id))return;
            settle(tasks.get(id),error,value);
            pump();
          },
          fail(error){if(state.isCurrent(generation))fail(error);}
        });
        if(!state.isCurrent(generation)){created.stop();return;}
        worker=created;
      }catch(error){
        if(state.isCurrent(generation))fail(error);
        return;
      }
    }
    const id=state.take(),task=tasks.get(id);
    const config=task.config;
    task.config=null;
    try{worker.request(id,config);}
    catch(error){fail(error);}
  }
  return {
    submit(config,{signal}={}){
      if(signal?.aborted)return Promise.reject(paintAbortError());
      const id=state.submit();
      if(!id)return Promise.reject(Object.assign(Error('实时合成忙，请稍后重试'),{status:503}));
      const task={id,config,signal};
      const result=new Promise((resolve,reject)=>Object.assign(task,{resolve,reject}));
      task.abort=()=>remove(task,paintAbortError(),false);
      task.timer=setTimeout(()=>remove(task,Error('实时合成超时'),true),timeout);
      signal?.addEventListener('abort',task.abort,{once:true});
      tasks.set(id,task);
      pump();
      return result;
    },
    stop(error=paintAbortError()){fail(error);},
    get pending(){return state.pending();}
  };
}
