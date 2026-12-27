// Generate high-entropy 16-bit PNGs without materializing an entire frame.
import {randomBytes} from 'node:crypto';
import {crc32,createDeflate} from 'node:zlib';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createWriteStream} from 'node:fs';

function chunk(kind,data){
  const out=Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length);
  out.write(kind,4);
  data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
async function* png(width,height,noisyWidth,gray){
  const stride=gray?2:8;
  yield Buffer.from('89504e470d0a1a0a','hex');
  const info=Buffer.alloc(13);
  info.writeUInt32BE(width);info.writeUInt32BE(height,4);info[8]=16;info[9]=gray?0:6;
  yield chunk('IHDR',info);
  function* noise(){
    for(let i=0;i<height;i++)yield Buffer.concat([Buffer.of(0),randomBytes(noisyWidth*stride),Buffer.alloc((width-noisyWidth)*stride)]);
  }
  for await(const data of Readable.from(noise()).pipe(createDeflate({level:1,chunkSize:65536})))yield chunk('IDAT',data);
  yield chunk('IEND',Buffer.alloc(0));
}

export function writeWidePng(file,width,height,noisyWidth=width,{gray=false}={}){
  return pipeline(png(width,height,noisyWidth,gray),createWriteStream(file));
}
