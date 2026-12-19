import * as THREE from 'three';
import {viewportLod,viewportEdges} from './uv-selection-geometry.mjs';

// One background queue per viewport. Share existing GPU vertex buffers, own
// only alternate indices. Selection, editing and capture run outside draw().
export function createNavigation(request){
  const entries=new Map(),jobs=[];
  let adjusting=null,restoreTimer;
  let worker,busy,shutdown,settle,active=false;
  const current=e=>e.position===e.g.attributes.position&&e.version===e.position.version&&
    e.index===e.g.index&&e.revision===e.index.version;
  function forget(e){
    entries.delete(e.g);
    if(adjusting?.some(m=>m.geometry===e.g))stopAdjusting();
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
  function install(e,triangles,edges){
    if(!triangles||entries.get(e.g)!==e||!current(e))return;
    e.surface=proxy(e.g,triangles,false);
    if(edges)e.lines=proxy(e.g,edges,true);
  }
  function finish({triangles,edges}){
    const e=busy;busy=null;
    if(!e)return;
    install(e,triangles,edges);
    if(e.surface&&(active||adjusting))request();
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
        worker.postMessage({positions,index,wire:e.wire,copies:e.copies},[positions.buffer,index.buffer]);
        return;
      }catch{busy=null;}
    }
    shutdown=setTimeout(()=>{worker?.terminate();worker=null;},800);
  }
  function entry(m,preview=false){
    const g=m.geometry,p=g.attributes.position,i=g.index;
    if(!i||i.count<300000||!p||p.itemSize!==3||p.isInterleavedBufferAttribute||
       !(p.array instanceof Float32Array)||i.isInterleavedBufferAttribute||g.groups.length>1||
       g.groups.some(a=>a.start||a.count<i.count)||g.drawRange.start||g.drawRange.count<i.count||
       g.morphAttributes.position||m.isSkinnedMesh||m.userData.original?.isSkinnedMesh)return;
    let e=entries.get(g);
    if(e&&!current(e)){forget(e);e=null;}
    if(!e){
      const batch=m.children.find(c=>c.isMesh&&c.geometry===g&&c.userData.meshPaintPreview);
      const copies=batch?1+(batch.isInstancedMesh?batch.count:1):1;
      e={g,copies,position:p,index:i,version:p.version,revision:i.version,wire:!!m.userData.meshPaintPreview};
      e.dispose=()=>forget(e);
      g.addEventListener('dispose',e.dispose);
      entries.set(g,e);
      // A modifier already has its full indices in the foreground WASM
      // workspace for wire extraction. Reuse that allocation once, before
      // the first slider input. Larger jobs stay off the UI thread.
      if(preview&&e.wire&&i.count<=3000000){
        try{
          const bounds=new Float32Array(6).fill(NaN);
          const faces=viewportLod(p.array,i.array,bounds,e.copies);
          if(faces){
            if(bounds.every(Number.isFinite)){
              // A conservative sphere from the original points, never the
              // decimated surface. The copies share the same local space.
              const box=new THREE.Box3(new THREE.Vector3().fromArray(bounds),new THREE.Vector3().fromArray(bounds,3));
              g.boundingBox??=box;
              g.boundingSphere??=box.getBoundingSphere(new THREE.Sphere());
            }
            install(e,faces,viewportEdges(faces,p.count));
          }
        }catch{
          // A failed optional proxy must not abort the full preview.
          forget(e);return;
        }
      }else{jobs.push(e);pump();}
    }
    return e;
  }
  function stopAdjusting(){
    clearTimeout(restoreTimer);adjusting=null;
  }
  function prepare(ghosts){
    // Mirror and array share one geometry across every copy. Track only
    // their preview nodes, never simplify unrelated objects on slider input.
    const candidates=[];
    for(const ghost of ghosts){
      if(!ghost.userData.meshPaintPreview)continue;
      const e=entry(ghost,true);
      if(!e)continue;
      candidates.push(ghost);
      for(const copy of ghost.children)if(copy.isMesh&&copy.geometry===ghost.geometry){
        candidates.push(copy);
        if(e.g.boundingSphere)for(const wire of copy.children){
          if(wire.isLineSegments&&wire.userData.copyWire&&wire.geometry.attributes.position===e.position)
            wire.geometry.boundingSphere??=e.g.boundingSphere;
        }
      }
    }
    if(!candidates.length)return;
    return {
      touch(){
        stopAdjusting();adjusting=candidates;
        restoreTimer=setTimeout(()=>{adjusting=null;request();},100);
      },
      release(){if(adjusting===candidates)stopAdjusting();}
    };
  }
  function draw(root,render){
    if(!(active||adjusting)||!root)return render();
    const restore=[];
    try{
      const swap=m=>{
        if(!m.isMesh)return;
        const e=entry(m);
        if(!e?.surface)return;
        // THREE computes the source sphere lazily on the first full draw.
        // Reuse that conservative bound even when we prepared indices earlier.
        if(!e.surface.boundingSphere&&e.g.boundingSphere){
          e.surface.boundingSphere=e.g.boundingSphere;
          if(e.lines)e.lines.boundingSphere=e.g.boundingSphere;
        }
        restore.push([m,m.geometry]);m.geometry=e.surface;
        if(e.lines)for(const line of m.children)if(line.isLineSegments&&line.userData.copyWire){
          restore.push([line,line.geometry]);line.geometry=e.lines;
        }
      };
      if(active)root.traverseVisible(swap);
      else adjusting.forEach(swap);
      return render();
    }finally{for(const [m,g] of restore)m.geometry=g;}
  }
  return {draw,prepare,interacting:()=>active||!!adjusting,start(){clearTimeout(settle);active=true;},
    end(){clearTimeout(settle);settle=setTimeout(()=>{active=false;request();},100);},
    dispose(){
      stopAdjusting();clearTimeout(settle);clearTimeout(shutdown);active=false;
      worker?.terminate();worker=null;busy=null;jobs.length=0;
      for(const e of entries.values())forget(e);
    }};
}
