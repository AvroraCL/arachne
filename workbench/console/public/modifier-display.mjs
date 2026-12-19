import * as THREE from 'three';

export function modifierFlags(input){
  if(input==null)return;
  const flags={};
  for(const name of ['viewport','render','edit','cage']){
    if(input[name]===false)flags[name]=false;
  }
  return Object.keys(flags).length?flags:undefined;
}

export function displayNodes(steps,mode){
  return new Set(steps.filter(s=>!s.disabled&&(
    (s.display?.render===false)!==(s.display?.[mode]===false)||
    s.type==='subdivide'&&s.display?.render!==false&&s.viewportLevels!=null&&s.viewportLevels!==s.count
  )).map(s=>s.node));
}

// Surface overrides exist only during the synchronous viewport draw.
// Geometry readers, picking in edit mode, saves and final renders keep
// using the registered, editable rows. Never store a proxy in undo.
export function bindDisplay(root,meshes,ownerOf,parts,mode){
  const changes=[],cleanup=[];
  function release(){
    if(root.userData.drawModifiers===draw)delete root.userData.drawModifiers;
    for(const fn of cleanup)fn();
    cleanup.length=0;
  }
  function draw(render){
    try{
      for(const c of changes){c.saved=c.mesh.geometry;c.mesh.geometry=c.geometry;}
      return render();
    }finally{
      for(const c of changes)c.mesh.geometry=c.saved;
    }
  }
  try{
    for(const p of parts){
      const candidates=meshes.filter(m=>ownerOf(m)?.userData.modelingId===p.node);
      const mesh=candidates.find(m=>Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===p.primitive)??candidates[p.primitive];
      if(!mesh)throw Error('修改器预览与当前材质槽不匹配');
      const geometry=new THREE.BufferGeometry();
      cleanup.push(()=>geometry.dispose());
      for(const [name,v,k] of [['position',p.positions,3],['normal',p.normals,3],['uv',p.uvs,2]])
        geometry.setAttribute(name,new THREE.BufferAttribute(v instanceof Float32Array?v:Float32Array.from(v),k));
      if(p.indices)geometry.setIndex(new THREE.BufferAttribute(p.indices instanceof Uint32Array?p.indices:Uint32Array.from(p.indices),1));
      if(Array.isArray(mesh.material))geometry.addGroup(0,p.indices?.length??p.positions.length/3,0);
      changes.push({mesh,geometry});
      if(mode==='viewport'){
        const cast=mesh.raycast;
        mesh.raycast=function(...args){
          const prev=this.geometry;this.geometry=geometry;
          try{return cast.apply(this,args);}finally{this.geometry=prev;}
        };
        cleanup.push(()=>{mesh.raycast=cast;});
      }
    }
    root.userData.drawModifiers=draw;
    return release;
  }catch(error){release();throw error;}
}
