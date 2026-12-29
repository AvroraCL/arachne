import {Object3D,BufferGeometry,Float32BufferAttribute,Vector3,Line3} from 'three';
import {looseEdges,queryNearestModelElement,modelWireSources} from './uv-selection-geometry.mjs';

// A separate line graph keeps triangle primitive numbering and paint UVs intact.
// The original file stores local segment endpoints. Rust indexes shared ends.
export function attachLooseEdges(owner,meshes){
  const edges=owner.userData.original.userData.arachneLooseEdges;
  if(!edges.length||edges.length%6||!edges.every(n=>Number.isFinite(n)&&Number.isFinite(Math.fround(n))))return;
  const {positions,indices}=looseEdges({edges});
  if(!indices.length)return;
  const graph=new Object3D(),geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
  geometry.setIndex([]);
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  graph.geometry=geometry;
  graph.userData={
    originalLayers:graph.layers.mask,modelingMesh:meshes.push(graph)-1,
    original:{geometry,userData:{modelingPrimitive:'wire:-1'}},
    wire:{edgeIndices:new Uint32Array(indices),faces:new Map(),
      vertices:new Int32Array(positions.length/3).fill(-1),faceBoundaries:new Uint32Array()}
  };
  owner.add(graph);
  return graph;
}

export function bindLooseEdges(graphs,ownerOf,topologyOf){
  for(const graph of graphs){
    const owner=ownerOf(graph),surfaces=[];
    owner.traverse(mesh=>{
      if(!mesh.isMesh||ownerOf(mesh)!==owner)return;
      const source=topologyOf(mesh)?.vertices;
      if(source)surfaces.push({position:mesh.geometry.attributes.position,source});
    });
    graph.userData.wire.vertices=modelWireSources(graph.geometry.attributes.position,surfaces);
  }
}

// Supply the deformation solver with adjacency only. A wire has no triangle
// spans and no material. Attached endpoints share source IDs with painted faces.
export function wireDeformation(graph){
  const {vertices,edgeIndices}=graph.userData.wire;
  const faceSpans=new Uint32Array(edgeIndices.length);
  for(let i=1;i<faceSpans.length;i+=2)faceSpans[i]=(i+1)/2;
  return {vertices:vertices[0]<0?Uint32Array.from(vertices,(_,i)=>i):vertices,
    faceTriangles:new Uint32Array(),faceBoundaries:edgeIndices,faceSpans};
}

// Apply a pixel hit tolerance after Rust projects the nearest segment. This
// keeps the hit area stable at any zoom, including orthographic cameras.
export function pickLooseEdges(graphs,visible,view,vertex){
  const {camera,cursor,width,height,hit}=view;
  if(!camera)return;
  let best,limit=7*7;
  const line=new Line3(),q=new Vector3(cursor.x,cursor.y,0),closest=new Vector3();
  const project=(p,mesh,i)=>{
    p.fromBufferAttribute(mesh.geometry.attributes.position,i).applyMatrix4(mesh.matrixWorld).project(camera);
    p.set((1+p.x)*width/2,(1-p.y)*height/2,p.z);
  };
  const depth=hit?.point?.clone().project(camera).z??1;
  for(const mesh of graphs){
    if(!visible(mesh))continue;
    const {edgeIndices}=mesh.userData.wire;
    const indices=queryNearestModelElement(mesh.geometry.attributes.position,edgeIndices,!vertex,
      mesh.matrixWorld,camera,cursor,width,height);
    if(!indices.length)continue;
    project(line.start,mesh,indices[0]);
    if(vertex)closest.copy(line.start);
    else{
      project(line.end,mesh,indices[1]);
      line.closestPointToPoint(q,true,closest);
    }
    const d=(closest.x-q.x)**2+(closest.y-q.y)**2;
    if(closest.z < -1||closest.z>depth+1e-5||d>=limit)continue;
    best={mesh,indices};limit=d;
  }
  return best;
}

export function wireSelection(entries,kind,expand=false){
  const points=new Set(),selected=[];
  for(const {indices} of entries)for(const i of indices)points.add(i);
  if(kind==='vertex')return [...points];
  if(kind!=='edge')return [];
  const {edgeIndices}=entries[0].mesh.userData.wire;
  const both=entries.every(e=>e.indices.length===1);
  const explicit=new Set(entries.filter(e=>e.indices.length===2).map(({indices:[a,b]})=>Math.min(a,b)+':'+Math.max(a,b)));
  for(let i=0;i<edgeIndices.length;i+=2){
    const a=edgeIndices[i],b=edgeIndices[i+1];
    if(expand?points.has(a)||points.has(b):both?points.has(a)&&points.has(b):explicit.has(Math.min(a,b)+':'+Math.max(a,b)))
      selected.push(a,b);
  }
  return selected;
}

function identity(mesh,ownerOf){
  const node=ownerOf(mesh).userData.modelingId;
  const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
  if(!Number.isInteger(primitive)||primitive<0&&!mesh.userData.wire)throw Error('无法定位混合选区的网格');
  return {node,primitive};
}

export function wireTransform(targets,meshes,ownerOf,active){
  // Independent origins can produce many groups in one primitive. Pack each
  // vertex once, after the Rust preview has resolved falloff and symmetry.
  const parts=[];
  for(const [index,groups] of Map.groupBy(targets,t=>t.mesh)){
    const mesh=meshes[index],a=mesh.geometry.attributes.position;
    const vertices=[],positions=[];
    for(const group of groups)for(const i of group.vertices){
      vertices.push(i);positions.push(a.getX(i),a.getY(i),a.getZ(i));
    }
    parts.push({...identity(mesh,ownerOf),vertices,positions});
  }
  if(parts.length===1){
    const [{node,vertices,positions}]=parts;
    return {type:'editLooseEdges',mode:'move',node,selected:vertices,positions};
  }
  return {type:'transformGeometry',node:active.userData.modelingId,targets:parts};
}

export function restoreMixedParts(entries,ownerOf,topologyOf,remap){
  const parts=[];
  for(const [mesh,picks] of Map.groupBy(entries,e=>e.mesh)){
    const {node,primitive}=identity(mesh,ownerOf);
    const rows=remap.find(p=>p.node===node&&p.primitive===primitive)?.rows;
    const vertices=[],edges=[],triangles=[],polygons=new Set();
    for(const {indices,triangle,polygon} of picks){
      if(polygon!=null)polygons.add(polygon);
      else if(triangle!=null)triangles.push(triangle);
      else if(indices.length<=2){
        const ids=rows?Array.from(indices,i=>rows[i]):indices;
        if(ids.every(i=>i>=0))(ids.length===1?vertices:edges).push(...ids);
      }
    }
    if(polygons.size)topologyOf(mesh)?.polygonIds?.forEach((id,i)=>{
      if(polygons.delete(id))triangles.push(i);
    });
    parts.push({node,primitive,vertices,edges,triangles});
  }
  return parts;
}
