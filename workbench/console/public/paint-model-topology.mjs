import {buildPrimitiveTopology} from './image-move-kernel.mjs';
import {openModelConnectivity} from './uv-selection-geometry.mjs';

export async function loadModelTopology(projectId,signal){
  const url='/api/projects/'+projectId+'/viewport/topology';
  async function request(path,options={}){
    const response=await fetch(path,{...options,signal});
    if(!response.ok)throw Error('无法读取原拓扑');
    return response.json();
  }
  let state=await request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  while(state.status==='running'){
    await new Promise(resolve=>setTimeout(resolve,350));
    state=await request(url);
  }
  if(state.status!=='ready')throw Error(state.error||'无法读取原拓扑');
  return request(state.url);
}

export function primitiveTopology(geometry,data){
  const position=geometry.attributes.position;
  if(!Array.isArray(data?.vertices)||data.vertices.length!==position.count)return null;
  const polygonIds=data.polygons?.length===(geometry.index?.count??position.count)/3?data.polygons:null;
  return buildPrimitiveTopology(geometry,data.vertices,polygonIds)??null;
}

export function buildModelConnectivity(meshes,topologyOf,weldOf){
  return openModelConnectivity(meshes.map(mesh=>{
    const {geometry}=mesh;
    const source=topologyOf(mesh)?.vertices;
    return {mesh:mesh.userData.modelingMesh,source,count:geometry.attributes.position.count,indices:geometry.index?.array,
      welds:!source||source.some(id=>!(id>=0))?weldOf(mesh):null};
  }));
}

// Authored vertex IDs can repeat in separate objects. Give each owner's
// primitives to the Rust connectivity solver as one independent domain.
export function linkedEditGroups(meshes,seeds,ownerOf){
  const groups=new Map();
  for(const mesh of meshes){
    const owner=ownerOf(mesh);
    if(!groups.has(owner))groups.set(owner,{meshes:[],seeds:[]});
    groups.get(owner).meshes.push(mesh);
  }
  for(const {mesh,indices} of seeds){
    groups.get(ownerOf(mesh))?.seeds.push({mesh:mesh.userData.modelingMesh,indices});
  }
  for(const [owner,group] of groups)if(!group.seeds.length)groups.delete(owner);
  return groups;
}
