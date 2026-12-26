// Isolated Arachne native preview for actual saved .glb states. Display styling
// only; no mesh edits, node creation, invented keyboard events or geometry morphs.
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createViewport} from '/viewport3d.mjs';
let view,host,root,errors=[],W,H,camFor,activeSet,sourceSet,meshList=[];
const mint='#9bf1dd',lilac='#d2c2fc';
export function open(w,h){
  W=w;H=h;host=document.createElement('div');host.style.cssText='position:absolute;inset:0;width:'+w+'px;height:'+h+'px;overflow:hidden';
  document.body.style.margin='0';document.body.append(host);
  view=createViewport({host,localUI:true,previewOnly:true,clipRange:{near:.005,far:100},onStatus(message,kind){if(kind==='error')errors.push(message);}});
}
function nativeName(o){for(let p=o;p&&p!==root;p=p.parent)if(p.userData.arcadeNativeName)return p.userData.arcadeNativeName;return null;}
function role(o){const n=nativeName(o);return activeSet.has(n)?'active':sourceSet.has(n)?'source':'rest';}
export async function load(url,active=[],source=[],hero=false){
  errors=[];activeSet=new Set(active);sourceSet=new Set(source);meshList=[];
  const g=await new GLTFLoader().loadAsync(url);root=g.scene;
  const originalNames=g.parser.json.nodes.map(n=>n.name??'');const found=new Set();
  for(const [o,a] of g.parser.associations){if(o.isObject3D&&Number.isInteger(a.nodes)){const n=originalNames[a.nodes];if(n){o.userData.arcadeNativeName=n;found.add(n);}}}
  // Strictly fail rather than quietly label a different node.
  for(const n of [...activeSet,...sourceSet])if(!found.has(n))throw Error('unresolved native object: '+n);
  root.traverse(o=>{if(o.isMesh)meshList.push(o)});
  let triangles=0;for(const mesh of meshList){
    const geometry=mesh.geometry;triangles+=(geometry.index?.count??geometry.attributes.position.count)/3;
    if(hero)continue;
    const r=role(mesh);const old=mesh.material,materials=Array.isArray(old)?old:[old];
    // Preserve the underlying asset; tint only working-mode display materials.
    const next=materials.map(m=>{const n=m.clone();if(n.color){if(r==='rest')n.color.multiplyScalar(.65);else n.color.lerp(new THREE.Color(r==='active'?mint:lilac),.24)}return n});
    mesh.material=Array.isArray(old)?next:next[0];
    if(r!=='rest'){
      const line=new THREE.LineSegments(new THREE.EdgesGeometry(geometry,30),new THREE.LineBasicMaterial({color:r==='active'?mint:lilac,transparent:true,opacity:.92,toneMapped:false,depthTest:true}));
      // Hide line helpers from the native mesh counter and raycast candidates.
      mesh.add(line);
    }
  }
  root.updateMatrixWorld(true);
  const bounds=new THREE.Box3().setFromObject(root);
  if(!Number.isFinite(bounds.min.x))throw Error('invalid model bounds');
  view.showPreviewModel(root,{preserveView:false});view.setEnvironment({background:'transparent',ground:false,grid:false});view.setOverlays(false);
  return {meshes:meshList.length,triangles,names:[...found],bounds:{min:bounds.min.toArray(),max:bounds.max.toArray()}};
}
export function cameraFor(bounds,angle=.53,hero=false){
  const b=new THREE.Box3(new THREE.Vector3(...bounds.min),new THREE.Vector3(...bounds.max));const c=b.getCenter(new THREE.Vector3()),s=b.getSize(new THREE.Vector3());
  const d=Math.max(s.length(),.1),eye=c.clone().add(new THREE.Vector3(Math.sin(angle)*d*1.75,d*.51,Math.cos(angle)*d*1.75));
  const direction=eye.clone().sub(c).normalize(),right=new THREE.Vector3(0,1,0).cross(direction).normalize();
  // Same camera transform across the before / after commit; push model right
  // into the unobstructed stage. Hero gets the entire canvas.
  if(!hero){const shift=right.multiplyScalar(d*.13);c.sub(shift);eye.sub(shift);}
  return {eye:eye.toArray(),target:c.toArray(),up:[0,1,0],projection:'orthographic',orthoHeight:Math.max(s.y*1.23,d*.92,.12),fov:38,ground:bounds.min[1]};
}
function project(v,c){const p=v.clone().project(c);return [(p.x+1)*W/2,(1-p.y)*H/2,p.z]}
function findAnchor(name,c){
  if(!name)return null;
  const target=meshList.filter(m=>nativeName(m)===name);if(!target.length)return null;
  const ray=new THREE.Raycaster(),candidates=[];
  for(const m of target){
    const p=m.geometry.attributes.position,ix=m.geometry.index,t=(ix?.count??p.count)/3,step=Math.max(1,Math.ceil(t/60));
    for(let i=0;i<t;i+=step){
      const a=new THREE.Vector3().fromBufferAttribute(p,ix?ix.getX(i*3):i*3),b=new THREE.Vector3().fromBufferAttribute(p,ix?ix.getX(i*3+1):i*3+1),d=new THREE.Vector3().fromBufferAttribute(p,ix?ix.getX(i*3+2):i*3+2);
      const w=a.add(b).add(d).multiplyScalar(1/3).applyMatrix4(m.matrixWorld),q=project(w,c);
      if(q[0]<0||q[0]>W||q[1]<70||q[1]>H-70)continue;
      ray.setFromCamera(new THREE.Vector2(2*q[0]/W-1,1-2*q[1]/H),c);
      const hit=ray.intersectObjects(meshList,false)[0];
      if(hit&&nativeName(hit.object)===name&&hit.point.distanceTo(w)<1e-5)candidates.push(q);
    }
  }
  return candidates.sort((a,b)=>b[0]-a[0]||a[1]-b[1])[0]?.slice(0,2)??null;
}
export function capture(camera,{hero=false,guiMatrices=null}={}){
  if(guiMatrices){
    root.matrixAutoUpdate=false;root.matrix.identity();
    for(const row of guiMatrices)root.matrix.premultiply(new THREE.Matrix4().fromArray(row));
    root.matrixWorldNeedsUpdate=true;root.updateMatrixWorld(true);
  }else if(root&&!root.matrixAutoUpdate){
    root.matrix.identity();root.matrixAutoUpdate=true;root.updateMatrixWorld(true);
  }
  view.applyCamera(camera);const png=view.capture();
  if(errors.length||host.dataset.state!=='ready')throw Error(errors.join('; ')||'viewport not ready');
  const c=view.readCamera(),h=c.orthoHeight/2,w=h*W/H,cam=new THREE.OrthographicCamera(-w,w,h,-h,.005,100);
  cam.position.fromArray(c.eye);cam.up.fromArray(c.up);cam.lookAt(new THREE.Vector3(...c.target));cam.updateMatrixWorld(true);
  const anchors={active:hero?null:findAnchor([...activeSet][0],cam),source:hero?null:findAnchor([...sourceSet][0],cam)};
  // Real selected object bounds, in the same projection that produced the anchor.
  const selectedName=[...activeSet][0],selectedBounds=new THREE.Box3();
  if(anchors.active)for(const mesh of meshList)if(nativeName(mesh)===selectedName)selectedBounds.union(new THREE.Box3().setFromObject(mesh));
  let activeRect=null,activeBounds=null;
  if(!selectedBounds.isEmpty()){
    activeBounds={min:selectedBounds.min.toArray(),max:selectedBounds.max.toArray()};
    const points=[];for(const x of [selectedBounds.min.x,selectedBounds.max.x])for(const y of [selectedBounds.min.y,selectedBounds.max.y])for(const z of [selectedBounds.min.z,selectedBounds.max.z])points.push(project(new THREE.Vector3(x,y,z),cam));
    activeRect=[Math.min(...points.map(p=>p[0])),Math.min(...points.map(p=>p[1])),Math.max(...points.map(p=>p[0])),Math.max(...points.map(p=>p[1]))];
  }

  const grid=[],g=camera.ground??0,span=Math.max(3,Math.ceil(c.orthoHeight*2)),step=c.orthoHeight>2.5?.25:.1;
  for(let v=-span;v<=span+.0001;v+=step){
    const a=project(new THREE.Vector3(v,g,-span),cam),b=project(new THREE.Vector3(v,g,span),cam),d=project(new THREE.Vector3(-span,g,v),cam),e=project(new THREE.Vector3(span,g,v),cam);
    grid.push([a[0],a[1],b[0],b[1]],[d[0],d[1],e[0],e[1]]);
  }
  return {png,anchors,grid,camera:c,activeBounds,activeRect,selectedName};
}
export function close(){view?.dispose();view=null;host?.remove();}
