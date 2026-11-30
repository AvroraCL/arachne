import {modelFingerprint} from './model-binding.mjs';
import {freezeStrokeSurfaces} from './stroke-compaction.mjs';
import {isStrokeBlock} from './public/stroke-blocks.mjs';
import {validateSurfaceBindingsGeometry} from './public/uv-selection-geometry.mjs';

const original='original';
const owns=(map,key)=>Object.hasOwn(map,key);
export const surfaceBindingKey=modeling=>modelFingerprint({modeling})||original;
const spatialStroke=stroke=>stroke.uv!==true&&!stroke.transformUV&&!stroke.clearUV;
const projected=layer=>layer.kind==='decal'&&layer.space!=='uv';

export function validateSurfaceBindings(paint){
  const references=[];
  function reference(item,allowed){
    if(item.surfaceBinding!==undefined)references.push([allowed,item.surfaceBinding]);
  }
  for(const factors of Object.values(paint.sourceMaterials||{}))if(factors.mark)reference(factors.mark,true);
  for(const layer of paint.layers){
    reference(layer,projected(layer));
    for(const field of ['strokes','maskStrokes'])for(const stroke of layer[field]||[]){
      if(isStrokeBlock(stroke)){
        for(const key of stroke.bindings??[])if(key!==undefined)references.push([true,key]);
      }else reference(stroke,spatialStroke(stroke));
    }
  }
  if(references.length||paint.surfaceBindings)validateSurfaceBindingsGeometry(paint.surfaceBindings||{},references);
}

// Geometry changes never change the surface on which existing artwork was
// authored. Re-evaluate its coverage on that surface, then keep it in UV space.
export function pinSurfaceInputs(doc,{reproject=[]}={}){
  const paint=doc.paint;if(!paint)return;
  const current=surfaceBindingKey(doc.modeling),bindings=paint.surfaceBindings||{};
  const used=new Set();
  function pin(item){
    if(item.surfaceBinding===undefined){
      if(!owns(bindings,current))bindings[current]=current===original?null:structuredClone(doc.modeling);
      item.surfaceBinding=current;
    }
    used.add(item.surfaceBinding);
  }
  for(const factors of Object.values(paint.sourceMaterials||{}))if(factors.mark)pin(factors.mark);
  for(const layer of paint.layers){
    if(projected(layer)){
      if(reproject.includes(layer.id))delete layer.surfaceBinding;
      pin(layer);
    }else delete layer.surfaceBinding;
    for(const stroke of [...(layer.strokes||[]),...(layer.maskStrokes||[])]){
      if(isStrokeBlock(stroke)){
        for(const key of stroke.bindings??[])used.add(key);
      }else if(spatialStroke(stroke))pin(stroke);
    }
  }
  if(used.size)paint.surfaceBindings=Object.fromEntries([...used].map(key=>[key,bindings[key]]));
  else delete paint.surfaceBindings;
  validateSurfaceBindings(paint);
}

// The live 'original' key is reusable on the next GLB. Give old projections
// a permanent key before switching source, including stamps in compact blocks.
export function freezeOriginalBinding(paint,sha){
  if(!Object.hasOwn(paint.surfaceBindings||{},original))return;
  const references=[],request=[];
  function collect(item,list,index,mask=false){
    const block=Boolean(list&&isStrokeBlock(item)&&item.bindings?.includes(original));
    if(!block&&item.surfaceBinding===undefined)return;
    references.push({item,list,index});
    request.push(block?{block:item,mask}:{binding:item.surfaceBinding});
  }
  for(const factors of Object.values(paint.sourceMaterials||{}))if(factors.mark)collect(factors.mark);
  for(const layer of paint.layers){
    collect(layer);
    for(const [field,mask] of [['strokes',false],['maskStrokes',true]]){
      const list=layer[field];
      list?.forEach((item,index)=>collect(item,list,index,mask));
    }
  }
  for(const [reference,rebound] of freezeStrokeSurfaces(sha,request)){
    const {item,list,index}=references[reference];
    if(rebound)list[index]=rebound;
    else item.surfaceBinding=sha;
  }
  delete paint.surfaceBindings.original;
  paint.surfaceBindings[sha]=null;
}
