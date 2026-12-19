import {Mesh,Ray,Matrix4} from 'three';
import {MeshBVH,acceleratedRaycast,CENTER} from 'three-mesh-bvh';

const cache=new WeakMap(),ray=new Ray(),inverse=new Matrix4();
const version=a=>a.data?.version??a.version;

// Local to the modeling clones. The indirect tree preserves GLB triangle
// order, and snap filters still receive back hits behind hidden faces.
export function modelRaycast(caster,hits){
  const g=this.geometry,i=g.index,p=g.attributes.position;
  if(!i||i.count<30000||!p||g.groups.length||g.drawRange.start||g.drawRange.count<i.count||
     g.morphAttributes.position||p.isInterleavedBufferAttribute||p.normalized||this.isSkinnedMesh||
     this.isInstancedMesh||this.userData.original?.isSkinnedMesh)
    return Mesh.prototype.raycast.call(this,caster,hits);
  let e=cache.get(g);
  if(!e||e.i!==i||e.iv!==version(i)||e.p!==p){
    if(!g.boundingBox)g.computeBoundingBox();
    if(!ray.copy(caster.ray).applyMatrix4(inverse.copy(this.matrixWorld).invert()).intersectsBox(g.boundingBox))return;
    e={i,iv:version(i),p,pv:version(p),tree:new MeshBVH(g,{indirect:true,strategy:CENTER,setBoundingBox:false})};
    cache.set(g,e);
  }else if(e.pv!==version(p)){
    e.tree.refit();e.pv=version(p);
  }
  const previous=g.boundsTree;
  g.boundsTree=e.tree;
  try{return acceleratedRaycast.call(this,caster,hits);}
  finally{if(previous===undefined)delete g.boundsTree;else g.boundsTree=previous;}
}
