import test from 'node:test';
import assert from 'node:assert/strict';
import {webm} from '../public/animation-export.mjs';

const frame=(ms,key,data)=>({timestamp:ms*1000,type:key?'key':'delta',byteLength:data.length,
  copyTo:out=>out.set(data)});

test('WebM 普通块跨越 EBML 长度边界，保留时码、关键帧标记和原始内容',async()=>{
  const mux=webm(320,180,25,4,[]);
  const sizes=[[122,0xfe],[123,0x40,0x7f],[16378,0x7f,0xfe],[16379,0x20,0x3f,0xff]];
  const expected=[];
  for(const [i,[size,...length]] of sizes.entries()){
    const data=Buffer.alloc(size,0x30+i);
    mux.output(frame(i*40,i===0,data));
    expected.push(Buffer.from([0xa3,...length,0x81,0,i*40,i?0:128]),data);
  }
  const file=Buffer.from(await mux.finish().arrayBuffer());
  assert.ok(file.includes(Buffer.concat(expected)));
});

test('WebM 跨关键帧交错 Opus，保留末帧时长和末包裁剪',async()=>{
  const packets=Array.from({length:6},(_,i)=>({time:i*20000-6500,duration:20000,data:Uint8Array.of(40+i)}));
  const mux=webm(320,180,25,3,packets,2.5);
  for(let i=0;i<3;i++)mux.output(frame(i*40,i!==1,Uint8Array.of(80+i)));
  const file=Buffer.from(await mux.finish().arrayBuffer());
  const pad=Buffer.alloc(4);pad.writeUInt32BE(13500000);
  assert.ok(file.includes(Buffer.from([
    0xa0,0x8a,0xa1,0x85,0x81,0,0,0,82,0x9b,0x81,20,
    0xa3,0x85,0x82,0,0,128,44,
    0xa0,0x8e,0xa1,0x85,0x82,0,20,0,45,0x75,0xa2,0x84,...pad
  ])));
});
