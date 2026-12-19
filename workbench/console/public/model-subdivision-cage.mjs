import * as T from 'three';
import {viewportEdges} from './uv-selection-geometry.mjs';

// Input-space handles live outside edit topology. Drag in the camera plane,
// then let the normal mesh transaction validate and rebuild the limit surface.
export function bindCage(view,group,mesh,part,allowed,commit){
  const {canvas}=view,controller=new AbortController(),signal=controller.signal;
  const attr=new T.BufferAttribute(part.positions,3);
  const points=new T.Points(new T.BufferGeometry().setAttribute('position',attr),
    new T.PointsMaterial({size:4,sizeAttenuation:false,color:0xff9c39,opacity:.88,transparent:true,depthWrite:false,depthTest:false}));
  const lines=new T.LineSegments(new T.BufferGeometry().setAttribute('position',attr),
    new T.LineBasicMaterial({color:0xffbc64,opacity:.42,transparent:true,depthWrite:false,depthTest:false}));
  lines.geometry.setIndex(new T.BufferAttribute(viewportEdges(part.indices,attr.count),1));
  for(const o of [points,lines]){
    o.matrixAutoUpdate=false;o.frustumCulled=false;o.raycast=()=>{};
    o.renderOrder=o===points?102:101;o.matrix.copy(mesh.matrixWorld);group.add(o);
  }
  let drag;
  const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
  function down(e){
    if(drag||e.button!==0||!e.altKey||!allowed()||!group.visible||!e.composedPath().includes(canvas))return;
    const camera=view.getCamera(),box=canvas.getBoundingClientRect();
    const p=new T.Vector3(),matrix=new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    let row=-1,best=64,depth=Infinity;
    for(let i=0;i<attr.count;i++){
      p.fromBufferAttribute(attr,i).applyMatrix4(matrix);
      if(Math.abs(p.z)>1)continue;
      const d=(box.left+(1+p.x)*box.width/2-e.clientX)**2+(box.top+(1-p.y)*box.height/2-e.clientY)**2;
      if(d<best||d===best&&p.z<depth){row=i;best=d;depth=p.z;}
    }
    if(row<0)return;
    stop(e);canvas.setPointerCapture(e.pointerId);
    const original=new T.Vector3().fromBufferAttribute(attr,row);
    drag={row,original,ndc:original.clone().applyMatrix4(matrix),inverse:matrix.invert(),box,start:e};
  }
  function move(e){
    if(e.pointerId!==drag?.start.pointerId)return;
    stop(e);
    const {row,start,ndc,inverse,box}=drag;
    const p=ndc.clone();
    p.x+=2*(e.clientX-start.clientX)/box.width;
    p.y-=2*(e.clientY-start.clientY)/box.height;
    p.applyMatrix4(inverse);
    attr.setXYZ(row,p.x,p.y,p.z);attr.needsUpdate=true;view.request();
  }
  function end(save){
    if(!drag)return;
    const {row,start,original}=drag;drag=null;
    const restore=()=>{attr.setXYZ(row,original.x,original.y,original.z);attr.needsUpdate=true;view.request();};
    canvas.releasePointerCapture(start.pointerId);
    const p=new T.Vector3().fromBufferAttribute(attr,row);
    if(!save||!allowed()||p.equals(original)){restore();return;}
    commit({type:'cageMove',node:part.node,row,position:p.toArray()},restore);
  }
  function finish(e){
    if(e.pointerId!==drag?.start.pointerId)return;
    stop(e);end(e.type==='pointerup');
  }
  for(const [type,handler] of Object.entries({pointerdown:down,pointermove:move,pointerup:finish,
    pointercancel:finish,lostpointercapture:finish,blur:()=>end(false),
    keydown:e=>{if(drag&&e.key==='Escape'){stop(e);end(false);}}}))
    window.addEventListener(type,handler,{capture:true,signal});
  return ()=>{
    controller.abort();end(false);
    for(const o of [points,lines]){o.removeFromParent();o.geometry.dispose();o.material.dispose();}
  };
}
