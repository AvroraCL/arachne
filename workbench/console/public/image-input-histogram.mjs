// Scope samples to the revision, not the full serialized list of brush
// strokes. This also catches canvas changes and edits to linked documents.
import {curveChannels} from './image-adjustments.mjs';
import {imageHistogramPaths} from './uv-selection-geometry.mjs';

const cache=new Map();
const pathBytes=4*256*Float64Array.BYTES_PER_ELEMENT;

export function decodeHistogram(buffer){
  const length=buffer.byteLength;
  if(length!==pathBytes&&length!==pathBytes+8)return null;
  const generated=imageHistogramPaths(length===pathBytes?buffer:buffer.slice(0,pathBytes));
  if(!generated)return null;
  const paths={},inputs={};
  for(const [i,[channel]] of curveChannels.entries()){
    paths[channel]=generated[i];
    if(length===pathBytes)continue;
    const [inputBlack,inputWhite]=new Uint8Array(buffer,pathBytes+i*2,2);
    if(inputWhite>inputBlack)inputs[channel]={inputBlack,inputWhite};
  }
  return {paths,inputs,hasInputs:length!==pathBytes};
}

export function loadHistogram({id,revision,documentId},layerId,levels=false){
  const key=JSON.stringify([id,revision,documentId,layerId,levels]);
  if(cache.has(key))return cache.get(key);
  const request=fetch('/api/projects/'+id+'/paint/image-live',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,documentId,beforeImageLayer:layerId,
      histogram:true,...(levels&&{levelInputs:true})})})
    .then(async response=>response.status===200?decodeHistogram(await response.arrayBuffer()):null)
    .catch(()=>null).then(value=>{
      if(!value&&cache.get(key)===request)cache.delete(key);
      return value;
    });
  cache.set(key,request);
  if(cache.size>8)cache.delete(cache.keys().next().value);
  return request;
}
