import {BufferAttribute,BufferGeometry} from '/vendor/three/build/three.module.js';
import {MeshBVH,CENTER} from '/vendor/three-mesh-bvh/build/index.module.js?worker';

self.onmessage=({data:{p,i}})=>{
  try{
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new BufferAttribute(p,3));
    geometry.setIndex(new BufferAttribute(i,1));
    const tree=new MeshBVH(geometry,{indirect:true,strategy:CENTER,setBoundingBox:false});
    const {roots,indirectBuffer}=MeshBVH.serialize(tree,{cloneBuffers:false});
    self.postMessage({roots,indirectBuffer},[...roots,indirectBuffer.buffer]);
  }catch{self.postMessage(null);}
};
