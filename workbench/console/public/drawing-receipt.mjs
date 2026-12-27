// Probe only the first part of the stack before opting into block reuse.
export function denseDrawing(images){
  if(!images||typeof images!=='object')return false;
  let chars=0,visited=0;
  for(const doc of Object.values(images)){
    if(!Array.isArray(doc?.layers))continue;
    for(const layer of doc.layers){
      for(const strokes of [layer?.strokes,layer?.maskStrokes]){
        if(!Array.isArray(strokes))continue;
        for(const stroke of strokes){
          // A long stack of tiny vector marks is better left to V8.
          if(++visited>1024)return false;
          if(typeof stroke?.strokeBlock==='string')chars+=stroke.strokeBlock.length;
          if(chars>=256*1024)return true;
        }
      }
    }
  }
  return false;
}

const fields=['strokes','maskStrokes'];

// Only the compressed string is retained. All other fields, including the
// stroke request ledger, masks and new checkpoints, come from the server.
export function drawingReceipt(before,after,digest){
  if(after.id!==before.id||after.revision!==before.revision+1)return;
  const images={...after.paint.imageDocuments};
  let saved=0;
  for(const [id,image] of Object.entries(images)){
    const prior=before.paint.imageDocuments?.[id]?.layers;
    if(!prior)continue;
    const byId=new Map(prior.map(layer=>[layer.id,layer]));
    const layers=image.layers.map(layer=>{
      let result=layer;
      for(const field of fields){
        const list=layer[field],old=byId.get(layer.id)?.[field];
        if(!list?.length||!old?.length)continue;
        let copy;
        for(const [i,stroke] of list.entries()){
          const bytes=stroke.strokeBlock;
          if(typeof bytes!=='string'||bytes.length<4096||old[i]?.strokeBlock!==bytes)continue;
          saved+=bytes.length;
          copy??=list.slice();
          copy[i]={...stroke,strokeBlock:{sha256:digest(bytes,stroke,old[i])}};
        }
        if(copy)result={...result,[field]:copy};
      }
      return result;
    });
    images[id]={...image,layers};
  }
  if(saved<65536)return;
  return {retainedDrawing:{...after,paint:{...after.paint,imageDocuments:images}}};
}

// Cache only on installed stroke objects. A stale tab, changed payload or
// missing WebCrypto must reload the already committed project in full.
const checked=new WeakMap();
// Used only as input to the thumbnail cache key, never as paint data.
// Full (including newly opened or stale) blocks still work without a receipt.
export function thumbnailIdentity(layer){
  let result=layer;
  for(const field of fields){
    const strokes=layer[field];
    if(!Array.isArray(strokes))continue;
    let copy;
    for(const [i,stroke] of strokes.entries()){
      const hit=checked.get(stroke);
      if(!hit||hit.text!==stroke.strokeBlock)continue;
      copy??=strokes.slice();
      copy[i]={...stroke,strokeBlock:{sha256:hit.sha256}};
    }
    if(copy)result={...result,[field]:copy};
  }
  return result;
}

async function fingerprint(stroke){
  const text=stroke?.strokeBlock;
  if(typeof text!=='string')return;
  const hit=checked.get(stroke);
  if(hit?.text===text)return hit;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  const sha256=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  return {text,sha256};
}

export async function mergeDrawingReceipt(before,reply){
  const doc=reply.retainedDrawing;
  if(doc?.id!==before.id||doc.revision!==before.revision+1)return;
  try{
    for(const [id,image] of Object.entries(doc.paint.imageDocuments)){
      const prior=before.paint.imageDocuments?.[id]?.layers??[];
      const byId=new Map(prior.map(layer=>[layer.id,layer]));
      for(const layer of image.layers)for(const field of fields){
        const list=layer[field];
        if(!list?.length)continue;
        for(const [i,stroke] of list.entries()){
          const marker=stroke.strokeBlock;
          if(marker===undefined||typeof marker==='string')continue;
          const match=await fingerprint(byId.get(layer.id)?.[field]?.[i]);
          if(!match||match.sha256!==marker?.sha256)return;
          stroke.strokeBlock=match.text;
          checked.set(stroke,match);
        }
      }
    }
    return doc;
  }catch{return;}
}
