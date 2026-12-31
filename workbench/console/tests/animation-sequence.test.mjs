import test from 'node:test';
import {crc32} from 'node:zlib';
import assert from 'node:assert/strict';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {sequenceArchives,sequenceId} from '../public/animation-sequence.mjs';

test('长序列按完整帧拆包，保留步长、帧号和原始字节',async()=>{
  const delivered=[];
  const out=await sequenceArchives((blob,name)=>delivered.push({blob,name}),1024);
  for(const n of [3,5,7,9,11])await out.save(n,new Blob([new Uint8Array(300).fill(n)]));
  out.close();
  assert.deepEqual(delivered.map(d=>d.name),['Arachne-3-5.zip','Arachne-7-9.zip','Arachne-11-11.zip']);
  const ids=[];
  for(const {blob} of delivered){
    const entries=unzipSync(new Uint8Array(await blob.arrayBuffer()));
    for(const [name,data] of Object.entries(entries)){
      const n=Number(name.match(/^frame_(\d+)\.png$/)[1]);
      assert.deepEqual(data,new Uint8Array(300).fill(n));ids.push(n);
    }
  }
  assert.deepEqual(ids,[3,5,7,9,11]);
});

test('ZIP 分卷预算包含目录，重复帧只读取一次，同尺寸新帧不能串图',async()=>{
  let reads=0;
  const files=[],same=new Blob([Uint8Array.of(5)]);
  same.arrayBuffer=async()=>{reads++;return Blob.prototype.arrayBuffer.call(same);};
  const out=await sequenceArchives(blob=>files.push(blob),1024);
  for(let n=1;n<=24;n++)await out.save(n,same);
  await out.save(25,new Blob([Uint8Array.of(6)]));
  out.close();
  assert.equal(reads,1);
  assert.ok(files.every(blob=>blob.size<=1024));
  const pixels=[];
  for(const file of files){
    const zip=Buffer.from(await file.arrayBuffer());
    const entries=unzipSync(zip);
    // unzipSync does not verify the stored CRC. Check both the central
    // directory and the data descriptor following each uncompressed frame.
    let at=zip.readUInt32LE(zip.length-6);
    for(const [name,data] of Object.entries(entries)){
      const crc=crc32(data),offset=zip.readUInt32LE(at+42);
      assert.equal(zip.readUInt32LE(at+16),crc);
      assert.equal(zip.readUInt32LE(offset+30+name.length+data.length+4),crc);
      at+=46+name.length;
      pixels.push(...data);
    }
  }
  assert.deepEqual(pixels,[...Array(24).fill(5),6]);
});

test('续渲目录区分工程版本、分辨率和相机参数',async()=>{
  const id=(r,w,z)=>sequenceId(JSON.stringify(['m01',r,w,{z}]));
  const a=await id(1,640,2);
  assert.equal(a,await id(1,640,2));
  for(const b of [[2,640,2],[1,1280,2],[1,640,3]])assert.notEqual(a,await id(...b));
});

test('遮罩序列保留帧号，续渲隔离原图、节点参数和遮罩',async()=>{
  let result;
  const out=await sequenceArchives(blob=>result=blob,1024,'exr');
  await out.save(12,new Blob([new Uint8Array([118,47,49,1])]));
  out.close();
  const files=unzipSync(new Uint8Array(await result.arrayBuffer()));
  assert.deepEqual(Object.keys(files),['frame_000012.exr']);
  const keys=await Promise.all([{}, {matte:true}, ...[1,2].map(exposure=>({
    composite:[{type:'grade',exposure,saturation:1}]
  }))].map(options=>sequenceId(JSON.stringify(['m01',1,options]))));
  assert.equal(new Set(keys).size,4);
});
