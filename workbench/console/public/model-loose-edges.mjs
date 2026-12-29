import {Object3D,BufferGeometry,Float32BufferAttribute,Vector3,Line3} from 'three';
import {looseEdges,queryNearestModelElement} from './uv-selection-geometry.mjs';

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

// Supply the deformation solver with adjacency only. A wire has no triangle
// spans and no material. Keep its vertex namespace separate from painted faces.
export function wireDeformation(graph){
  const {vertices,edgeIndices}=graph.userData.wire;
  const faceSpans=new Uint32Array(edgeIndices.length);
  for(let i=1;i<faceSpans.length;i+=2)faceSpans[i]=(i+1)/2;
  return {vertices:Uint32Array.from(vertices,(_,i)=>i),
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
