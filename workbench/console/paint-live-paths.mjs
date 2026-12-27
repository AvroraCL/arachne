import {createHash} from 'node:crypto';
import {denseDrawing} from './public/drawing-receipt.mjs';

// One serial native drawing queue. A digest can shorten a repeated request,
// never authorize a source path or replace content in a user's project.
export function createPreviewPaths(){
  const fingerprints=new WeakMap();
  let known=new Set(),blocked=new Set(),pending,unsupported=false,noMasks=false;
  function fingerprint(stroke,text){
    const prior=fingerprints.get(stroke);
    if(prior?.text===text)return prior.sha256;
    const sha256=createHash('sha256').update(text).digest('hex');
    fingerprints.set(stroke,{text,sha256});
    return sha256;
  }
  function prepare(config){
    if(!config.tileCacheBytes){
      known.clear();
      blocked.clear();
      return config;
    }
    const {input,command}=config,images=input?.paint?.imageDocuments;
    if(unsupported||command!=='image-preview'||input.embeddedDocuments||!denseDrawing(images))return config;
    const id=input.imageDocumentId,image=images[id];
    if(!image||Object.keys(images).length!==1)return config;
    let layers,saved=0,hasMasks=false;
    const next=new Set(),links=new Set();
    for(const [i,layer] of image.layers.entries()){
      for(const field of ['strokes','maskStrokes']){
        const list=layer[field],mask=field==='maskStrokes';
        if(!Array.isArray(list))continue;
        let copy;
        for(const [j,stroke] of list.entries()){
          const text=stroke?.strokeBlock;
          if(text===undefined)continue;
          // Never forward a project-supplied reference alongside internal ones.
          if(typeof text!=='string')return config;
          if(text.length<4096||next.size>=256||(mask?noMasks:layer.kind!=='pixel'))continue;
          const sha256=fingerprint(stroke,text);
          const key=field+':'+stroke.count+':'+!!stroke.inverted+':'+sha256;
          next.add(key);
          if(!known.has(key)||blocked.has(key))continue;
          links.add(key);
          saved+=text.length;
          copy??=list.slice();
          copy[j]={...stroke,strokeBlock:{sha256}};
        }
        if(copy){
          layers??=image.layers.slice();
          layers[i]={...layers[i],[field]:copy};
          hasMasks||=mask;
        }
      }
    }
    known=next;
    if(saved<65536)return config;
    pending={config,links};
    const paint={...input.paint,imageDocuments:{[id]:{...image,layers}}};
    return {...config,command:hasMasks?'image-preview-mask-paths':'image-preview-paths',input:{...input,paint}};
  }
  function reply(message){
    const active=pending;
    pending=undefined;
    if(!active||!message)return;
    if(message==='ARACHNE_NEED_BRUSH_PATHS')blocked=active.links;
    else if(message.includes('unknown variant `image-preview-mask-paths`'))noMasks=true;
    else if(message.includes('unknown variant `image-preview-paths`'))unsupported=true;
    else return;
    // Old tools or an evicted path get the original complete checked input.
    // Callers keep a single deadline and cannot recursively retry.
    return active.config;
  }
  return {prepare,reply};
}
