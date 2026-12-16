import * as THREE from 'three';
import {indexedModelOverlay,disposeIndexedModelOverlay} from './model-edit-steps.mjs';
import {weldModelPositions} from './uv-selection-geometry.mjs';
import {selectionColors} from './viewport-colors.mjs';

const wireColor=0x000000;
// Scale a one-pixel WebGL line's coverage to match the reference at subpixel widths.
const wireCoverage=.62;

function distinctWireEdges(position,indices){
  const alias=weldModelPositions(position);
  if(alias.every((id,i)=>id===i))return indices;
  const seen=new Set(),unique=new Uint32Array(indices.length);
  let count=0;
  for(let i=0;i<indices.length;i+=2){
    const a=alias[indices[i]],b=alias[indices[i+1]];
    const key=Math.min(a,b)*alias.length+Math.max(a,b);
    if(seen.has(key))continue;
    seen.add(key);unique[count++]=indices[i];unique[count++]=indices[i+1];
  }
  return unique.subarray(0,count);
}

export function createViewportWireframe(){
  const depth=new THREE.MeshBasicMaterial({side:THREE.DoubleSide,colorWrite:false,
    polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
  // These meshes need Three's vertex deformation or instancing shader.
  const deformed=new THREE.MeshBasicMaterial({color:wireColor,wireframe:true,toneMapped:false,
    transparent:true,opacity:wireCoverage});
  const materials=[wireColor,selectionColors.selected,selectionColors.active].map(color=>({
    front:new THREE.LineBasicMaterial({color,toneMapped:false,depthWrite:false,transparent:true,opacity:wireCoverage}),
    back:new THREE.LineBasicMaterial({color,toneMapped:false,depthWrite:false,
      depthFunc:THREE.GreaterDepth,transparent:true,opacity:wireCoverage})
  }));
  const cache=new Map();
  let selection=new Set(),active=null;
  function release(entry){
    if(entry.indices)disposeIndexedModelOverlay(entry.front.geometry);
    else entry.front.geometry.dispose();
  }
  function lines(mesh,indices,creases){
    const source=mesh.geometry,position=source.attributes.position;
    const positionVersion=position.version??position.data?.version??0;
    // A vertex edit can separate a UV seam. Draw its source edges independently
    // after the first edit, while continuing to share the live position buffer.
    const version=indices?Math.min(positionVersion,1):positionVersion;
    let entry=cache.get(mesh);
    if(entry&&entry.source===source&&entry.indices===indices&&entry.creases===creases&&entry.version===version)return entry;
    if(entry)release(entry);
    const geometry=indices?indexedModelOverlay(mesh,version?indices:distinctWireEdges(position,indices)):
      creases?new THREE.EdgesGeometry(source,1):new THREE.WireframeGeometry(source);
    const front=new THREE.LineSegments(geometry,materials[0].front);
    const back=new THREE.LineSegments(geometry,materials[0].back);
    front.renderOrder=2;back.renderOrder=1;
    front.frustumCulled=back.frustumCulled=false;
    entry={front,back,source,indices,creases,version};
    cache.set(mesh,entry);
    return entry;
  }
  function clear(){
    for(const entry of cache.values())release(entry);
    cache.clear();
  }
  return {
    setSelection(objects,activeObject){selection=new Set(objects);active=activeObject;},
    render(root,{xray,creases,overlays,topology},draw){
      const meshes=[];
      root?.traverseVisible(mesh=>{if(mesh.isMesh&&!mesh.userData.meshPaintPreview)meshes.push(mesh);});
      const saved=[];
      try{
        for(const mesh of meshes){
          const indices=creases?null:topology?.(mesh)?.edgeIndices;
          if(mesh.isSkinnedMesh||mesh.isInstancedMesh||mesh.morphTargetInfluences?.length){
            saved.push([mesh,mesh.material]);
            mesh.material=deformed;
            continue;
          }
          const {front,back}=lines(mesh,indices,creases);
          let owner=mesh;
          while(owner&&owner.userData.modelingId===undefined&&!selection.has(owner))owner=owner.parent;
          const pair=materials[overlays&&selection.has(owner)?owner===active?2:1:0];
          front.material=pair.front;back.material=pair.back;
          front.layers.mask=back.layers.mask=mesh.layers.mask;
          saved.push([mesh,mesh.material,front,back]);
          mesh.material=depth;
          mesh.add(front);
          if(xray)mesh.add(back);
        }
        draw();
      }finally{
        for(const [mesh,material,front,back] of saved){
          mesh.material=material;front?.removeFromParent();back?.removeFromParent();
        }
      }
    },
    clear,
    dispose(){clear();depth.dispose();deformed.dispose();for(const {front,back} of materials){front.dispose();back.dispose();}}
  };
}
