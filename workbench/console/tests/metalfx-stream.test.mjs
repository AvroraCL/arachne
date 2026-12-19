import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {metalSize,metalStream} from '../metalfx-stream.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

test('MetalFX stream sizes account for flags, jitter, float32 guides and half output',()=>{
  assert.deepEqual(metalSize(1920,1080),{
    w:1280,h:720,width:1920,height:1080,bytes:9+1280*720*32,out:1920*1080*8
  });
  for(const [w,h] of [[15,16],[1281,720],[8192,8192],[9000,20],[NaN,24],[24,Infinity]]){
    assert.throws(()=>metalSize(w,h),/尺寸/);
  }
});
test('MetalFX rejects an untagged frame before spawning a worker',async()=>{
  let status;
  await metalStream({method:'POST',headers:{}},{writeHead(n){status=n;return {end(){}};}});
  assert.equal(status,403);
});
test('MetalFX GPU reconstructs consecutive frames and clears history on reset',{
  skip:process.platform!=='darwin'||!process.env.ARACHNE_TEST_METALFX
},()=>{
  const width=768,height=432;
  const {w,h,bytes,out}=metalSize(width,height);
  const header=Buffer.alloc(8);
  [w,h,width,height].forEach((n,i)=>header.writeUInt16LE(n,2*i));
  const frame=(color,reset)=>{
    const buf=Buffer.alloc(bytes);
    buf[0]=Number(reset);
    for(let i=0;i<w*h;i++){
      for(let c=0;c<3;c++)buf.writeFloatLE(color,9+16*i+4*c);
      buf.writeFloatLE(1,9+16*i+12);
      buf.writeFloatLE(2048*4097,9+16*(i+w*h)+8);
    }
    return buf;
  };
  const result=spawnSync(paintToolsExecutable(),['metalfx-stream'],{
    input:Buffer.concat([header,frame(.25,true),frame(.25,false),frame(.5,true)]),
    maxBuffer:out*4,timeout:30000
  });
  assert.equal(result.status,0,result.stderr.toString());
  assert.equal(result.stdout.length,3*out);
  // IEEE binary16 representations for .25 and .5, allowing for device rounding.
  [0x3400,0x3400,0x3800].forEach((target,i)=>{
    const center=out*i+(height/2*width+width/2)*8;
    assert.ok(Math.abs(result.stdout.readUInt16LE(center)-target)<16);
  });
});
