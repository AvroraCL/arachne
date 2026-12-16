import {LoadingManager,TextureLoader} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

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
