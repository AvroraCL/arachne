import {capacity} from './public/uv-selection-geometry.mjs';
import {Vector2,Vector3} from 'three';
import {polygonNormal,triangles} from './mesh-glb.mjs';

// Replay from the mesh recipe without loading any plugin. A render row can
// share a logical vertex with other rows on the opposite side of a UV seam.
function point(v,size){
  if(!Array.isArray(v)||v.length!==size||!v.every(x=>Number.isFinite(x)&&Math.abs(x)<=1e6))
    throw Error('无效的网格坐标');
  return v.map(Math.fround);
}
export function patchVertices(mesh,moves){
  if(!Array.isArray(moves)||!moves.length||moves.length>capacity.triangles*3)throw Error('无效的顶点修改');
  const edits=new Map();
  for(const [row,xyz] of moves){
    const id=mesh.renderIds[row],p=new Vector3(...point(xyz,3));
    if(!Number.isSafeInteger(row)||id==null||edits.has(id)&&!edits.get(id).equals(p))
      throw Error('顶点不存在或接缝两侧的位置冲突');
    edits.set(id,p);
  }
  const touched=new Set();
  for(const [id,face] of mesh.faces){
    if(!face.some(c=>edits.has(c.id)))continue;
    const next=face.map(c=>{
      if(edits.has(c.id))touched.add(c.id);
      return {...c,p:edits.get(c.id)??c.p,n:null};
    });
    if(face.sourceTriangles)next.sourceTriangles=face.sourceTriangles;
    for(const tri of triangles(next))polygonNormal(tri.map(i=>next[i]));
    mesh.faces.set(id,next);
  }
  if(touched.size!==edits.size)throw Error('修改引用了未使用的顶点');
  return touched;
}

export function replaceTriangles(mesh,{positions,uv,triangles:faces}){
  if(!Array.isArray(positions)||!Array.isArray(uv)||!Array.isArray(faces)||positions.length!==uv.length||
      positions.length>capacity.triangles*3||!faces.length||faces.length>capacity.faces)throw Error('网格数据超限或缺少 UV');
  const corners=positions.map((v,id)=>({id,p:new Vector3(...point(v,3)),uv:new Vector2(...point(uv[id],2)),n:null}));
  const rebuilt=new Map();
  for(const [index,tri] of faces.entries()){
    if(!Array.isArray(tri)||tri.length!==3||!tri.every(i=>Number.isSafeInteger(i)&&corners[i]))
      throw Error('三角面索引无效');
    const face=tri.map(i=>({...corners[i]}));
    polygonNormal(face);
    rebuilt.set(index,face);
  }
  Object.assign(mesh,{faces:rebuilt,nextVertex:positions.length,nextFace:faces.length,seams:[],sharpEdges:[]});
}
