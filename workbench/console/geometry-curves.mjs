import {Matrix4,Vector2,Vector3} from 'three';
import {capacity,geometryGraph} from './public/uv-selection-geometry.mjs';

function point([x,y,z]){return new Vector3(x,z,-y);}
export function evaluatePath(n,path){
  if(n.type==='profile')return {width:n.width,height:n.height,rectangle:n.shape==='rectangle',sides:n.sides,roll:n.roll};
  const bezier=n.mode==='bezier';
  const points=n.type==='curve'?n.points.split(/[;；]/).map(text=>{
    const coords=text.trim().split(/[,，]/);
    if(coords.length!==3||coords.some(v=>!v.trim()||!Number.isFinite(+v)))throw Error('每个控制点需要 X,Y,Z 三个毫米坐标');
    return coords.map(Number);
  }):path.map(([p])=>p);
  return geometryGraph({op:'path',points,bezier,count:n.count??(bezier?65:0)}).frames;
}
export function followCurve(g,path,align,shared,checkSize){
  checkSize(g,g.matrices.length*path.length,shared);
  const matrices=[];
  for(const [p,x,y,t] of path){
    const m=new Matrix4();
    if(align)m.makeBasis(point(x),point(t),point(y).negate());
    m.setPosition(point(p).multiplyScalar(.001));
    for(const original of g.matrices)matrices.push(m.clone().multiply(original));
  }
  return {meshes:g.meshes,matrices};
}
// Sweep in the editor's metric frame and transform into the source object once.
// Each profile seam shares a geometric vertex but has distinct UV corners.
export function sweep(g,path,profile,caps,inverse,indexSelection){
  if(g.meshes.length!==1||g.meshes[0].channelNames?.length)throw Error('曲线转网格需要单材质、无附加顶点属性的静态来源');
  const {rings}=geometryGraph({op:'path',points:path.map(([p])=>p),profile,budget:capacity.faces});
  const count=rings.length,sides=rings[0].length,faces=new Map();
  function corner(i,j,u,v){
    const p=point(rings[i][j%sides]).multiplyScalar(.001).applyMatrix4(inverse);
    return {id:i*sides+j%sides,p,uv:new Vector2(u,v),n:null};
  }
  function add(face){
    if(inverse.determinant()<0)face.reverse();
    faces.set(faces.size,face);
  }
  const wall=(i,j)=>corner(i,j,j/sides,(caps ? .65 : 1)*i/(count-1));
  for(let i=0;i<count-1;i++)for(let j=0;j<sides;j++)add([wall(i,j),wall(i,j+1),wall(i+1,j+1),wall(i+1,j)]);
  if(caps)for(const i of [0,count-1]){
    const face=Array.from({length:sides},(_,j)=>{
      const angle=2*Math.PI*j/sides;
      return corner(i,j,(i ? .75 : .25)+.15*Math.cos(angle),.825+.15*Math.sin(angle));
    });
    add(i?face:face.reverse());
  }
  const mesh={faces,nextVertex:count*sides,nextFace:faces.size,seams:[],sharpEdges:[],material:g.meshes[0].material};
  indexSelection(mesh);
  return {meshes:[mesh],matrices:g.matrices};
}
