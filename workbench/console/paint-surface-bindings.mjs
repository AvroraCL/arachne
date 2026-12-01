import {modelFingerprint} from './model-binding.mjs';
import {freezeStrokeSurfaces} from './stroke-compaction.mjs';
import {isStrokeBlock} from './public/stroke-blocks.mjs';
import {processSurfaceBindingsGeometry} from './public/uv-selection-geometry.mjs';

const original='original';
export const surfaceBindingKey=modeling=>modelFingerprint({modeling})||original;
function surfaceItems(paint,pin=false){
  const nodes=[],items=[];
  function add(node,metadata){
    if(pin)nodes.push(node);
    items.push({...metadata,binding:node.surfaceBinding});
  }
  for(const {mark} of Object.values(paint.sourceMaterials||{}))
    if(mark&&(pin||mark.surfaceBinding!==undefined))add(mark,{kind:'mark'});
  const stacks=[paint.layers,...Object.values(paint.textureSets??{}).map(set=>set.layers)];
  for(const [stack,layers] of stacks.entries())for(const layer of layers){
    const decal=layer.kind==='decal',uv=layer.space==='uv';
    if(layer.surfaceBinding!==undefined||pin&&decal&&!uv)
      add(layer,{kind:'layer',id:stack===0?layer.id:undefined,decal,uv});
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
  const {entries,edits}=processSurfaceBindingsGeometry(bindings,items,{modeling:needsModel?doc.modeling:undefined,reproject});
  const nextBindings=entries.length?Object.fromEntries(entries.map(([key,source])=>
    [key,source==='retained'?bindings[key]:source==='original'?null:structuredClone(doc.modeling)])):null;
  for(const [index,binding] of edits){
    if(binding===null)delete nodes[index].surfaceBinding;
    else nodes[index].surfaceBinding=binding;
  }
  if(nextBindings)paint.surfaceBindings=nextBindings;
  else delete paint.surfaceBindings;
}

// The live 'original' key is reusable on the next GLB. Give old projections
// a permanent key before switching source, including stamps in compact blocks.
export function freezeOriginalBinding(paint,sha){
  if(!Object.hasOwn(paint.surfaceBindings||{},original))return;
  for(const [path,value] of freezeStrokeSurfaces(sha,paint)){
    let target=paint;
    for(let index=0;index<path.length-1;index++)target=target[path[index]];
    target[path.at(-1)]=value;
  }
  delete paint.surfaceBindings.original;
  paint.surfaceBindings[sha]=null;
}
