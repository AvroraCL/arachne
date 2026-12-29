import {Vector3} from 'three';
import {queryNearestModelElement} from './uv-selection-geometry.mjs';

// Prefer handles within the hit radius, then the face interior. A single
// enabled type retains its old nearest-on-polygon behavior.
export function mixedPick(mesh,poly,{a,b,c},camera,cursor,width,height,modes){
  const pos=mesh.geometry.attributes.position;
  const nearest=(list,edge)=>queryNearestModelElement(pos,list,edge,mesh.matrixWorld,camera,cursor,width,height);
  const screen=i=>{
    const p=new Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld).project(camera);
    return [(1+p.x)*width/2-cursor.x,(1-p.y)*height/2-cursor.y];
  };
  if(modes.has('vertex')){
    const [id]=nearest(poly?.vertices??[a,b,c],false);
    if(id!==undefined&&Math.hypot(...screen(id))<=9)return 'vertex';
  }
  if(!modes.has('edge'))return 'face';
  if(!modes.has('face'))return 'edge';
  const [i,j]=nearest(poly?.edges?.length?poly.edges:[a,b,b,c,c,a],true);
  if(j===undefined)return 'face';
  const [x,y]=screen(i),[u,v]=screen(j),dx=u-x,dy=v-y;
  const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(x+t*dx,y+t*dy)<=7?'edge':'face';
}
