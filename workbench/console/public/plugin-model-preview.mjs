import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

// A detached render, without borrowing the editable viewport's scene or controls.
export async function previewModel(element,url,signal,wireframe=null){
  const res=await fetch(url,{signal,cache:'no-store'});
  if(!res.ok)throw Error('无法读取模型预览');
  const manager=new T.LoadingManager();
  manager.setURLModifier(url=>{
    if(!url.startsWith('blob:'))throw Error('预览只接受内嵌资源');
    return url;
  });
  const bytes=await res.arrayBuffer();
  signal.throwIfAborted();
  const {scene}=await new GLTFLoader(manager).parseAsync(bytes,'');
  const canvas=document.createElement('canvas');
  canvas.setAttribute('aria-label','模型预览，可拖动旋转');
  const materials=new Set(),geometries=new Set();
  scene.traverse(o=>{
    if(o.geometry)geometries.add(o.geometry);
    if(o.material)for(const m of [o.material].flat())materials.add(m);
    if(o.isLight)o.visible=false;
  });
  let renderer,controls,observer;
  const dispose=()=>{
    observer?.disconnect();controls?.dispose();
    for(const g of geometries)g.dispose();
    for(const m of materials){
      for(const value of Object.values(m))if(value?.isTexture){value.dispose();value.source?.data?.close?.();}
      m.dispose();
    }
    renderer?.dispose();renderer?.forceContextLoss();canvas.remove();
  };
  try{
    signal.throwIfAborted();
    if(wireframe){
      const shell=(await new GLTFLoader(manager).parseAsync(await wireframe.arrayBuffer(),'')).scene;
      const wire=new T.MeshBasicMaterial({color:0x67d4ff,wireframe:true,transparent:true,opacity:.68});
      materials.add(wire);
      shell.traverse(o=>{
        if(o.geometry)geometries.add(o.geometry);
        if(o.material)for(const m of [o.material].flat())materials.add(m);
        if(o.isMesh)o.material=wire;
        else if(o.isLight)o.visible=false;
      });
      scene.add(shell);
      signal.throwIfAborted();
    }
    const sphere=new T.Box3().setFromObject(scene).getBoundingSphere(new T.Sphere());
    if(!(sphere.radius>0)||!Number.isFinite(sphere.radius))throw Error('无有效几何数据');
    const camera=new T.PerspectiveCamera(34,1,sphere.radius/100,sphere.radius*100);
    camera.position.copy(sphere.center).add(new T.Vector3(0.8,1.1,1).normalize().multiplyScalar(sphere.radius*4));
    const key=new T.DirectionalLight(0xffffff,2);
    key.position.set(4,5,2);
    scene.add(key,new T.HemisphereLight(0xf8fbff,0x9799a2,1.8));
    renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    controls=new OrbitControls(camera,canvas);
    controls.target.copy(sphere.center);
    controls.minDistance=sphere.radius*0.04;controls.maxDistance=sphere.radius*50;
    controls.update();
    const render=()=>renderer.render(scene,camera);
    const resize=()=>{
      const w=element.clientWidth,h=element.clientHeight;
      if(!w||!h)return;
      camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);render();
    };
    controls.addEventListener('change',render);
    observer=new ResizeObserver(resize);observer.observe(element);
    element.replaceChildren(canvas);resize();
    signal.addEventListener('abort',dispose,{once:true});
  }catch(e){dispose();throw e;}
}
