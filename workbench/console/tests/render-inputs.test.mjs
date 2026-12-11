import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {openRenderInputs} from '../path-trace-inputs.mjs';
import {paintToolsPath} from '../paint-tools.mjs';
import {processMaterialDelivery} from '../public/uv-selection-geometry.mjs';

test('render inputs stream the registered files and close with the render', {
  skip: existsSync(paintToolsPath()) ? false : 'requires the native workbench tool'
},async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-render-inputs-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const model=path.join(directory,'模型.glb'),bytes=Buffer.from('model bytes');
  const pixels=Buffer.alloc(192*1024,173),linear=Buffer.alloc(192*1024,104);
  const file='f_16xl_BaseColor.png',alpha='f_16xl_alpha.png',slot='闩锁/A';
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const report={activeChannels:['color'],files:{[file]:hash(pixels)}};
  const plan=processMaterialDelivery({action:'render',report,sets:{
    [slot]:{activeChannels:['color','alpha'],files:{[file]:hash(pixels),[alpha]:hash(linear)}}
  }});
  const routes=Object.fromEntries(Object.entries(plan.files).map(([route,file])=>[route,path.join(directory,file)]));
  const alphaUrl=plan.textureSets[slot].alpha;
  assert.equal(plan.maps.color,plan.textureSets[slot].color);
  assert.equal(Object.keys(routes).length,2);
  await fs.writeFile(model,bytes);
  await fs.writeFile(routes[plan.maps.color],pixels);
  await fs.mkdir(path.dirname(routes[alphaUrl]),{recursive:true});
  await fs.writeFile(routes[alphaUrl],linear);

  const input=await openRenderInputs({'/input/model.glb':model,...routes});
  try{
    const read=async(name,options={})=>fetch(input.origin+name,{headers:input.headers,...options});
    const [mesh,paint,mask]=await Promise.all([read('/input/model.glb'),read(plan.maps.color),read(alphaUrl)]);
    assert.equal(mesh.headers.get('content-type'),'model/gltf-binary');
    assert.equal(paint.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await mesh.arrayBuffer()),bytes);
    assert.deepEqual(Buffer.from(await paint.arrayBuffer()),pixels);
    assert.deepEqual(Buffer.from(await mask.arrayBuffer()),linear);
    assert.equal((await read('/input/model.glb',{headers:{}})).status,403);
    assert.equal((await read('/input/not-listed.png')).status,404);
    assert.equal((await read('/input/model.glb',{method:'POST'})).status,405);
  }finally{
    await input.close();
  }
  await assert.rejects(()=>fetch(input.origin+'/input/model.glb',{headers:input.headers}));
});

test('native OIDN accepts only one authenticated frame, preserves alpha and reduces noise',async t=>{
  const library=process.env.ARACHNE_OIDN_LIBRARY||path.join(import.meta.dirname,'../oidn',
    process.platform==='win32'?'bin/OpenImageDenoise.dll':'lib/libOpenImageDenoise.'+(process.platform==='darwin'?'dylib':'so'));
  if(!existsSync(library)||!existsSync(paintToolsPath()))return t.skip('requires npm run install:oidn and the native tools');
  const width=16,height=16,frame=new Float32Array(width*height*4);
  let seed=7;
  for(let i=0;i<frame.length;i+=4){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    frame.fill(.4+.2*seed/2**32,i,i+3);
    frame[i+3]=(i%16)/16;
  }
  const service=await openRenderInputs({},{oidn:{width,height,cpu:true}});
  t.after(()=>service.close());
  const send=(body,headers=service.headers)=>fetch(service.origin+'/denoise-oidn',{method:'POST',headers,body});
  assert.equal((await send(frame.subarray(0,4),{})).status,403);
  assert.equal((await send(frame.subarray(0,4))).status,400);
  const response=await send(frame);
  assert.equal(response.status,200);
  const filtered=new Float32Array(await response.arrayBuffer());
  assert.equal(filtered.length,frame.length);
  let error=0;
  for(let i=0;i<frame.length;i+=4){
    assert.equal(filtered[i+3],frame[i+3]);
    error+=Math.abs(filtered[i]-.5);
  }
  assert.ok(error/(width*height)<.025);
  assert.equal((await send(frame)).status,400);
});
