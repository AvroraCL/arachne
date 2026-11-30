import {modelFingerprint} from './model-binding.mjs';
import {freezeStrokeSurfaces} from './stroke-compaction.mjs';
import {isStrokeBlock} from './public/stroke-blocks.mjs';
import {processSurfaceBindingsGeometry} from './public/uv-selection-geometry.mjs';

const original='original';
const owns=(map,key)=>Object.hasOwn(map,key);
export const surfaceBindingKey=modeling=>modelFingerprint({modeling})||original;
function surfaceItems(paint,pin=false){
  const nodes=[],items=[];
  function add(node,metadata){
    if(pin)nodes.push(node);
    items.push({...metadata,binding:node.surfaceBinding});
  }
  for(const {mark} of Object.values(paint.sourceMaterials||{}))
    if(mark&&(pin||mark.surfaceBinding!==undefined))add(mark,{kind:'mark'});
  for(const layer of paint.layers){
    const decal=layer.kind==='decal',uv=layer.space==='uv';
    if(layer.surfaceBinding!==undefined||pin&&decal&&!uv)
      add(layer,{kind:'layer',id:layer.id,decal,uv});
    for(const field of ['strokes','maskStrokes'])for(const stroke of layer[field]||[]){
      if(isStrokeBlock(stroke)){
        if(stroke.bindings?.length)add(stroke,{kind:'block',bindings:stroke.bindings});
      }else{
        const uv=stroke.uv===true,selection=Boolean(stroke.transformUV||stroke.clearUV);
        if(stroke.surfaceBinding!==undefined||pin&&!uv&&!selection)
          add(stroke,{kind:'stroke',uv,selection});
      }
    }
  }
  return {nodes,items};
}

export function validateSurfaceBindings(paint){
  const {items}=surfaceItems(paint);
  if(items.length||paint.surfaceBindings)processSurfaceBindingsGeometry(paint.surfaceBindings||{},items);
}

// Rebuild the table from authored surfaces, then apply only the checked changes.
export function pinSurfaceInputs(doc,{reproject=[]}={}){
  const paint=doc.paint;if(!paint)return;
  const {nodes,items}=surfaceItems(paint,true);
  if(!items.length){delete paint.surfaceBindings;return;}
  const bindings=paint.surfaceBindings||{};
  const needsModel=reproject.length||items.some(({kind,binding})=>kind!=='block'&&binding===undefined);
  const {used,edits}=processSurfaceBindingsGeometry(bindings,items,{modeling:needsModel?doc.modeling:undefined,reproject});
  for(const [index,binding] of edits){
    if(binding===null)delete nodes[index].surfaceBinding;
    else nodes[index].surfaceBinding=binding;
  }
  if(used.length)paint.surfaceBindings=Object.fromEntries(used.map(key=>
    [key,owns(bindings,key)?bindings[key]:key===original?null:structuredClone(doc.modeling)]));
  else delete paint.surfaceBindings;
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
