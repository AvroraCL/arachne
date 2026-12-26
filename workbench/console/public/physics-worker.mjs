// Worker owns the solver and the normalized triangle snapshot for one session.
export function solve(api,{kind,n,frames,fps,seed,gravity,wind},height){
  const p=api.bake(kind,n,frames,fps,seed,gravity,wind,height);
  if(!p)throw Error('模拟参数超出范围');
  return new Float32Array(api.memory.buffer,p,n*n*3*frames).slice();
}
export function collider(api,data){
  const p=api.triangles(data.length);
  if(!p)throw Error('请将可见网格控制在 1 至 100 万个三角面');
  new Float32Array(api.memory.buffer,p,data.length).set(data);
}
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  let api;
  self.onmessage=async({data:{settings,height,mesh}})=>{
    try{
      if(!api){
        const file=await fetch('/physics.wasm');
        if(!file.ok)throw Error('无法加载物理插件');
        api=(await WebAssembly.instantiate(await file.arrayBuffer())).instance.exports;
      }
      if(mesh)collider(api,mesh);
      const points=solve(api,settings,height);
      self.postMessage({points},[points.buffer]);
    }catch(e){self.postMessage({error:e.message});}
  };
}
