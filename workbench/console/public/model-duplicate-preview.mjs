import * as THREE from 'three';

// A moveable preview without mutating the source, material maps or undo stack.
// Reuse object geometry. A face copy needs a private index for its triangles.
export function duplicatePreview(context,meshes,ownerOf,operation,decorations){
  if(operation.type==='extrudeEdges')return edgePreview(context,meshes,ownerOf,operation);
  const group=new THREE.Group(),owned=[];
  const ids=new Set(operation.nodes??[operation.node]);
  group.matrixAutoUpdate=false;
  let highlighted;
  for(const mesh of meshes){
    const id=ownerOf(mesh)?.userData.modelingId;
    if(!ids.has(id))continue;
    let geometry=mesh.geometry;
    if(operation.parts){
      const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
      const part=operation.parts.find(p=>p.primitive===primitive);
      if(!part)continue;
      const indices=[];
      for(const tri of part.selected)for(let k=tri*3;k<tri*3+3;k++)indices.push(geometry.index?geometry.index.getX(k):k);
      geometry=geometry.clone();owned.push(geometry);
      geometry.clearGroups();geometry.setIndex(indices);geometry.setDrawRange(0,indices.length);
      highlighted??=new THREE.MeshBasicMaterial({color:0xffac53,transparent:true,opacity:.78,depthWrite:false,
        side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-1});
    }
    const copy=new THREE.Mesh(geometry,highlighted??mesh.material);
    copy.matrix.copy(mesh.matrixWorld);copy.matrixAutoUpdate=false;
    copy.layers.mask=mesh.layers.mask;copy.castShadow=mesh.castShadow;copy.receiveShadow=mesh.receiveShadow;
    group.add(copy);
  }
  if(!group.children.length)throw Error('请先选择网格或面');
  context.scene.add(group);
  if(!highlighted)context.setObjectOutline?.([group],decorations,group);
  return {
    update(delta){
      group.matrix.copy(delta);group.matrixWorldNeedsUpdate=true;
      group.updateMatrixWorld(true);
    },
    dispose(){
      group.removeFromParent();highlighted?.dispose();
      for(const geo of owned)geo.dispose();
    }
  };
}

// Only preview the selected strip. All points use world coordinates so the
// same translation gesture works with rotated parents and nonuniform scale.
function edgePreview(context,meshes,ownerOf,{node,parts}){
  const sources=new Map();
  for(const mesh of meshes)if(ownerOf(mesh)?.userData.modelingId===node)
    sources.set(Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]),mesh);
  const count=parts.reduce((n,p)=>n+p.selected.length,0);
  const pos=new THREE.BufferAttribute(new Float32Array(count*6),3);
  const point=new THREE.Vector3(),indices=[],outline=[];
  let i=0,mask=0;
  for(const {primitive,selected} of parts){
    const mesh=sources.get(primitive);
    if(!mesh)throw Error('请重新选择开放边');
    mask|=mesh.layers.mask;
    for(const row of selected){
      point.fromBufferAttribute(mesh.geometry.attributes.position,row).applyMatrix4(mesh.matrixWorld);
      pos.setXYZ(i,point.x,point.y,point.z);
      if(i%4===2){
        indices.push(i-2,i,i+1,i-2,i+1,i-1);
        outline.push(i-2,i-1,i-1,i+1,i+1,i);
      }
      i+=2;
    }
  }
  const group=new THREE.Group(),delta=new THREE.Vector3();
  const geometry=index=>new THREE.BufferGeometry().setAttribute('position',pos).setIndex(index);
  group.add(new THREE.Mesh(geometry(indices),new THREE.MeshBasicMaterial({color:0xffac53,transparent:true,
    opacity:.36,depthWrite:false,side:THREE.DoubleSide})),
    new THREE.LineSegments(geometry(outline),new THREE.LineBasicMaterial({color:0xffac53})));
  for(const child of group.children){child.frustumCulled=false;child.layers.mask=mask;}
  function update(matrix){
    delta.setFromMatrixPosition(matrix);
    for(let j=0;j<pos.count;j+=2)pos.setXYZ(j+1,pos.getX(j)+delta.x,pos.getY(j)+delta.y,pos.getZ(j)+delta.z);
    pos.needsUpdate=true;
  }
  update(group.matrix);context.scene.add(group);
  return {update,dispose(){
    group.removeFromParent();
    for(const child of group.children){child.geometry.dispose();child.material.dispose();}
  }};
}
