// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {createSeamRouter} from './chromove-seam-path.mjs';
import {Vector3,Matrix3} from 'three';

// Index UV triangles once per loaded model. Project the interpolated world point
// through the current camera, including object transforms and the visibility test.
export function createUVLookup(root,target,include=()=>true){
  const triangles=[],side=48,bins=Array.from({length:side*side},()=>[]),broad=[];
  const cell=x=>Math.min(side-1,Math.max(0,Math.floor(x*side)));
  root.traverse(mesh=>{
    if(!mesh.isMesh||!include(mesh))return;
    const {index,attributes:{uv,position},groups}=mesh.geometry;
    if(!uv||!position)return;
    const count=index?.count??position.count;
    const ranges=Array.isArray(mesh.material)?groups:[{start:0,count,materialIndex:0}];
    for(const range of ranges){
      const material=Array.isArray(mesh.material)?mesh.material[range.materialIndex]:mesh.material;
      if(!material||(material.userData.sourceMaterial||material.name)!==target)continue;
      for(let i=range.start;i+2<Math.min(count,range.start+range.count);i+=3){
        const a=index?index.getX(i):i,b=index?index.getX(i+1):i+1,c=index?index.getX(i+2):i+2;
        const u=uv.getX(a),v=uv.getY(a),x=uv.getX(b)-u,y=uv.getY(b)-v,r=uv.getX(c)-u,s=uv.getY(c)-v;
        const det=x*s-r*y;
        if(!Number.isFinite(det)||Math.abs(det)<1e-14)continue;
        const left=cell(u+Math.min(0,x,r)),right=cell(u+Math.max(0,x,r));
        const low=cell(v+Math.min(0,y,s)),high=cell(v+Math.max(0,y,s));
        const tri={mesh,position,a,b,c,u,v,x,y,r,s,det,chart:null};
        triangles.push(tri);
        if((high-low+1)*(right-left+1)>100){broad.push(tri);continue;}
        for(let row=low;row<=high;row++)for(let col=left;col<=right;col++)bins[row*side+col].push(tri);
      }
    }
  });
  const lookup=(u,v,visible,project)=>{
    const candidates=[];
    for(const t of bins[cell(v)*side+cell(u)].concat(broad)){
      const i=((u-t.u)*t.s-(v-t.v)*t.r)/t.det,j=((v-t.v)*t.x-(u-t.u)*t.y)/t.det;
      if(i<-.000001||j<-.000001||i+j>1.000001||!visible(t.mesh))continue;
      const a=new Vector3().fromBufferAttribute(t.position,t.a);
      const ab=new Vector3().fromBufferAttribute(t.position,t.b).sub(a);
      const ac=new Vector3().fromBufferAttribute(t.position,t.c).sub(a);
      const point=a.addScaledVector(ab,i).addScaledVector(ac,j).applyMatrix4(t.mesh.matrixWorld);
      if(candidates.some(hit=>hit.xyz.distanceToSquared(point)<1e-12))continue;
      // Local area ratio gives a radius in model units for a circular UV dab.
      const linear=new Matrix3().setFromMatrix4(t.mesh.matrixWorld);
      const face=ab.applyMatrix3(linear).cross(ac.applyMatrix3(linear));
      const scale=Math.sqrt(face.length()/Math.abs(t.det));
      if(!Number.isFinite(scale)||scale<=0)continue;
      const normal=face.normalize();
      if(linear.determinant()<0)normal.negate();
      const hit=project(point,normal,scale,t.mesh.id);candidates.push({...hit,xyz:point});
      if(candidates.length>=12)break;
    }
    return candidates;
  };
  function query(a,b,pad){
    const result=new Set(broad);
    const left=cell(Math.min(a[0],b[0])-pad),right=cell(Math.max(a[0],b[0])+pad);
    const top=cell(Math.min(a[1],b[1])-pad),bottom=cell(Math.max(a[1],b[1])+pad);
    for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)
      for(const tri of bins[y*side+x])result.add(tri);
    return result;
  }
  let route;
  lookup.routePath=(path,width,filled)=>{
    route??=createSeamRouter(triangles,query);
    return route(path,width,filled);
  };
  return lookup;
}
