import {createDesktopLayoutSync,validDesktopLayoutReply} from './uv-selection-geometry.mjs';

const endpoint='/api/desktop-layout';
const serialize=layout=>layout===null?null:JSON.stringify(layout);
const checked=result=>{
  if(!validDesktopLayoutReply(result))throw Error('无法读取本机布局修订');
  return result;
};

export function createDesktopWorkspace(initial,request,initialFailure=null){
  const sync=createDesktopLayoutSync(initial?.revision??null,serialize(initial?.layout??null));
  let task=null,failure=initialFailure,conflict=false,report=()=>{};
  function notify(){report(failure?.message||'',conflict);}
  async function drain(){
    for(let next; (next=sync.edit({operation:'next'}));){
      const {revision}=checked(await request({method:'POST',headers:{'Content-Type':'application/json'},...next}));
      sync.edit({operation:'confirm',revision});
    }
    return true;
  }
  function start(action){
    failure=null;conflict=false;
    task=Promise.resolve().then(action).catch(error=>{
      failure=error;
      conflict=error.status===409;
      return false;
    }).finally(()=>{
      task=null;
      notify();
      if(!task&&!failure&&sync.pending())start(drain);
    });
    notify();
    return task;
  }
  return {
    initial:initial?.layout??null,
    save(serialized,onError){
      report=onError;
      const pending=sync.edit({operation:'save',layout:serialized});
      if(!task&&!failure&&pending)start(drain);
      else notify();
    },
    retry({replace=false}={}){
      if(task)return task;
      if(!failure)return Promise.resolve(true);
      return start(async()=>{
        const current=checked(await request());
        sync.edit({operation:'retry',revision:current.revision,layout:serialize(current.layout),replace});
        return drain();
      });
    },
    useSaved(apply){
      if(task)return task;
      if(!failure)return Promise.resolve(true);
      return start(async()=>{
        const current=checked(await request());
        if(!current.layout)throw Error('本机没有已保存的布局');
        try{apply(current.layout);}
        catch(error){error.status=409;throw error;}
        sync.edit({operation:'adopt',revision:current.revision,layout:serialize(current.layout)});
        return true;
      });
    },
    async flush(){
      while(task)await task;
      return !sync.pending()&&!failure;
    },
    get failure(){return failure;},
    get saving(){return !!task;}
  };
}

export async function connectDesktopWorkspace(window){
  if(!window.arachneDesktop&&!window.webkit?.messageHandlers?.arachne)return null;
  async function request(options){
    let response;
    try{response=await fetch(endpoint,{...options,signal:AbortSignal.timeout(3000)});}
    catch{throw Error('无法连接本机服务。重试时会先核对已保存的布局。');}
    const result=await response.json();
    if(!response.ok)throw Object.assign(Error(result.error||'无法保存本机布局'),{status:response.status});
    return result;
  }
  try{return createDesktopWorkspace(checked(await request()),request);}
  catch(error){return createDesktopWorkspace(null,request,error);}
}
