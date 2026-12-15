// This adapter is serialized with the entry module. It never runs on Node.
// The page validates every reply, even if a plugin bypasses this convenience API.
function boot(run){
  const pending=new Map();
  let sequence=0,started=false;
  self.onmessage=async({data})=>{
    if(data.type==='tile'){
      const task=pending.get(data.id);
      if(!task)return;
      pending.delete(data.id);
      if(data.error)task.reject(Error(data.error));else task.resolve(data.blob);
      return;
    }
    if(started||data.type!=='start')return;
    started=true;
    const png=(number,channel='color')=>new Promise((resolve,reject)=>{
      const id=++sequence;
      pending.set(id,{resolve,reject});
      self.postMessage({type:'png',id,number,channel});
    });
    try{
      const api={...data.context};
      if(api.point==='texture.export')api.png=png;
      const result=await run(Object.freeze(api));
      self.postMessage({type:'done',result});
    }catch(e){self.postMessage({type:'failure',error:String(e.message??e)});}
  };
}

export const workerSource=source=>source+'\n;('+boot.toString()+')(run);\n';
