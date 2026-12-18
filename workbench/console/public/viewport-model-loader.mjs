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
  let users=0,entry=null,frames=new WeakMap();
  function connect(signal){
    users++;
    signal.addEventListener('abort',()=>{
      users--;
      // Workspace replacement mounts its new editors in the same task.
      queueMicrotask(()=>{if(!users){entry=null;frames=new WeakMap();}});
    },{once:true});
  }
  async function load(loader,{projectId,modelUrl,modelSha256}){
    if(!projectId||!/^[a-f0-9]{64}$/.test(modelSha256)){
      entry=null;
      return loader.loadAsync(modelUrl);
    }
    const key=JSON.stringify([projectId,modelUrl,modelSha256]);
    if(entry?.key===key&&entry.template)return copyScene(entry.template);
    const record=entry={key};
    const decoded=await loader.loadAsync(modelUrl);
    if(entry===record&&reusableScene(decoded))record.template=copyScene(decoded);
    return decoded;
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
  return {connect,load,reduced};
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
