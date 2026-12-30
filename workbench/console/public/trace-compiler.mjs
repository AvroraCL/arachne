// In Three r180 compileAsync polls the Set returned by this.compile(). Its
// timer can outlive WebGLRenderer.dispose(), when currentProgram no longer
// exists. Retain just the live sets for this tracer, never patch the shared
// renderer. Clearing a set both ends polling and settles the Three promise.
export function traceCompiler(renderer,target){
  const pending=new Set(),queue=new Map();
  let disposed=false,error=null;
  const cancel=()=>{
    for(const set of pending)set.clear();
    pending.clear();
    queue.clear();
  };
  renderer.domElement.addEventListener('webglcontextlost',cancel);

  async function compile(mesh){
    let materials;
    const owner=Object.create(renderer);
    owner.compile=(...args)=>{
      materials=renderer.compile(...args);
      pending.add(materials);
      return materials;
    };
    try{
      // The path shader writes linear data to an offscreen target. Compiling
      // it against the canvas also builds an unused display-space variant.
      const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
      let task;
      try{
        renderer.setRenderTarget(target());
        task=owner.compileAsync(mesh);
      }finally{renderer.setRenderTarget(previous,face,level);}
      await task;
    }
    catch(reason){if(!disposed)error=reason;}
    finally{pending.delete(materials);}
  }

  // World, texture layout and transparency can all change in a single
  // synchronous setScene. Compile the final shader instead of each variant.
  function schedule(mesh){
    if(disposed)return Promise.resolve();
    const key=mesh.material;
    if(queue.has(key))return queue.get(key);
    const task=Promise.resolve().then(()=>{
      if(queue.get(key)!==task)return;
      queue.delete(key);
      return compile(mesh);
    });
    queue.set(key,task);
    return task;
  }
  return {
    schedule,
    check(){if(error)throw error;},
    dispose(){
      disposed=true;
      renderer.domElement.removeEventListener('webglcontextlost',cancel);
      cancel();
    }
  };
}
