// SPDX-License-Identifier: GPL-3.0-only
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {OBJLoader} from 'three/addons/loaders/OBJLoader.js';
import {element,field} from './surface-addon.mjs';
import {vehicleMaps} from './wt-delivery-plan.mjs';
import {readEntries,checkPlane} from './wt-fleet-files.mjs';

// Read names only. Never fetch a material path from an imported OBJ/MTL.
function materials(mtl,maps){
  const slots=new Map();
  let id;
  const rules=maps.map(m=>({...m,key:m.from.replace(/\*$/,'').toLowerCase()})).sort((a,b)=>b.key.length-a.key.length);
  for(const line of mtl.split(/\r?\n/)){
    if(/^newmtl\s/.test(line))id=line.slice(7).trim();
    if(!id||!/^map_Kd\s/i.test(line))continue;
    const stem=line.slice(7).trim().split(/[/\\]/).pop().replace(/\.\w+$/,'').toLowerCase();
    const rule=rules.find(m=>stem===m.key||m.from.endsWith('*')&&stem.startsWith(m.key+'_'));
    slots.set(id,{slot:rule?.key??stem,file:rule?.to});
  }
  return slots;
}
function analyse(bytes,maps){
  const {obj,mtl}=JSON.parse(new TextDecoder().decode(bytes));
  const names=materials(mtl,maps);
  const root=new OBJLoader().parse(obj);
  const slots=new Map();
  root.traverse(mesh=>{
    if(!mesh.isMesh)return;
    const {geometry:g}=mesh,uv=g.attributes.uv;
    const groups=g.groups.length?g.groups:[{start:0,count:g.attributes.position.count,materialIndex:0}];
    for(const group of groups){
      const mat=[mesh.material].flat()[group.materialIndex];
      const {slot,file}=names.get(mat.name)??{slot:mat.name||'未分配'};
      if(!slots.has(slot))slots.set(slot,{keys:new Set(),file,total:0});
      const data=slots.get(slot);
      mat.userData={slot,file};
      mat.side=T.DoubleSide;
      if(!uv)continue;
      for(let i=group.start;i<group.start+group.count;i+=3){
        // Ignore winding, vertex order and OBJ indices. Do not weld or unwrap.
        const point=j=>Math.round(uv.getX(j)*1e6)+','+Math.round(uv.getY(j)*1e6);
        data.keys.add([point(i),point(i+1),point(i+2)].sort().join('/'));
        data.total++;
      }
    }
  });
  const box=new T.Box3().setFromObject(root),sphere=box.getBoundingSphere(new T.Sphere());
  if(!(sphere.radius>0)||!Number.isFinite(sphere.radius)||!slots.size)throw Error('参考模型缺少有效网格');
  root.position.sub(sphere.center);
  if(box.max.z-box.min.z<Math.min(box.max.x-box.min.x,box.max.y-box.min.y))root.rotation.x=-Math.PI/2;
  const wrapper=new T.Group();
  wrapper.scale.setScalar(1/sphere.radius);wrapper.add(root);
  return {root:wrapper,slots};
}

function mapTexture(bytes){
  const [w,h]=checkPlane(bytes),rgba=bytes.slice(128,128+w*h*4);
  for(let i=0;i<rgba.length;i+=4){
    const b=rgba[i];rgba[i]=rgba[i+2];rgba[i+2]=b;rgba[i+3]=255;
  }
  const tex=new T.DataTexture(rgba,w,h);
  tex.colorSpace=T.SRGBColorSpace;tex.flipY=true;
  tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.generateMipmaps=true;
  tex.magFilter=T.LinearFilter;tex.minFilter=T.LinearMipmapLinearFilter;tex.anisotropy=4;
  tex.needsUpdate=true;
  return tex;
}

