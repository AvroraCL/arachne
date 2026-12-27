import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {transferSource} from './model-transfer-geometry.mjs';

export function transferView(host,file){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(35);
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true});
  const canvas=renderer.domElement;
  canvas.setAttribute('aria-label','新模型图元，拖动旋转，滚轮缩放');
  const pin=document.createElement('button');
  pin.className='transfer-pin';pin.hidden=true;
  pin.setAttribute('aria-label','聚焦高亮的小面');
  pin.onclick=()=>fit(true);
  host.append(canvas,pin);
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  const controls=new OrbitControls(camera,canvas);
  const target=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({color:0xa3a7ad,
    flatShading:true,side:T.DoubleSide,roughness:.66}));
  const marker=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
    color:0xff6133,side:T.DoubleSide,transparent:true,opacity:.88,depthTest:false,depthWrite:false,forceSinglePass:true
  }));
  target.visible=marker.visible=false;
  const lamp=new T.DirectionalLight(0xffffff,2.2);
  lamp.position.set(2,3,1);
  scene.add(target,marker,lamp,new T.HemisphereLight(0xf8fbff,0xaaa9a2,1.75));
  const center=new T.Vector3(),projected=new T.Vector3();
  let height=0;
  function render(){
    renderer.render(scene,camera);
    if(!marker.visible)return;
    // A millimetre-wide triangle can cover less than a screen pixel.
    // Keep a clickable guide at its center until the triangle is legible.
    projected.copy(center).applyMatrix4(camera.matrixWorldInverse);
    const diameter=marker.geometry.boundingSphere.radius*camera.projectionMatrix.elements[5]*height/-projected.z;
    projected.applyMatrix4(camera.projectionMatrix);
    const {x,y,z}=projected;
    pin.hidden=!(diameter>=0&&diameter<14&&Math.max(Math.abs(x),Math.abs(y),Math.abs(z))<=1);
    if(!pin.hidden){
      pin.style.left=50*(1+x)+'%';pin.style.top=50*(1-y)+'%';
    }
  }
  const resize=()=>{
    const {clientWidth:w,clientHeight:h}=host;
    if(!w||!h)return;
    height=h;camera.aspect=w/h;camera.updateProjectionMatrix();
    renderer.setSize(w,h,false);render();
  };
  const observer=new ResizeObserver(resize);
  observer.observe(host);resize();
  controls.addEventListener('change',render);
  let source,key,request;
  function fit(close){
    const all=target.geometry.boundingSphere,tri=marker.geometry;
    const sphere=close?tri.boundingSphere:all;
    if(!sphere)return;
    const normal=new T.Vector3().fromBufferAttribute(tri.attributes.normal,0);
    if(!normal.lengthSq())normal.set(0,1,0);
    const reference=Math.abs(normal.y)<.9?new T.Vector3(0,1,0):new T.Vector3(0,0,1);
    const right=new T.Vector3().crossVectors(normal,reference).normalize();
    const direction=normal.addScaledVector(right,close ? .1 : .42).addScaledVector(reference,close ? .05 : .32).normalize();
    const r=Math.max(sphere.radius,all.radius*1e-6);
    controls.minDistance=r*.025;controls.maxDistance=all.radius*36;
    camera.near=r*.001;camera.far=all.radius*50;camera.updateProjectionMatrix();
    camera.position.copy(sphere.center).addScaledVector(direction,r*3.8/Math.min(1,camera.aspect));
    controls.target.copy(sphere.center);controls.update();render();
  }
  return {fit,async select({node,primitive,face}){
    request?.abort();request=new AbortController();
    const {signal}=request;
    const id=node+'/'+primitive;
    if(key!==id){
      const read=await (source??=transferSource(file));
      signal.throwIfAborted();
      const geometry=await read(node,primitive,signal);
      if(signal.aborted){geometry.dispose();signal.throwIfAborted();}
      target.geometry.dispose();target.geometry=geometry;key=id;
    }
    const {index,attributes:{position}}=target.geometry;
    if(!Number.isSafeInteger(face)||face<0||3*face+2>=(index??position).count)throw Error('检查记录与新模型不一致');
    const points=[0,1,2].map(k=>new T.Vector3().fromBufferAttribute(position,index?index.getX(face*3+k):face*3+k));
    center.copy(points[0]).add(points[1]).add(points[2]).multiplyScalar(1/3);
    marker.geometry.dispose();marker.geometry=new T.BufferGeometry().setFromPoints(points);
    marker.geometry.computeVertexNormals();marker.geometry.computeBoundingSphere();
    target.visible=marker.visible=true;
    fit(false);
  },dispose(){
    request?.abort();observer.disconnect();controls.dispose();
    for(const mesh of [target,marker]){mesh.geometry.dispose();mesh.material.dispose();}
    renderer.dispose();renderer.forceContextLoss();canvas.remove();pin.remove();
  }};
}
