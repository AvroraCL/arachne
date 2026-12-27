import {createHash} from 'node:crypto';
import {denseDrawing} from './public/drawing-receipt.mjs';

// One serial native drawing queue. A digest can shorten a repeated request,
// never authorize a source path or replace content in a user's project.
export function createPreviewPaths(){
  const fingerprints=new WeakMap();
  let known=new Set(),blocked=new Set(),pending,unsupported=false;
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
    let layers,saved=0;
    const next=new Set(),links=new Set();
    for(const [i,layer] of image.layers.entries()){
      if(!Array.isArray(layer.strokes))continue;
      let strokes;
      for(const [j,stroke] of layer.strokes.entries()){
        const text=stroke?.strokeBlock;
        if(text===undefined)continue;
        // Never forward a project-supplied reference alongside internal ones.
        if(typeof text!=='string')return config;
        if(text.length<4096||layer.kind!=='pixel'||next.size>=256)continue;
        const sha256=fingerprint(stroke,text);
        next.add(sha256);
        if(!known.has(sha256)||blocked.has(sha256))continue;
        links.add(sha256);
        saved+=text.length;
        strokes??=layer.strokes.slice();
        strokes[j]={...stroke,strokeBlock:{sha256}};
      }
      if(strokes){
        layers??=image.layers.slice();
        layers[i]={...layer,strokes};
      }
    }
    known=next;
    if(saved<65536)return config;
    pending={config,links};
    const paint={...input.paint,imageDocuments:{[id]:{...image,layers}}};
    return {...config,command:'image-preview-paths',input:{...input,paint}};
  }
  function reply(message){
    const active=pending;
    pending=undefined;
    if(!active||!message)return;
    if(message==='ARACHNE_NEED_BRUSH_PATHS')blocked=active.links;
    else if(message.includes('unknown variant `image-preview-paths`'))unsupported=true;
    else return;
    // Old tools or an evicted path get the original complete checked input.
    // Callers keep a single deadline and cannot recursively retry.
    return active.config;
  }
  return {prepare,reply};
}
