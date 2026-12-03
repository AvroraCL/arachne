import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import {EXRExporter} from 'three/addons/exporters/EXRExporter.js';
import {EXRLoader} from 'three/addons/loaders/EXRLoader.js';
import {bindMoveKernel} from '../public/image-move-kernel.mjs';
import {exrSpaces} from '../public/render-exr-color.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const wasm=await readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
const {instance}=await WebAssembly.instantiate(wasm);
const {exr}=bindMoveKernel(instance.exports);
const loader=()=>new EXRLoader().setDataType(THREE.FloatType);

test('native EXR staging keeps exact half and float bytes and rejects bad scanline offsets before publishing',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const dir=await mkdtemp(path.join(os.tmpdir(),'arachne-render-exr-测试-'));
  const source=path.join(dir,'源.exr'),width=7,height=3;
  const space='lin_ap1_scene',{matrix,primaries}=exrSpaces[space];
  const rgba=Float32Array.from({length:width*height*4},(_,i)=>i%4===3?.5:i%7-2);
  const check=(bitDepth,id=space,output)=>{
    const color={id,primaries:exrSpaces[id].primaries};
    const settings={width,height,bitDepth,channels:['R','G','B','A'],compression:0,color,fingerprint:!!output};
    const args=['check-render-exr',source,JSON.stringify(settings),...(output?[output]:[])];
    return JSON.parse(execFileSync(paintToolsPath(),args,{windowsHide:true}));
  };
  try{
    for(const depth of [16,32]){
      const encoder=exr(width,height,depth===16,primaries,space,matrix,true);
      const header=Buffer.from(encoder.header);
      const strip=encoder.strip(0,height,width,height,0,0);
      strip.pixels.set(rgba);
      const bytes=Buffer.from(await new Blob([header,strip.finish()]).arrayBuffer());
      const output=path.join(dir,depth+'.exr'),fingerprint=createHash('sha256').update(bytes).digest('hex');
      await writeFile(source,bytes);
      assert.equal(check(depth).valid,true);
      assert.equal(check(depth===16?32:16).valid,false);
      assert.equal(check(depth,'lin_rec709_scene').valid,false);
      assert.deepEqual(check(depth,space,output),{valid:true,sha256:fingerprint});
      assert.deepEqual(await readFile(output),bytes);
      const wrong=Buffer.from(bytes),table=header.length-height*8,rejected=path.join(dir,'拒绝.exr');
      wrong.writeBigUInt64LE(wrong.readBigUInt64LE(table),table+8);
      await writeFile(source,wrong);
      assert.equal(check(depth,space,rejected).valid,false);
      assert.equal(existsSync(rejected),false);
      await writeFile(source,bytes.subarray(0,-1));
      assert.equal(check(depth).valid,false);
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a Rust half or full float EXR retains negative light, highlights and associated alpha with readable color metadata',async()=>{
  for(const type of [THREE.FloatType,THREE.HalfFloatType]){
    const buffer=new Float32Array([4,2,1,.5, -1,-1,-1,1, 1,2,3,0, .18,.18,.18,1]);
    const space='lin_ap1_scene',{matrix,primaries}=exrSpaces[space];
    const encoder=exr(2,2,type===THREE.HalfFloatType,primaries,space,matrix,true);
    const strip=encoder.strip(0,2,2,2,0,0);
    strip.pixels.set(buffer);
    const file=await new Blob([encoder.header,strip.finish()]).arrayBuffer();
    const decoded=loader().parse(file);
    assert.deepEqual([decoded.width,decoded.height],[2,2]);
    assert.ok(Math.abs(decoded.header.chromaticities.redX-.713)<1e-6);
    assert.equal(decoded.header.colorInteropID,'lin_ap1_scene');
    const expected=[1.5894077,1.0634675,.5857083,.5, -1,-1,-1,1, 0,0,0,0, .18,.18,.18,1];
    for(let i=0;i<expected.length;i++){
      assert.ok(Math.abs(decoded.data[i]-expected[i])<=(type===THREE.HalfFloatType?.001:1e-6),
        i+': '+decoded.data[i]+' vs '+expected[i]);
    }
  }
});

test('Rust EXR strips match the previous encoder for placed regions and blank rows',async()=>{
  const width=9,height=7,left=2,top=2,w=5,h=4,space='lin_rec2020_scene';
  const {matrix,primaries}=exrSpaces[space];
  const source=Float32Array.from({length:w*h*4},(_,i)=>i%4===3?(i%8)/8:(i%12-3)/4);
  // Include two binary16 subnormals and the old finite overflow clamp.
  source.set([0,0,90000,.5,2**-23,-(2**-24),2**-24,1]);
  for(const transparent of [false,true]){
    const reference=new Float32Array(width*height*4);
    if(!transparent)for(let i=3;i<reference.length;i+=4)reference[i]=1;
    for(let row=0;row<h;row++)for(let x=0;x<w;x++){
      const at=(row*w+x)*4,alpha=transparent?source[at+3]:1;
      const [r,g,b]=[0,1,2].map(c=>source[at+c]*alpha);
      const rgb=[0,3,6].map(i=>matrix[i]*r+matrix[i+1]*g+matrix[i+2]*b);
      reference.set([...rgb,alpha],((height-top-h+row)*width+left+x)*4);
    }
    for(const half of [false,true]){
      const encoder=exr(width,height,half,primaries,space,matrix,transparent);
      const parts=[encoder.header];
      for(let first=0;first<height;first+=2){
        const rows=Math.min(2,height-first),start=Math.max(top,first),end=Math.min(top+h,first+rows);
        const strip=encoder.strip(first,rows,w,Math.max(0,end-start),left,start);
        if(end>start)strip.pixels.set(source.subarray((h-end+top)*w*4,(h-start+top)*w*4));
        parts.push(strip.finish());
      }
      const actual=loader().parse(await new Blob(parts).arrayBuffer());
      const texture=new THREE.DataTexture(reference,width,height,THREE.RGBAFormat,THREE.FloatType);
      const encoded=await new EXRExporter().parse(texture,{compression:0,type:half?THREE.HalfFloatType:THREE.FloatType});
      texture.dispose();
      const previous=loader().parse(encoded.buffer);
      assert.deepEqual(actual.data,previous.data);
      assert.equal(actual.header.colorInteropID,space);
      assert.ok(actual.header.channels.every(c=>c.pixelType===(half?1:2)));
    }
  }
});
