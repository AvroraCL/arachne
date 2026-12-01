import {validateStrokeStorage} from './uv-selection-geometry.mjs';

export const strokeBlockSize=64;
export const maxStrokeBlockBytes=8*1024*1024;

export const isStrokeBlock=value=>!!value&&Object.hasOwn(value,'strokeBlock');
export const strokeCount=strokes=>(strokes??[]).reduce((count,stroke)=>count+(isStrokeBlock(stroke)?stroke.count:1),0);
export function strokeStorageEntry(value){
  if(!isStrokeBlock(value))return [value?.stamps?.length??1,Boolean(value?.mirrorX)];
  return {fields:Object.keys(value),length:typeof value.strokeBlock==='string'?value.strokeBlock.length:null,
    count:value.count,bindings:value.bindings,inverted:value.inverted};
}

export function checkStrokeBlock(value,{mask=false,spatial=false}={}){
  if(!isStrokeBlock(value))throw Error('笔触压实块无效');
  validateStrokeStorage({groups:[[mask,[strokeStorageEntry(value)]]],spatial,checkPending:false});
}
