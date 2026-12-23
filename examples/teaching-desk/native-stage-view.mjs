// Browser-only entry: use the real Arachne preview viewport and its compositor,
// with real stage GLBs. No desktop screen capture or invented geometry.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createViewport} from '/viewport3d.mjs';

let host,view,errors=[],active=false;
export function open(width,height) {
  if (view) throw Error('viewport already owns the scene');
  errors=[];
  host=document.createElement('div');
  host.style.cssText='position:absolute;left:0;top:0;width:'+width+'px;height:'+height+'px;overflow:hidden';
  document.body.style.cssText='margin:0;background:#35383c'; document.body.append(host);
  view=createViewport({host,localUI:true,previewOnly:true,onStatus(message,kind){
    if(kind==='error')errors.push(message);
  }});
  return true;
}
export async function loadCapture(url,camera,selection,hero=false) {
  if(!view)throw Error('viewport not open'); if(active)throw Error('capture already in progress');active=true;
  try{
    errors=[];
    const root=url?(await new GLTFLoader().loadAsync(url)).scene:new THREE.Group();
    root.updateMatrixWorld(true);
    let meshes=0,triangles=0;
    root.traverse(o=>{
      if(o.isMesh){
        meshes++;
        const g=o.geometry;
        triangles+=(g.index?.count??g.attributes.position.count)/3;
      }
    });
    view.showPreviewModel(root,{preserveView:false});
    view.setEnvironment({background:'solid', backgroundColor:hero?'#17272c':'#35383c',groundColor:hero?'#17272c':'#35383c',ground:hero,grid:!hero});
    view.setOverlays(!hero);
    let selected=null;
    const target=selection&&root.getObjectByName(selection);
    if(target&&target.parent===root){view.selectPreviewObject(target);selected=target.name;}
    else if(target?.isMesh&&target.parent?.parent===root){view.selectPreviewObject([target]);selected=target.name;}
    view.applyCamera(camera);
    // This public API directly renders/copies the native WebGL buffer;
    // no page.screenshot(), request-time sampling, fixed sleeps, or external renderer.
    const png=view.capture();
    if(errors.length||host.dataset.state!=='ready')throw Error(errors.join('; ')||'viewport not ready');
    const actual=view.readCamera();
    if(meshes>0&&!actual.eye.every((v,i)=>Math.abs(v-camera.eye[i])<1e-5))throw Error('camera drift: '+JSON.stringify(actual.eye));
    return {png,meshes,triangles,camera:actual,selected,outline:host.dataset.outlinedObjects};
  }finally{active=false;}
}
export function close(){view?.dispose();host?.remove();view=null;host=null;}
