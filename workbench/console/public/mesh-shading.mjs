import {subdividedGeometry} from './subdivision.mjs';
import {BufferAttribute} from 'three';
import {shadeMeshCorners} from './uv-selection-geometry.mjs';

function owner(mesh){
  for(let node=mesh;node;node=node.parent){
    const id=node.userData.modelingId??node.userData.modelingObject;
    if(id!==undefined)return id;
  }
}

// Reuse buffers only on ephemeral pose copies, never editable geometry.
const skinned=new WeakSet();
export function markSkinned(geometry){skinned.add(geometry);}
export function poseShading(mesh,settings){
  if(hasShading(mesh,settings))return settings[owner(mesh)];
}
export function hasShading(mesh,settings){
  if(!settings||mesh.userData.meshPaintPreview)return false;
  const id=owner(mesh);
  return id!==undefined&&Object.hasOwn(settings,id);
}

// Only the render copy needs split corners. Keep indices and vertex IDs on
// editable geometry intact for picking, UV painting and undo.
function shadedGeometry(source,shading,level){
  const {degrees}=shading;
  const surface=level&&subdividedGeometry(source,level,shading);
  const geometry=surface||(source.index?source.toNonIndexed():source.clone());
  if(level&&!surface)console.warn('网格超出细分预算，保留控制网格');
  const normals=shading.normals??shadeMeshCorners(geometry.attributes.position,degrees);
  if(geometry.attributes.normal?.array===normals)geometry.attributes.normal.needsUpdate=true;
  else geometry.setAttribute('normal',new BufferAttribute(normals,3));
  geometry.deleteAttribute('tangent');
  if(!surface)geometry.setDrawRange(source.drawRange.start,source.drawRange.count);
  return geometry;
}

function dispose(entry){
  entry.geometry.dispose();
  for(const material of entry.copies.values())material.dispose();
}

// GLTFLoader enables derivative-based flat shading on primitives without
// normals. Use our corner normals there too, without editing shared materials.
function shadedMaterial(entry,material){
  if(Array.isArray(material))return material.map(slot=>shadedMaterial(entry,slot));
  if(!material.flatShading)return material;
  let copy=entry.copies.get(material);
  if(!copy){copy=material.clone();entry.copies.set(material,copy);}
  else copy.copy(material);
  copy.flatShading=false;
  return copy;
}

export function createMeshShading(){
  const cache=new Map();
  function clear(){
    for(const entry of cache.values())dispose(entry);
    cache.clear();
  }
  function draw(root,settings,render){
    if(!root||!settings){clear();return render();}
    const saved=[],used=new Set();
    try{
      root.traverseVisible(mesh=>{
        if(!mesh.isMesh||!mesh.geometry.attributes.position||mesh.geometry.attributes.position.isGLBufferAttribute||!hasShading(mesh,settings))return;
        const {mode,angle,subdivision:level=0}=settings[owner(mesh)];
        const degrees=mode==='flat'?-1:mode==='smooth'||mode==='original'?180:angle;
        const {geometry:source,material}=mesh,position=source.attributes.position;
        const version=position.data?.version??position.version,indexVersion=source.index?.version;
        const uv=source.attributes.uv,uvVersion=uv?.data?.version??uv?.version;
        let entry=cache.get(mesh);
        const same=entry&&entry.source===source&&entry.position===position&&entry.index===source.index&&
          entry.indexVersion===indexVersion&&entry.level===level&&entry.uv===uv&&entry.uvVersion===uvVersion&&entry.degrees===degrees;
        if(!same||entry.version!==version){
          const reuse=same&&level&&skinned.has(source)&&entry.geometry.attributes.position.isInterleavedBufferAttribute;
          const shading={degrees,previous:reuse?entry.geometry:null};
          const geometry=shadedGeometry(source,shading,level);
          if(entry&&entry.geometry===geometry)entry.version=version;
          else{
            if(entry)dispose(entry);
            entry={source,position,version,index:source.index,indexVersion,degrees,level,uv,uvVersion,geometry,copies:new Map()};
            cache.set(mesh,entry);
          }
        }
        used.add(mesh);
        saved.push([mesh,source,material]);
        mesh.geometry=entry.geometry;
        mesh.material=shadedMaterial(entry,material);
      });
      for(const [mesh,entry] of cache)if(!used.has(mesh)){dispose(entry);cache.delete(mesh);}
      return render();
    }finally{
      for(const [mesh,geometry,material] of saved){mesh.geometry=geometry;mesh.material=material;}
    }
  }
  return {draw,clear};
}
