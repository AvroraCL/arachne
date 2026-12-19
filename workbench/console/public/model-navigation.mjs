import * as THREE from 'three';

// One background queue per viewport. Share existing GPU vertex buffers, own
// only alternate indices. Selection, editing and capture run outside draw().
export function createNavigation(request){
  const entries=new Map(),jobs=[];
  let worker,busy,shutdown,settle,active=false;
  const current=e=>e.position===e.g.attributes.position&&e.version===e.position.version&&
    e.index===e.g.index&&e.revision===e.index.version;
  function forget(e){
    entries.delete(e.g);
    e.g.removeEventListener('dispose',e.dispose);
    for(const proxy of [e.surface,e.lines])if(proxy){
      for(const key of Object.keys(proxy.attributes))proxy.deleteAttribute(key);
      proxy.dispose();
    }
  }
  function proxy(g,index,lines){
    const m=new THREE.BufferGeometry();
    for(const [name,a] of Object.entries(g.attributes))if(!lines||name==='position')m.setAttribute(name,a);
    m.setIndex(new THREE.BufferAttribute(index,1));
    if(!lines&&g.groups.length)m.addGroup(0,index.length,g.groups[0].materialIndex);
    m.boundingSphere=g.boundingSphere;m.boundingBox=g.boundingBox;
    return m;
  }
  function finish({triangles,edges}){
    const e=busy;busy=null;
    if(triangles&&entries.get(e.g)===e&&current(e)){
      e.surface=proxy(e.g,triangles,false);
      if(edges)e.lines=proxy(e.g,edges,true);
      if(active)request();
    }
    pump();
  }
  function pump(){
    if(busy)return;
    clearTimeout(shutdown);
    while(jobs.length){
      const e=jobs.shift();
      if(entries.get(e.g)!==e||!current(e))continue;
      busy=e;
      try{
        if(!worker){
          worker=new Worker(new URL('./model-navigation-worker.mjs',import.meta.url),{type:'module'});
          worker.onmessage=event=>finish(event.data);
          worker.onerror=()=>{worker.terminate();worker=null;finish({});};
        }
        const positions=e.position.array.slice(),index=e.index.array.slice();
        worker.postMessage({positions,index,wire:e.wire},[positions.buffer,index.buffer]);
        return;
      }catch{busy=null;}
    }
    shutdown=setTimeout(()=>{worker?.terminate();worker=null;},800);
  }
  function entry(m){
    const g=m.geometry,p=g.attributes.position,i=g.index;
    if(!i||i.count<300000||!p||p.itemSize!==3||p.isInterleavedBufferAttribute||
       !(p.array instanceof Float32Array)||i.isInterleavedBufferAttribute||g.groups.length>1||
       g.groups.some(a=>a.start||a.count<i.count)||g.drawRange.start||g.drawRange.count<i.count||
       g.morphAttributes.position||m.isSkinnedMesh||m.userData.original?.isSkinnedMesh)return;
    let e=entries.get(g);
    if(e&&!current(e)){forget(e);e=null;}
    if(!e){
      e={g,position:p,index:i,version:p.version,revision:i.version,wire:!!m.userData.meshPaintPreview};
      e.dispose=()=>forget(e);
      g.addEventListener('dispose',e.dispose);
      entries.set(g,e);jobs.push(e);pump();
    }
    return e;
  }
  function draw(root,render){
    if(!active||!root)return render();
    const restore=[];
    try{
      root.traverseVisible(m=>{
        if(!m.isMesh)return;
        const e=entry(m);
        if(!e?.surface)return;
        restore.push([m,m.geometry]);m.geometry=e.surface;
        if(e.lines)for(const line of m.children)if(line.isLineSegments&&line.userData.copyWire){
          restore.push([line,line.geometry]);line.geometry=e.lines;
        }
      });
      return render();
    }finally{for(const [m,g] of restore)m.geometry=g;}
  }
  return {draw,start(){clearTimeout(settle);active=true;},
    end(){clearTimeout(settle);settle=setTimeout(()=>{active=false;request();},100);},
    dispose(){
      clearTimeout(settle);clearTimeout(shutdown);active=false;
      worker?.terminate();worker=null;busy=null;jobs.length=0;
      for(const e of entries.values())forget(e);
    }};
}
