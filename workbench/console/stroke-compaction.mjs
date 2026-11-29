import {readFileSync} from 'node:fs';
import {checkStrokeBlock,isStrokeBlock,maxStrokeBlockBytes,strokeBlockSize} from './public/stroke-blocks.mjs';

let codec;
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
    throw Object.assign(Error('笔触压实失败，已保存的绘制未更改。请保留待保存笔触，重试保存。',{cause:error}),{status:503});
  }
}

function compactList(list){
  if(!Array.isArray(list))return list;
  const result=[];
  let pending=[];
  function flush(all){
    let block=[],stamps=0;
    for(const stroke of pending){
      block.push(stroke);
      stamps+=(stroke.stamps?.length??1)*(stroke.mirrorX?2:1);
      if(block.length===strokeBlockSize||stamps>=1024){
        result.push(encodeStrokeBlock(block));
        block=[];stamps=0;
      }
    }
    if(block.length){if(all)result.push(encodeStrokeBlock(block));else result.push(...block);}
    pending=[];
  }
  for(const stroke of list){
    if(isStrokeBlock(stroke)){if(pending.length)flush(true);result.push(stroke);}
    else pending.push(stroke);
  }
  if(pending.length)flush(false);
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
