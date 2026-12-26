// An animated surface is a scene sibling. Keep it out of model editing,
// collision snapshots, GLB saves and material picking.
const surfaces=new WeakMap();
export const simulatedSurface=root=>surfaces.get(root);

export function simulationPlayer(host,request){
  let entry;
  function clear(){
    if(!entry)return;
    entry.controller.abort();
    surfaces.delete(entry.root);
    entry.playback?.dispose();
    entry=null;
    delete host.dataset.simulation;
  }
  function prepare(root,scene,settings,visible){
    if(!settings){clear();return;}
    if(entry?.root===root&&entry.settings===settings)return entry.ready;
    clear();
    const current={root,settings,controller:new AbortController(),seconds:0};
    entry=current;
    host.dataset.simulation='loading';
    window.addEventListener('arachne-extensions',()=>{
      const seconds=current.seconds;
      clear();
      prepare(root,scene,settings,visible);
      setTime(seconds);
      request();
    },{once:true,signal:current.controller.signal});
    current.ready=(async()=>{
      const {activeExtension}=await import('./extension-center.mjs');
      if(!activeExtension('physics'))throw Error('请启用物理模拟插件后再导出动画');
      const {bakePlayback}=await import('./physics-lab.mjs');
      current.controller.signal.throwIfAborted();
      const result=await bakePlayback({root,visible},settings,current.controller.signal);
      if(entry!==current){result.dispose();throw Error("模拟已取消");}
      current.playback=result;
      scene.add(result.mesh);
      surfaces.set(root,result.mesh);
      setTime(current.seconds);
      host.dataset.simulation='ready';
      request();
    })();
    // A disabled optional plugin must not prevent editing the rest of the scene.
    // Export awaits the original promise and reports the failure to the user.
    current.ready.catch(()=>{if(entry===current)host.dataset.simulation='error';});
    return current.ready;
  }
  function setTime(seconds){
    if(!entry)return;
    entry.seconds=seconds;
    entry.playback?.seek(seconds);
  }
  return {prepare,setTime,clear};
}
