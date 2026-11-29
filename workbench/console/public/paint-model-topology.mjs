import {buildPrimitiveTopology,linkModelVertices} from './image-move-kernel.mjs';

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

export function mergePrimitiveAliases(primitives){
  const aliases=new Map();
  for(const {mesh,topology} of primitives){
    for(const [id,indices] of topology.aliases){
      if(!aliases.has(id))aliases.set(id,[]);
      aliases.get(id).push({mesh,indices});
    }
  }
  return aliases;
}

export function linkedVertexGroups(meshes,topologyOf,weldOf){
  const parts=meshes.map(mesh=>{
    const {geometry}=mesh;
    const source=topologyOf(mesh)?.vertices;
    return {source,count:geometry.attributes.position.count,indices:geometry.index?.array,
      welds:!source||source.some(id=>!(id>=0))?weldOf(mesh).representatives:null};
  });
  const labels=linkModelVertices(parts);
  if(!labels)return null;
  const byMesh=new Map();
  let start=0;
  for(const [i,mesh] of meshes.entries()){
    const end=start+parts[i].count;
    byMesh.set(mesh,labels.subarray(start,end));
    start=end;
  }
  return (mesh,index)=>byMesh.get(mesh)?.[index];
}
