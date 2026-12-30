import {InstancedMesh,Frustum,Matrix4} from 'three';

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
  for(const [geometry,members] of shared)if(members.length>1)groups.push({geometry,members,pool:[]});
  if(!groups.length)return;
  function visible(mesh){
    for(let o=mesh;o;o=o.parent){
      if(!o.visible)return false;
      if(o===root)return true;
    }
    return false;
  }
  const frustum=new Frustum(),clip=new Matrix4();
  function draw(scene,render,camera){
    let prepared=false;
    const hidden=[],added=[],rejected=[];
    try{
      for(const g of groups){
        const {members,geometry}=g;
        const buckets=new Map();
        for(const m of members){
          const mat=m.material;
          if(m.geometry!==geometry||m.children.length||!visible(m)||!mat?.isMeshStandardMaterial||
            mat.transparent||mat.transmission||mat.wireframe||!mat.visible)continue;
          const key=[mat.id,m.layers.mask,m.renderOrder,+m.castShadow,+m.receiveShadow].join('/');
          if(!buckets.has(key))buckets.set(key,[]);
          buckets.get(key).push(m);
        }
        let used=0;
        for(const cohort of buckets.values()){
          if(cohort.length<2)continue;
          const start=hidden.length;
          const cull=cohort.length>=32&&camera&&!camera.isArrayCamera&&!cohort[0].castShadow;
          if(cull&&!prepared){
            camera.updateWorldMatrix(true,false);
            clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
            frustum.setFromProjectionMatrix(clip,camera.coordinateSystem,camera.reversedDepth);
            prepared=true;
          }
          // Reject individual instances before upload. Keep off-camera shadow
          // casters, explicitly unculled leaves and displaced surfaces.
          for(const m of cohort){
            m.updateWorldMatrix(true,false);
            if(!supported(m.matrixWorld))continue;
            if(cull&&m.frustumCulled&&!m.material.displacementMap&&!frustum.intersectsObject(m)){
              rejected.push(m);
            }else hidden.push(m);
          }
          const count=hidden.length-start;
          if(count<2){hidden.length=start;continue;}
          const first=hidden[start];
          let batch=g.pool[used];
          if(!batch||batch.instanceMatrix.count<count||batch.instanceMatrix.count>count*4){
            batch?.dispose();
            batch=g.pool[used]=new InstancedMesh(geometry,first.material,count);
          }
          used++;
          const attr=batch.instanceMatrix;
          let lo=count,hi=-1;
          for(let i=0;i<count;i++){
            const matrix=hidden[start+i].matrixWorld;
            for(let j=0;j<16;j++)if(attr.array[16*i+j]!==Math.fround(matrix.elements[j])){
              batch.setMatrixAt(i,matrix);
              lo=Math.min(lo,i);hi=i;
              break;
            }
          }
          if(hi>=0){
            // Include unconsumed updates from a skipped draw.
            for(const range of attr.updateRanges){
              lo=Math.min(lo,range.start/16);hi=Math.max(hi,(range.start+range.count)/16-1);
            }
            attr.clearUpdateRanges();
            attr.addUpdateRange(lo*16,(hi-lo+1)*16);
            attr.needsUpdate=true;
          }
          batch.count=count;batch.material=first.material;
          batch.castShadow=first.castShadow;batch.receiveShadow=first.receiveShadow;
          batch.layers.mask=first.layers.mask;batch.renderOrder=first.renderOrder;
          batch.frustumCulled=false;
          scene.add(batch);added.push(batch);
        }
        while(g.pool.length>used)g.pool.pop().dispose();
      }
      for(const m of rejected)m.visible=false;
      for(const m of hidden)m.visible=false;
      return render();
    }finally{
      for(const m of rejected)m.visible=true;
      for(const m of hidden)m.visible=true;
      for(const b of added)b.removeFromParent();
    }
  }
  return {draw,dispose(){for(const g of groups)for(const b of g.pool)b.dispose();}};
}
