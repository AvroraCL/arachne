import {readFileSync} from 'node:fs';
import {checkStrokeBlock,isStrokeBlock,maxStrokeBlockBytes,strokeBlockSize} from './public/stroke-blocks.mjs';

let codec,compaction;
const compactionError=cause=>Object.assign(Error('笔触压实失败，已保存的绘制未更改。请保留待保存笔触，重试保存。',{cause}),{status:503});
const compactionHost={
  measure(start,end){
    try{
      const json=Buffer.from(JSON.stringify(compaction.list.slice(start,end)));
      if(json.length>maxStrokeBlockBytes)throw Error('笔触块过大');
      compaction.json=json;
      return json.length;
    }catch(error){compaction.error=error;return 0;}
  },
  copy_json(address,length){
    new Uint8Array(codec.memory.buffer,address,length).set(compaction.json);
    compaction.json=null;
  },
  record(start,end,address,length){
    try{
      const block=JSON.parse(Buffer.from(codec.memory.buffer,address,length).toString('utf8'));
      compaction.blocks.push([start,end,block]);
      return true;
    }catch(error){compaction.error=error;return false;}
  }
};
function withStrokeInput(input,run){
  codec??=new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('./public/stroke-kernel.wasm',import.meta.url))),
    {stroke_compaction:compactionHost}).exports;
  const address=codec.stroke_alloc(input.length);
  try{
    new Uint8Array(codec.memory.buffer,address,input.length).set(input);
    return run(address);
  }finally{codec.stroke_free(address,input.length);}
}
function strokeCodec(operation,input){
  return withStrokeInput(input,address=>{
    const output=codec[operation](address,input.length);
    if(!output)throw Error('笔触块编码或内容无效');
    const offset=Number(output&0xffffffffn),length=Number(output>>32n);
    try{return JSON.parse(Buffer.from(codec.memory.buffer,offset,length).toString('utf8'));}
    finally{codec.stroke_free(offset,length);}
  });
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
  const blocks=[];
  compaction={list,blocks,json:null,error:null};
  try{
    if(!withStrokeInput(entries,address=>codec.stroke_compact(address,entries.length)))
      throw compaction.error??Error('笔触块编码或内容无效');
  }
  catch(error){throw compactionError(error);}
  finally{compaction=null;}
  if(!blocks.length)return list;
  const result=[];
  let cursor=0;
  for(const [start,end,block] of blocks){
    while(cursor<start)result.push(list[cursor++]);
    result.push(block);
    cursor=end;
  }
  while(cursor<list.length)result.push(list[cursor++]);
  return result;
}

export function compactPaintStrokes(paint){
  const layerSets=[paint.layers,...Object.values(paint.imageDocuments??{}).map(image=>image.layers)];
  const changes=[];
  for(const layers of layerSets)for(const layer of layers)for(const key of ['strokes','maskStrokes']){
    const list=layer[key];
    const result=compactList(list);
    if(result!==list)changes.push([layer,key,result]);
  }
  for(const [layer,key,result] of changes)layer[key]=result;
}

export function unpackStrokeBlock(block,options){
  checkStrokeBlock(block,options);
  try{
    return strokeCodec('stroke_decode',Buffer.from(JSON.stringify(block)));
  }catch(error){throw Error('无法读取压实笔触，原始工程未修改',{cause:error});}
}

export function freezeStrokeSurfaces(sha,{layers,sourceMaterials,textureSets}){
  const result=strokeCodec('stroke_freeze_surfaces',Buffer.from(JSON.stringify({sha,layers,sourceMaterials,textureSets})));
  if(result.error)throw Object.assign(Error(result.error),result.status===undefined?{}:{status:result.status});
  return result;
}

export function rebindMigratedPaint(paint,bindings){
  const result=strokeCodec('stroke_migrate_surfaces',Buffer.from(JSON.stringify({paint,bindings})));
  if(result.error)throw Object.assign(Error(result.error),result.status===undefined?{}:{status:result.status});
  return result;
}
