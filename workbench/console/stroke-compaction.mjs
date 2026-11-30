import {readFileSync} from 'node:fs';
import {checkStrokeBlock,isStrokeBlock,maxStrokeBlockBytes,strokeBlockSize} from './public/stroke-blocks.mjs';

let codec;
const compactionError=cause=>Object.assign(Error('笔触压实失败，已保存的绘制未更改。请保留待保存笔触，重试保存。',{cause}),{status:503});
function strokeCodec(operation,input){
  codec??=new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('./public/stroke-kernel.wasm',import.meta.url)))).exports;
  const address=codec.stroke_alloc(input.length);
  try{
    new Uint8Array(codec.memory.buffer,address,input.length).set(input);
    const output=codec[operation](address,input.length);
    if(!output)throw Error('笔触块编码或内容无效');
    const offset=Number(output&0xffffffffn),length=Number(output>>32n);
    try{return JSON.parse(Buffer.from(codec.memory.buffer,offset,length).toString('utf8'));}
    finally{codec.stroke_free(offset,length);}
  }finally{codec.stroke_free(address,input.length);}
}

export function encodeStrokeBlock(strokes){
  try{
    if(!strokes.length||strokes.length>strokeBlockSize)throw Error('笔触块数量无效');
    const json=Buffer.from(JSON.stringify(strokes));
    if(json.length>maxStrokeBlockBytes)throw Error('笔触块过大');
    return strokeCodec('stroke_encode',json);
  }catch(error){
    throw compactionError(error);
  }
}

function compactList(list){
  if(!Array.isArray(list)||!list.length)return list;
  const entries=Buffer.allocUnsafe(list.length*4);
  let hasLooseStroke=false;
  for(let index=0;index<list.length;index++){
    const stroke=list[index];
    const stored=isStrokeBlock(stroke);
    if(!stored)hasLooseStroke=true;
    const entry=stored?0xffffffff:2*(stroke.stamps?.length??1)+Number(Boolean(stroke.mirrorX));
    entries.writeUInt32LE(entry,index*4);
  }
  if(!hasLooseStroke)return list;
  let ranges;
  try{ranges=strokeCodec('stroke_plan',entries);}
  catch(error){throw compactionError(error);}
  if(!ranges.length)return list;
  const result=[];
  let cursor=0;
  for(const [start,end] of ranges){
    while(cursor<start)result.push(list[cursor++]);
    result.push(encodeStrokeBlock(list.slice(start,end)));
    cursor=end;
  }
  while(cursor<list.length)result.push(list[cursor++]);
  return result;
}

export function compactPaintStrokes(paint){
  const layerSets=[paint.layers,...Object.values(paint.imageDocuments??{}).map(image=>image.layers)];
  for(const layers of layerSets)for(const layer of layers)for(const key of ['strokes','maskStrokes'])
    if(layer[key])layer[key]=compactList(layer[key]);
}

export function unpackStrokeBlock(block,options){
  checkStrokeBlock(block,options);
  try{
    return strokeCodec('stroke_decode',Buffer.from(JSON.stringify(block)));
  }catch(error){throw Error('无法读取压实笔触，原始工程未修改',{cause:error});}
}

export function freezeStrokeSurfaces(sha,items){
  const result=strokeCodec('stroke_freeze_surfaces',Buffer.from(JSON.stringify({sha,items})));
  if(result.error)throw Object.assign(Error(result.error),result.status===undefined?{}:{status:result.status});
  return result;
}

export function rebindMigratedPaint(paint,bindings){
  const result=strokeCodec('stroke_migrate_surfaces',Buffer.from(JSON.stringify({paint,bindings})));
  if(result.error)throw Object.assign(Error(result.error),result.status===undefined?{}:{status:result.status});
  return result;
}
