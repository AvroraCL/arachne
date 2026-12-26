import {InstancedMesh} from 'three';

// InstancedMesh normal transforms require orthogonal axes. Fall back to
// individual draws for shear, reflections and singular transforms.
function supported(matrix){
  if(!(matrix.determinant()>0))return false;
  const v=matrix.elements;
  const dot=(a,b)=>v[a]*v[b]+v[a+1]*v[b+1]+v[a+2]*v[b+2];
  for(const [a,b] of [[0,4],[4,8],[0,8]])
    if(dot(a,b)**2>1e-12*dot(a,a)*dot(b,b))return false;
  return true;
}

// Keep the real objects available for picking, ray tracing and undo. Only
// replace identical opaque leaves during a synchronous raster draw.
export function instanceBatches(root){
  const shared=new Map(),groups=[];
  root?.traverse(mesh=>{
    if(!mesh.isMesh||mesh.isSkinnedMesh||mesh.isInstancedMesh||mesh.morphTargetInfluences)return;
    const key=mesh.geometry;
    if(!shared.has(key))shared.set(key,[]);
    shared.get(key).push(mesh);
  });
  for(const [geometry,members] of shared)if(members.length>1)groups.push({geometry,members});
  if(!groups.length)return;
  function visible(mesh){
    for(let o=mesh;o;o=o.parent){
      if(!o.visible)return false;
      if(o===root)return true;
    }
    return false;
  }
  function draw(scene,render){
    const hidden=[],added=[];
    try{
      for(const g of groups){
        const {members,geometry}=g;
        const first=members.find(m=>m.geometry===geometry&&!m.children.length&&visible(m));
        const mat=first?.material;
        if(!mat?.isMeshStandardMaterial||mat.transparent||mat.transmission||mat.wireframe||!mat.visible)continue;
        const batch=g.batch??=new InstancedMesh(geometry,mat,members.length);
        let count=0;
        for(const m of members){
          if(m.geometry!==geometry||m.material!==mat||m.children.length||!visible(m)||
            m.layers.mask!==first.layers.mask||m.renderOrder!==first.renderOrder||
            m.castShadow!==first.castShadow||m.receiveShadow!==first.receiveShadow)continue;
          m.updateWorldMatrix(true,false);
          if(!supported(m.matrixWorld))continue;
          batch.setMatrixAt(count++,m.matrixWorld);
          hidden.push(m);
        }
        if(count<2){hidden.length-=count;continue;}
        batch.count=count;batch.material=mat;
        batch.castShadow=first.castShadow;batch.receiveShadow=first.receiveShadow;
        batch.layers.mask=first.layers.mask;batch.renderOrder=first.renderOrder;
        batch.frustumCulled=false;batch.instanceMatrix.needsUpdate=true;
        scene.add(batch);added.push(batch);
      }
      for(const m of hidden)m.visible=false;
      return render();
    }finally{
      for(const m of hidden)m.visible=true;
      for(const b of added)b.removeFromParent();
    }
  }
  return {draw,dispose(){for(const g of groups)g.batch?.dispose();}};
}
