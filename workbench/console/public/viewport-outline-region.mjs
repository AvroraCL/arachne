import {Box3,Matrix4,Vector4} from 'three';

// Project conservative local bounds, never the mesh itself. Unknown bounds
// or a near-plane crossing fall back to the full pass. Units are device pixels.
export function outlineRegion(camera,objects,width,height,ratio){
  const view=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const matrix=new Matrix4(),p=new Vector4(),box=new Box3();
  let loX=1,loY=1,hiX=-1,hiY=-1,valid=true;
  function visit(m){
    if(!valid||!m.isMesh)return;
    const g=m.geometry;
    if(m.isSkinnedMesh||m.isInstancedMesh||m.isBatchedMesh||g.morphAttributes.position||
       g.attributes.position?.isGLBufferAttribute||!g.boundingSphere){
      valid=false;return;
    }
    g.boundingSphere.getBoundingBox(box);
    matrix.multiplyMatrices(view,m.matrixWorld);
    for(let j=0;j<8;j++){
      p.set((j&1?box.min:box.max).x,(j&2?box.min:box.max).y,(j&4?box.min:box.max).z,1).applyMatrix4(matrix);
      if(!(p.w>0&&p.z>=-p.w)){valid=false;return;}
      const x=p.x/p.w,y=p.y/p.w;
      loX=Math.min(loX,x);loY=Math.min(loY,y);hiX=Math.max(hiX,x);hiY=Math.max(hiY,y);
    }
  }
  for(const obj of objects)obj.traverseVisible(visit);
  if(!valid||loX>hiX||loY>hiY)return null;
  const pad=Math.ceil(10*Math.max(1,ratio));
  const x=Math.max(0,Math.floor((loX+1)*width*.5)-pad);
  const y=Math.max(0,Math.floor((loY+1)*height*.5)-pad);
  const w=Math.min(width,Math.ceil((hiX+1)*width*.5)+pad)-x;
  const h=Math.min(height,Math.ceil((hiY+1)*height*.5)+pad)-y;
  return w>0&&h>0&&w*h<width*height*.8?{x,y,w,h}:null;
}