export async function previewFleet(parent,preset,files,base,index,result,previous){
  const fleet=preset.skin.fleet;
  const cars=[{id:base.name,model:fleet.model,maps:base.maps},...fleet.vehicles.map(v=>({...v,maps:vehicleMaps(v.template).entries}))];
  const wanted=new Set(cars.flatMap(v=>v.maps.map(m=>m.to)));
  const planes=result?await readEntries(result,n=>wanted.has(n)&&!/_n(_dmg)?\.dds$/i.test(n)):{};
  if(!parent.isConnected)return;
  const textures=new Map(),cache=new Map();
  function model(i){
    const car=cars[i];
    if(!cache.has(i))cache.set(i,analyse(files[car.model+'.model'],car.maps));
    return cache.get(i);
  }
  const dialog=element(parent,'dialog','','extension-dialog wt-fleet');
  const bar=element(dialog,'div','','wt-toolbar');
  const select=field(bar,'车型',cars[index].id,cars.map(v=>v.id));
  cars.forEach((car,i)=>select.options[i].disabled=!car.model);
  const close=element(bar,'button','关闭');
  const host=element(dialog,'div','','wt-scene');
  const foot=element(dialog,'div','','wt-toolbar');
  const parts=field(foot,'部件','',[]),solo=field(foot,'仅看此部件',false,'checkbox');
  const note=element(dialog,'pre');
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true});
  host.append(renderer.domElement);
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(35,1,.002,80);
  const controls=new OrbitControls(camera,renderer.domElement);
  camera.position.copy(previous?.camera??new T.Vector3(1.8,1.35,2.6));
  controls.target.copy(previous?.target??new T.Vector3());
  controls.update();
  const light=new T.DirectionalLight(0xffffff,1.7);
  light.position.set(3,5,2);
  scene.add(light,new T.HemisphereLight(0xffffff,0xb0bdd2,1.9));
  const render=()=>renderer.render(scene,camera);
  controls.addEventListener('change',render);
  const observer=new ResizeObserver(()=>{
    const {clientWidth:w,clientHeight:h}=host;
    if(!w||!h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();render();
  });
  observer.observe(host);
  let current;
  function highlight(){
    const key=parts.value,selected=current.slots.get(key);
    current.root.traverse(o=>{
      if(!o.isMesh)return;
      for(const m of [o.material].flat()){
        const {slot,file}=m.userData;
        m.visible=!key||!solo.checked||slot===key;
        m.color.set(file?0xffffff:0x65707c);
        if(file&&planes[file]&&!textures.has(file)&&new DataView(planes[file].buffer,planes[file].byteOffset).getUint32(80,true)===65)
          textures.set(file,mapTexture(planes[file]));
        m.map=textures.get(file)??null;
        if(!m.map&&file)m.color.set(0xadbcd0);
        m.emissive?.set(key&&slot===key&&!solo.checked?0x96531e:0);
        m.needsUpdate=true;
      }
    });
    let info='选择部件高亮定位 · 灰色为未加载贴图 · 仅核对构图与 UV，材质以游戏为准';
    if(selected){
      const {keys,total,file}=selected;
      const baseline=cars[0].model?model(0).slots.get(key)?.keys:null;
      let extra=0;
      if(baseline)for(const k of keys)if(!baseline.has(k))extra++;
      info=(file??'未映射')+' · '+total+' 个 UV 三角形 · 重复 '+(total-keys.size)+
        (baseline?' · 相对主车新增 '+extra+' 组':' · 主车无对照');
    }
    note.textContent=(result?'':'导出后可查看无损颜色贴图。')+info;
    render();
  }
  function show(){
    const key=parts.value;
    const next=model(select.selectedIndex);
    if(current)scene.remove(current.root);
    current=next;scene.add(current.root);
    parts.replaceChildren(new Option('全部',''));
    for(const name of current.slots.keys())parts.add(new Option(name,name));
    parts.value=current.slots.has(key)?key:'';
    highlight();
  }
  select.onchange=()=>{try{show();}catch(e){note.textContent=e.message;}};
  parts.onchange=solo.onchange=highlight;
  close.onclick=()=>dialog.close();
  try{
    dialog.showModal();show();
    await new Promise(resolve=>dialog.onclose=resolve);
    return {camera:camera.position.clone(),target:controls.target.clone()};
  }finally{
    observer.disconnect();controls.dispose();
    for(const {root} of cache.values())root.traverse(o=>{
      o.geometry?.dispose();
      if(o.material)for(const m of [o.material].flat())m.dispose();
    });
    for(const t of textures.values())t.dispose();
    renderer.dispose();renderer.forceContextLoss();dialog.remove();
  }
}
