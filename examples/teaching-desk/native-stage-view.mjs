// Browser-only entry: use the real Arachne preview viewport and its compositor,
// with real stage GLBs. No desktop screen capture or invented geometry.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createViewport} from '/viewport3d.mjs';

let host,view,errors=[],active=false;
// A label is evidence of a ray-hit on the actual selected surface, not a
// projected centroid. A hidden/offscreen target deliberately has no anchor.
// Coordinates use the original captured viewport, top-left origin, in [0,1].
export function visibleSelectionAnchor(root,target,camera,width,height,clipRange={}) {
  if(!target||!camera||width<2||height<2)return null;
  const aspect=width/height,near=clipRange.near??.001,far=clipRange.far??100;
  if(!Number.isFinite(near)||!Number.isFinite(far)||near<0||far<=near)return null;
  let c;
  if(camera.projection==='orthographic'){
    const h=camera.orthoHeight/2,w=h*aspect;
    c=new THREE.OrthographicCamera(-w,w,h,-h,near,far);
  }else if(camera.projection==='perspective'){
    c=new THREE.PerspectiveCamera(camera.fov,aspect,near,far);
  }else return null;
  c.position.fromArray(camera.eye);c.up.fromArray(camera.up);
  c.lookAt(new THREE.Vector3(...camera.target));c.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const visible=[],selected=new Set();
  const under=(o,parent)=>{for(let p=o;p;p=p.parent)if(p===parent)return true;return false;};
  // Traversing visible ancestors prevents an invisible mesh/group from either
  // supplying a false anchor or occluding a legitimately visible selection.
  root.traverseVisible(o=>{
    if(!o.isMesh)return;
    visible.push(o);
    if(under(o,target)&&!o.isSkinnedMesh&&!o.isInstancedMesh&&o.geometry?.attributes?.position)selected.add(o);
  });
  if(!selected.size)return null;
  const ray=new THREE.Raycaster(),candidates=[];
  for(const mesh of selected){
    const geometry=mesh.geometry,p=geometry.attributes.position,ix=geometry.index;
    const count=Math.floor((ix?.count??p.count)/3);
    // Same bounded triangle-surface sampling as the arcade director. A miss
    // is a suppressed label, never fabricated geometry or a noisy fallback.
    const step=Math.max(1,Math.ceil(count/60));
    for(let i=0;i<count;i+=step){
      const at=j=>new THREE.Vector3().fromBufferAttribute(p,ix?ix.getX(j):j);
      const a=at(i*3),b=at(i*3+1),d=at(i*3+2);
      const w=a.add(b).add(d).multiplyScalar(1/3).applyMatrix4(mesh.matrixWorld);
      const q=w.clone().project(c);
      if(![q.x,q.y,q.z].every(Number.isFinite)||Math.abs(q.x)>1||Math.abs(q.y)>1||Math.abs(q.z)>1)continue;
      const xy=[(q.x+1)/2,(1-q.y)/2];
      // Avoid attaching to the padded header/footer or clipping a label at
      // the source border. Suppressing a label is safer than inventing a point.
      if(xy[0]<.01||xy[0]>.99||xy[1]<.07||xy[1]>.93)continue;
      ray.setFromCamera(new THREE.Vector2(q.x,q.y),c);
      const hit=ray.intersectObjects(visible,false)[0];
      const dm=hit?.object.material,material=Array.isArray(dm)?dm[hit.face?.materialIndex??0]:dm;
      // Alpha-tested or blended fragments are not established by the ray
      // alone. Fail closed for these surfaces until there is a pixel proof.
      if(hit&&selected.has(hit.object)&&material?.visible!==false&&material?.opacity>0&&
        !material?.transparent&&!(material?.alphaTest>0)&&hit.point.distanceTo(w)<1e-5)
        candidates.push(xy);
    }
  }
  return candidates.sort((a,b)=>b[0]-a[0]||a[1]-b[1])[0]??null;
}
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
    const anchor=hero||!selected?null:visibleSelectionAnchor(root,target,actual,host.clientWidth,host.clientHeight,view.getState().clipping);
    return {png,meshes,triangles,camera:actual,selected,outline:host.dataset.outlinedObjects,
      selectionAnchors:{active:anchor,source:null},activeLabel:anchor?selected:null};
  }finally{active=false;}
}
export function close(){view?.dispose();host?.remove();view=null;host=null;}
