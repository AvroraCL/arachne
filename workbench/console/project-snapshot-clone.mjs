// A brush checkpoint can contain several MiB of immutable base64. V8's
// structuredClone copies those bytes on every read, edit and undo. Use a
// bounded record walk only for dense JSON drafts. Never share a mutable node.
function denseDrawing(images){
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

const fallback=Symbol('structured clone');
function copyRecords(value,seen,depth){
  if(typeof value==='symbol'||typeof value==='function')throw fallback;
  if(value===null||typeof value!=='object')return value;
  if(seen.has(value))return seen.get(value);
  if(depth>96||seen.size>=16384)throw fallback;
  const array=Array.isArray(value);
  if(array?value.length>16384:Object.getPrototypeOf(value)!==Object.prototype)throw fallback;
  const copy=array?new Array(value.length):{};
  seen.set(value,copy);
  for(const key of Object.keys(value)){
    if(key==='__proto__')throw fallback;
    copy[key]=copyRecords(value[key],seen,depth+1);
  }
  return copy;
}

export function cloneProject(doc){
  const paint=doc?.paint,lighting=paint?.renderLighting,world=lighting?.world;
  if(denseDrawing(paint?.imageDocuments)){
    try{return copyRecords(doc,new Map(),0);}
    catch(error){if(error!==fallback)throw error;}
  }
  if(typeof world?.hdr!=='string')return structuredClone(doc);
  const copy=structuredClone({...doc,paint:{...paint,renderLighting:{...lighting,world:{...world,hdr:null}}}});
  copy.paint.renderLighting.world.hdr=world.hdr;
  return copy;
}
