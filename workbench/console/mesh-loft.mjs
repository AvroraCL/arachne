import {CatmullRomCurve3,Vector2,Vector3} from 'three';
import {polygonNormal} from './mesh-glb.mjs';

// Sections are Z-up centre coordinates and two semi-axes, in millimetres.
// Parallel transport avoids flips when the guide passes through an inflection.
export function loftMesh({sections,segments,count,position,twist,cap}){
  if(!Array.isArray(sections)||sections.length<2||sections.length>64||
    !Number.isInteger(segments)||segments<3||segments>128||!Number.isInteger(count)||count<1||count>48||
    count*(sections.length-1)*segments>100000||!Number.isFinite(twist)||Math.abs(twist)>3600||
    !Array.isArray(position)||position.length!==3||!position.every(Number.isFinite))throw Error('曲线放样参数无效');
  const points=sections.map(row=>{
    if(!Array.isArray(row)||row.length!==5||!row.every(x=>Number.isFinite(x)&&Math.abs(x)<=1e7)||row[3]<=0||row[4]<=0)
      throw Error('每个截面需要 XYZ 和两个正半径');
    const [x,y,z]=row;
    return new Vector3(position[0]+x/1000,position[2]+z/1000,-position[1]-y/1000);
  });
  const curve=new CatmullRomCurve3(points),steps=count*(points.length-1),rings=[],faces=new Map();
  let last,normal;
  for(let i=0;i<=steps;i++){
    const t=i/steps,center=curve.getPoint(t),tangent=curve.getTangent(t);
    if(tangent.lengthSq()<.99||i&&center.distanceToSquared(rings.at(-1).center)<1e-16)
      throw Error('请分开重叠的控制点');
    if(!last){
      normal=Math.abs(tangent.x)<.9?new Vector3(1,0,0):new Vector3(0,0,1);
      normal.projectOnPlane(tangent).normalize();
    }else{
      const axis=last.clone().cross(tangent),cos=last.dot(tangent);
      if(cos<-.99999)throw Error('曲线急转，请增加控制点');
      if(axis.lengthSq()>1e-16)normal.applyAxisAngle(axis.normalize(),Math.acos(Math.max(-1,Math.min(1,cos))));
    }
    const j=Math.min(Math.floor(i/count),points.length-2),f=i/count-j;
    const radius=k=>((1-f)*sections[j][k]+f*sections[j+1][k])/1000;
    const u=normal.clone().applyAxisAngle(tangent,twist*t*Math.PI/180);
    const v=tangent.clone().cross(u),ring=[];
    for(let k=0;k<segments;k++){
      const a=2*Math.PI*k/segments;
      ring.push(center.clone().addScaledVector(u,Math.cos(a)*radius(3)).addScaledVector(v,Math.sin(a)*radius(4)));
    }
    rings.push({center,ring});last=tangent;
  }
  const corner=(i,j)=>({id:i*segments+j%segments,p:rings[i].ring[j%segments],
    uv:new Vector2(.01+.98*j/segments,.01+(cap?.72:.98)*i/steps)});
  const sums=new Map();
  for(let i=0;i<steps;i++)for(let j=0;j<segments;j++){
    const face=[corner(i,j),corner(i,j+1),corner(i+1,j+1),corner(i+1,j)];
    const n=polygonNormal(face);
    for(const c of face){
      if(!sums.has(c.id))sums.set(c.id,new Vector3());
      sums.get(c.id).add(n);
    }
    faces.set(faces.size,face);
  }
  for(const face of faces.values())for(const c of face)c.n=sums.get(c.id).clone().normalize();
  if(cap)for(const i of [0,steps]){
    const face=rings[i].ring.map((_,j)=>{
      const a=2*Math.PI*j/segments;
      return {...corner(i,j),uv:new Vector2((i?.42:.15)+.115*Math.cos(a),.865+.115*Math.sin(a))};
    });
    faces.set(faces.size,i?face:face.reverse());
  }
  return {faces,nextVertex:(steps+1)*segments,nextFace:faces.size};
}
