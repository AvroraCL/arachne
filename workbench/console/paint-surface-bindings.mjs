import {modelFingerprint} from './model-binding.mjs';
import {freezeStrokeSurfaces} from './stroke-compaction.mjs';
import {isStrokeBlock} from './public/stroke-blocks.mjs';
import {processSurfaceBindingsGeometry} from './public/uv-selection-geometry.mjs';

const original='original';
export const surfaceBindingKey=modeling=>modelFingerprint({modeling})||original;
const strokeFields=['strokes','maskStrokes'];
function surfaceInputs(paint){
  const marks=Object.values(paint.sourceMaterials??{}).map(({mark})=>mark);
  const stacks=[paint.layers,...Object.values(paint.textureSets??{}).map(set=>set.layers)];
  // Keep stamps, compressed stroke data and projection images on the host.
  const inputs={
    marks:marks.map(mark=>mark?{surfaceBinding:mark.surfaceBinding}:null),
    stacks:stacks.map(layers=>layers.map(layer=>({
      id:layer.id,kind:layer.kind,space:layer.space,surfaceBinding:layer.surfaceBinding,
      strokes:strokeFields.map(field=>(layer[field]??[]).map(stroke=>({
        block:isStrokeBlock(stroke),bindings:stroke.bindings??undefined,surfaceBinding:stroke.surfaceBinding,
        uv:stroke.uv===true,selection:Boolean(stroke.transformUV||stroke.clearUV)
      })))
    })))
  };
  return {marks,stacks,inputs};
}

export function validateSurfaceBindings(paint){
  processSurfaceBindingsGeometry(paint.surfaceBindings||{},surfaceInputs(paint).inputs);
}

// Rebuild the table from authored surfaces, then apply only the checked changes.
export function pinSurfaceInputs(doc,{reproject=[]}={}){
  const paint=doc.paint;if(!paint)return;
  const {marks,stacks,inputs}=surfaceInputs(paint);
  const bindings=paint.surfaceBindings||{};
  const {entries,edits}=processSurfaceBindingsGeometry(bindings,inputs,{modeling:doc.modeling,reproject});
  const nextBindings=entries.length?Object.fromEntries(entries.map(([key,source])=>
    [key,source==='retained'?bindings[key]:source==='original'?null:structuredClone(doc.modeling)])):null;
  for(const [indices,binding] of edits){
    const [stack,index,field,stroke]=indices;
    const node=indices.length===1?marks[stack]:field===undefined?stacks[stack][index]:stacks[stack][index][strokeFields[field]][stroke];
    if(binding===null)delete node.surfaceBinding;
    else node.surfaceBinding=binding;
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
