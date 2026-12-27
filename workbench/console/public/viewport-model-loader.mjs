import {LoadingManager,TextureLoader} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

// Keep one pristine static scene while moving between viewport workspaces.
// Decoded image pixels are shared. Geometry, materials and texture settings
// belong to each editor, including when two viewports are open side by side.
function reusableScene({scene,parser:{json},animations}){
  if(json.materials?.some(m=>m.extras?.arachneToon)||animations?.length||json.skins?.length||json.buffers?.some(b=>b.uri!==undefined)||
    json.images?.some(i=>i.uri!==undefined||!Number.isInteger(i.bufferView)))return false;
  const geometries=new Set();
  let bytes=0,supported=true;
  scene.traverse(node=>{
    if(!['Mesh','Group','Object3D'].includes(node.type)||node.isInstancedMesh||node.isSkinnedMesh||
      node.morphTargetInfluences||Array.isArray(node.material))supported=false;
    const g=node.geometry;
    if(!g||geometries.has(g))return;
    geometries.add(g);
    for(const a of [...Object.values(g.attributes),g.index]){
      if(a)bytes+=(a.isInterleavedBufferAttribute?a.data.array:a.array).byteLength;
    }
  });
  return supported&&bytes<=64*1024**2;
}

function copyScene({scene,parser}){
  const copies=new Map(),associations=new Map();
  function copyResource(resource){
    if(copies.has(resource))return copies.get(resource);
    const copy=resource.clone();
    copies.set(resource,copy);
    if(resource.isMaterial){
      for(const [key,value] of Object.entries(resource))if(value?.isTexture)copy[key]=copyResource(value);
    }
    if(resource.isBufferGeometry)copy.userData=structuredClone(resource.userData);
    return copy;
  }
  function copyNode(node){
    const copy=node.clone(false);
    if(node.geometry)copy.geometry=copyResource(node.geometry);
    if(node.material)copy.material=copyResource(node.material);
    const ref=parser.associations.get(node);
    if(ref)associations.set(copy,{...ref});
    for(const child of node.children)copy.add(copyNode(child));
    return copy;
  }
  // Do not retain the loader's binary container, dependency promises or GPU state.
  return {scene:copyNode(scene),parser:{json:parser.json,associations}};
}

export function workspaceViewportCache(){
  let users=0,entry=null,frames=new WeakMap(),slots=new WeakMap(),pending=new WeakMap();
  function connect(signal){
    users++;
    signal.addEventListener('abort',()=>{
      users--;
      // Workspace replacement mounts its new editors in the same task.
      queueMicrotask(()=>{
        if(users)return;
        entry=null;frames=new WeakMap();slots=new WeakMap();pending=new WeakMap();
      });
    },{once:true});
  }
  async function load(loader,{projectId,modelUrl,modelSha256}){
    if(!projectId||!/^[a-f0-9]{64}$/.test(modelSha256)){
      entry=null;
      return loader.loadAsync(modelUrl);
    }
    const key=JSON.stringify([projectId,modelUrl,modelSha256]);
    if(entry?.key===key){
      const existing=entry;
      // The owner snapshots the pristine scene before exposing it to any
      // editor. Animated and oversized scenes still need separate loaders.
      if(existing.pending)await existing.pending;
      return existing.template?copyScene(existing.template):loader.loadAsync(modelUrl);
    }
    const record=entry={key};
    try{
      record.pending=loader.loadAsync(modelUrl);
      const decoded=await record.pending;
      if(entry===record&&reusableScene(decoded))record.template=copyScene(decoded);
      return decoded;
    }finally{
      // Do not pin the original parser or a failed promise in the cache.
      delete record.pending;
      if(entry===record&&!record.template)entry=null;
    }
  }
  function reduced(frame,size,compute){
    // Frame identity changes on edits, even if the backing pixel buffer is reused.
    if(!frame||size>1024)return compute();
    const previous=frames.get(frame);
    if(previous?.size===size)return previous.pixels;
    const pixels=compute();
    frames=new WeakMap([[frame,{size,pixels}]]);
    return pixels;
  }
  // Share only the validated, saved CPU pixels. GPU objects and draft
  // buffers are mutable and belong to one WebGL context. A closed editor
  // must never keep a frame alive merely because its document still exists.
  function reusable(slot,r){
    return slot&&r.textureSet&&r.key&&r.size<=512&&!r.operation&&!r.window&&!r.savedWindow&&
      !r.inspectMask&&!r.isolatedLayer;
  }
  function rememberSlot(slot,request,pixels){
    if(!reusable(slot,request)||typeof WeakRef!=='function')return;
    slots.set(slot,{key:request.key,size:request.size,pixels:new WeakRef(pixels)});
  }
  function readSlot(slot,request){
    if(!reusable(slot,request))return;
    const item=slots.get(slot);
    if(item?.key===request.key&&item.size===request.size)return item.pixels.deref();
  }
  // Split views can request the same slot before either has displayed it.
  // Retiring a single view must not abort another view's transfer.
  function loadSlot(slot,request,receive){
    const {signal}=request.controller;
    if(signal.aborted)return Promise.reject(signal.reason);
    if(!reusable(slot,request))return receive(signal);
    const {key,size}=request;
    let task=pending.get(slot);
    if(!task||task.key!==key||task.size!==size){
      const controller=new AbortController();
      task={key,size,controller,readers:0,result:receive(controller.signal,true)};
      pending.set(slot,task);
    }
    task.readers++;
    return new Promise((resolve,reject)=>{
      function finish(done,value){
        signal.removeEventListener('abort',cancel);
        task.readers--;
        if(!task.readers){
          if(pending.get(slot)===task)pending.delete(slot);
          if(signal.aborted)task.controller.abort();
        }
        done(value);
      }
      function cancel(){finish(reject,signal.reason);}
      signal.addEventListener('abort',cancel,{once:true});
      task.result.then(value=>{if(!signal.aborted)finish(resolve,value);},
        error=>{if(!signal.aborted)finish(reject,error);});
    });
  }
  return {connect,load,reduced,readSlot,rememberSlot,loadSlot};
}

