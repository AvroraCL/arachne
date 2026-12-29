// Search only on command. A worker owns the temporary acceleration tree.
// Cache only direction IDs and scales for stepping through unchanged results.
export function createStitchSearch(signal){
  const results=new WeakMap();
  let active;
  function cancel(){
    active?.end();
  }
  signal.addEventListener('abort',cancel,{once:true});
  function find(mesh,size,keepPaint,independent=[],owners){
    const pins=mesh.pins,cached=results.get(mesh),key=JSON.stringify([size,keepPaint,independent,owners&&[...owners]]);
    if(cached&&cached.pins===pins&&key===cached.key)return Promise.resolve(cached.result);
    cancel();
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./uv-stitch-worker.mjs',import.meta.url),{type:'module'});
      const end=(result,error)=>{
        if(active?.end!==end)return;
        worker.terminate();active=null;
        if(error)reject(error);
        else{
          if(result)results.set(mesh,{key,pins,result});
          resolve(result);
        }
      };
      active={end};
      worker.onmessage=({data})=>end(data,data.error?Error(data.error):null);
      worker.onerror=e=>end(null,Error(e.message||'无法加载 UV 缝合检查'));
      try{worker.postMessage({layout:mesh.layout,pins,size,keepPaint,independent,owners});}
      catch(error){end(null,error);}
    });
  }
  return {cancel,find};
}
