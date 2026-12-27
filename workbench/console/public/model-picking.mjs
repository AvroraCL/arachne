import {Mesh,Ray,Matrix4} from 'three';
import {MeshBVH,acceleratedRaycast,CENTER} from 'three-mesh-bvh';

const cache=new WeakMap(),ray=new Ray(),inverse=new Matrix4();
const version=a=>a.data?.version??a.version;

// Serialize builds so an assembly never clones every mesh at once. Until
// the tree is ready use Three's exact picker, including after a worker error.
let queue=Promise.resolve();
function build(g,e){
  return new Promise(resolve=>{
    if(cache.get(g)!==e||e.pv!==version(e.p)||e.iv!==version(e.i))return resolve();
    let worker,timer;
    const finish=()=>{
      clearTimeout(timer);worker?.terminate();resolve();
    };
    try{
      worker=new Worker(new URL('./model-picking-worker.mjs',import.meta.url),{type:'module'});
      worker.onerror=worker.onmessageerror=finish;
      worker.onmessage=({data})=>{
        try{
          if(data&&cache.get(g)===e&&g.attributes.position===e.p&&g.index===e.i&&
             e.pv===version(e.p)&&e.iv===version(e.i))
            e.tree=MeshBVH.deserialize(data,g,{setIndex:false});
        }finally{finish();}
      };
      timer=setTimeout(finish,30000);
      const p=e.p.array.slice(),i=e.i.array.slice();
      worker.postMessage({p,i},[p.buffer,i.buffer]);
    }catch{finish();}
  });
}

export function pickingReady(g){
  const entry=cache.get(g);
  return entry?.ready?.then(()=>!!entry.tree);
}

// Shared indirect index for ray picking and viewport brush rectangles. An
// unsupported mesh or pending build returns undefined for an exact fallback.
export function pickingTree(mesh,accept){
  const g=mesh.geometry,i=g.index,p=g.attributes.position;
  if(!i||i.count<30000||!p||g.groups.length||g.drawRange.start||g.drawRange.count<i.count||
     g.morphAttributes.position||p.isInterleavedBufferAttribute||p.normalized||mesh.isSkinnedMesh||
     mesh.isInstancedMesh||mesh.userData.original?.isSkinnedMesh||p.itemSize!==3)return;
  let e=cache.get(g);
  if(!e||e.i!==i||e.iv!==version(i)||e.p!==p||(!e.tree&&e.pv!==version(p))){
    if(accept&&!accept(g))return null;
    e={i,iv:version(i),p,pv:version(p)};
    cache.set(g,e);
    if(typeof Worker==='function')e.ready=queue=queue.then(()=>build(g,e));
    else e.tree=new MeshBVH(g,{indirect:true,strategy:CENTER,setBoundingBox:false});
  }else if(e.pv!==version(p)){
    e.tree.refit();e.pv=version(p);
  }
  return e.tree;
}

// Local to the modeling clones. Snap filters still receive back hits
// behind hidden faces. A rejected bounds test returns null (definite miss).
export function modelRaycast(caster,hits){
  const g=this.geometry;
  const tree=pickingTree(this,geometry=>{
    if(!geometry.boundingBox)geometry.computeBoundingBox();
    return ray.copy(caster.ray).applyMatrix4(inverse.copy(this.matrixWorld).invert()).intersectsBox(geometry.boundingBox);
  });
  if(tree===null)return;
  if(!tree)return Mesh.prototype.raycast.call(this,caster,hits);
  const previous=g.boundsTree;
  g.boundsTree=tree;
  try{return acceleratedRaycast.call(this,caster,hits);}
  finally{if(previous===undefined)delete g.boundsTree;else g.boundsTree=previous;}
}