// KHR_texture_transform applies scale, rotation and translation in that
// order, as does glb_texture_maps.rs. Three's generic UV matrix instead
// rotates in the opposite direction and scales after rotation. Keep its
// loader's per-use clone and channel selection, and supply the glTF matrix.
// https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_texture_transform
function installTextureTransform(parser){
  const extension=parser.extensions.KHR_texture_transform;
  if(!extension)return;
  const extend=extension.extendTexture;
  if(typeof extend!=='function')throw Error('GLB 贴图变换接口已变化，请检查加载器版本');
  extension.extendTexture=function(texture,transform){
    const map=extend.call(this,texture,transform);
    if(!transform.rotation)return map;
    const {rotation,scale:[u,v]=[1,1],offset:[x,y]=[0,0]}=transform;
    const c=Math.cos(rotation),s=Math.sin(rotation);
    map.matrixAutoUpdate=false;
    map.matrix.set(c*u,-s*v,x, s*u,c*v,y, 0,0,1);
    return map;
  };
}

export function createViewportModelLoader({embeddedOnly=false}={}){
  const manager=embeddedOnly?new LoadingManager().setURLModifier(url=>{
    // GLTFLoader uses temporary object URLs to decode image buffer views.
    if(url.startsWith('blob:'))return url;
    throw Error('External preview data blocked');
  }):undefined;
  const loader=new GLTFLoader(manager);
  loader.register(parser=>({name:'ArachneProjectScene',beforeRoot(){
    const json=parser.json;
    installTextureTransform(parser);
    if(embeddedOnly){
      if(json.buffers?.some(b=>b.uri!==undefined)||
        json.images?.some(i=>i.uri!==undefined||!Number.isInteger(i.bufferView)))
        throw Error('External preview data blocked');
    }
    if(json.scenes?.length>1){
      // Registration uses the default scene. Loading other scenes prunes
      // GLTFLoader's node/primitive associations for the objects we edit.
      json.scenes=[json.scenes[json.scene??0]];
      json.scene=0;
    }
  }}));
  // WebKit ImageBitmap drops RGB at alpha zero, even with premultiplyAlpha:none.
  // Embedded PNGs need their straight color when inspecting a cutout material.
  if(navigator.vendor==='Apple Computer, Inc.')loader.register(parser=>{
    const png=new TextureLoader(parser.options.manager);
    return {name:'ArachneEmbeddedPNG',loadTexture(index){
      const source=parser.json.textures[index].source,image=parser.json.images?.[source];
      if(image?.mimeType==='image/png'&&image.bufferView!==undefined)
        return parser.loadTextureImage(index,source,png);
      return null;
    }};
  });
  return loader;
}
