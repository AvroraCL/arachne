// Run with ARACHNE_BROWSER and the built native tools. Uses the bundled
// model for pass checks, without a user data directory or a saved project.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {spawnSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {renderPathTrace} from '../path-trace-render.mjs';
import {createTestRun} from './test-run-directory.mjs';

import {unpack,writer} from '../mesh-glb.mjs';
import {renderLightingDefaults} from '../public/render-lighting.mjs';
import {worldDefaults,oceanDefault} from '../public/world-texture.mjs';

function inspect(file,width,height,bits,visible,combined=false,crypto=false){
  let cursor=0;
  const uint=()=>{const n=file.readUInt32LE(cursor);cursor+=4;return n;};
  const text=()=>{
    const end=file.indexOf(0,cursor);assert.ok(end>=cursor);
    const s=file.toString('utf8',cursor,end);cursor=end+1;return s;
  };
  assert.equal(uint(),20000630);assert.equal(uint(),2);
  let ids;
  const channels=new Map();
  for(let field;(field=text());){
    text();
    const length=uint(),end=cursor+length;
    if(field==='channels'){
      for(let name;(name=text());){
        channels.set(name,uint());cursor+=12;
      }
      assert.equal(cursor,end);
    }
    if(field==='arachneMasks')ids=JSON.parse(file.toString('utf8',cursor,end));
    cursor=end;
  }
  const extra=combined?['Coverage.Y']:[];
  if(crypto)for(const kind of ['Material','Object'])for(const c of 'ABGR')extra.push('Crypto'+kind+'00.'+c);
  assert.equal(!!ids.coverage,combined);
  assert.deepEqual([...channels.keys()],['A','B',...extra,'Depth.Z','G','Material.ID','Normal.X','Normal.Y','Normal.Z','Object.ID','R','Shadow.Y']);
  const start=cursor;cursor+=height*8;
  const masks=new Set(),materials=new Set();
  let normals=0,shadows=0,sample,water=0,soft=0;
  for(let y=0;y<height;y++){
    assert.equal(Number(file.readBigUInt64LE(start+8*y)),cursor);
    assert.equal(uint(),y);
    const length=uint(),end=cursor+length,planes={};
    for(const [name,type] of channels){
      assert.equal(type,name.length===1?bits/16:2);
      if(name.length>1)planes[name]=Array.from({length:width},(_,x)=>file.readFloatLE(cursor+x*4));
      cursor+=width*type*2;
    }
    assert.equal(cursor,end);
    for(let x=0;x<width;x++){
      const object=planes['Object.ID'][x],mat=planes['Material.ID'][x];
      const weight=combined?planes['Coverage.Y'][x]:1;
      assert.ok(weight>=0&&weight<=1);
      if(combined&&object){
        if(crypto){
          assert.equal(planes['CryptoObject00.G'][x],weight);
          assert.equal(planes['CryptoMaterial00.G'][x],weight);
        }
        if(ids.objects[object]==='程序海洋'){
          assert.equal(ids.materials[mat],'程序海洋');
          assert.ok(planes['Depth.Z'][x]>0);
          water++;
        }else{
          assert.ok(weight>0&&weight<=.25);
          if(weight<.25)soft++;
        }
      }
      if(visible&&(x<visible[0]||x>=visible[2]||y<visible[1]||y>=visible[3])){
        assert.equal(object,0);
        assert.equal(mat,0);
        assert.equal(planes['Depth.Z'][x],0);
      }
      if(object){assert.ok(ids.objects[object]);assert.ok(ids.materials[mat]);masks.add(object);materials.add(mat);}
      if(planes['Depth.Z'][x]>0){
        const norm=Math.hypot(...['X','Y','Z'].map(k=>planes['Normal.'+k][x]));
        assert.ok(Math.abs(norm-1)<.001);normals++;
        if(!sample&&object&&(!combined||weight===.25))sample={x,y,object,mat,weight,normal:['X','Y','Z'].map(k=>planes['Normal.'+k][x]),depth:planes['Depth.Z'][x]};
      }
      assert.ok([0,1].includes(planes['Shadow.Y'][x]));
      shadows+=planes['Shadow.Y'][x];
    }
  }
  assert.equal(cursor,file.length);
  assert.ok(masks.size>1&&materials.size>1&&normals>0&&shadows>0);
  console.log({bits,objects:masks.size,materials:materials.size,normals,shadows});
  if(combined)assert.ok(water>0&&soft>0&&sample);
  return sample;
}

await using tmp=await createTestRun('render-layers-');
const archive=await fs.readFile(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const key='registration/model.glb',model=path.join(tmp.path,'model.glb');
await fs.writeFile(model,unzipSync(archive,{filter:f=>f.name===key})[key]);
for(const [bitDepth,combined] of [[16,false],[32,false],[16,true]]){
  const overrides={};
  if(combined){
    const {doc,bin}=unpack(await fs.readFile(model));
    for(const m of doc.materials){
      m.alphaMode='BLEND';
      const pbr=m.pbrMetallicRoughness??={};
      (pbr.baseColorFactor??=[1,1,1,1])[3]=.25;
    }
    await fs.writeFile(model,writer(doc,bin).finish());
    overrides.optics={enabled:true,focusMode:'target',focusDistance:2,fStop:1.4,ratio:1,rotation:0,blades:6};
    overrides.lighting={...renderLightingDefaults,world:{...worldDefaults,ocean:{...oceanDefault,level:.2,height:.1}}};
  }
  const keep=process.argv.includes('--keep-frame')&&bitDepth===16;
  const region=bitDepth===32||keep?{frame:[320,240],pixels:[50,23,288,210],output:keep?[320,240]:[238,187],crop:!keep}:undefined;
  const settings={width:320,height:240,samples:2,maxBounces:2,transparent:false,fileFormat:'OPEN_EXR',multilayer:true,bitDepth,device:'auto'};
  const result=await renderPathTrace({...overrides,material:'Porcelain',maps:{},settings,region,visibility:{},defaultVisibility:{}},{'/input/model.glb':model},{});
  const size=region?.output??[320,240];
  const sample=inspect(result.exr,...size,bitDepth,keep?region.pixels:null,combined);
  const file=path.join(tmp.path,'input.exr');
  await fs.writeFile(file,result.exr);
  function run(action,nodes=[],second=false,ok=true){
    const p=spawnSync(paintToolsExecutable(),['render-compose',file,...(second?[file]:[])],{
      input:JSON.stringify({action,nodes}),maxBuffer:16*1024*1024});
    assert.equal(p.status===0,ok,p.stderr.toString());
    return p.stdout;
  }
  const labels=JSON.parse(run('labels'));
  assert.ok(Object.keys(labels.objects).length>1);
  const exr=run('crypto');
  for(const key of ['CryptoObject00.R','CryptoMaterial00.G','cryptomatte/3ae39a5/manifest','Depth.Z'])
    assert.ok(exr.includes(key),key);
  if(combined){
    inspect(exr,...size,bitDepth,keep?region.pixels:null,true,true);
    const matte=run('compose',[{type:'object',id:sample.object},{type:'material',id:sample.mat}]);
    const raw=await sharp(matte).raw().toBuffer();
    assert.equal(raw[(sample.y*size[0]+sample.x)*4+3],64);
  }
  const png=run('compose');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],size);
  const merge={type:'depthMerge'};
  run('compose',[merge],false,false);
  assert.deepEqual(run('compose',[merge],true),png);
  const filtered=run('compose',[{type:'object',id:1},{type:'material',id:1},merge,
    {type:'grade',exposure:-1,saturation:.5},{type:'glow',radius:3,strength:.7,threshold:.5},
    {type:'focus',distance:1,range:.5,radius:4}],true);
  assert.notDeepEqual(png,filtered);
  const dir=path.join(tmp.path,'extract-'+bitDepth+'-'+combined);
  await fs.mkdir(path.join(dir,'prepared'),{recursive:true});
  const config=path.join(dir,'passes.json'),source=path.join(dir,'render.exr');
  await fs.copyFile(file,source);
  async function extract(sha256,success){
    await fs.writeFile(config,JSON.stringify({source,sha256,size,bits:bitDepth,passes:['normal','depth'],
      picks:[{kind:'object',id:sample.object},{kind:'material',name:labels.materials[sample.mat]}]}));
    const run=spawnSync(paintToolsExecutable(),['prepare-render-passes',config]);
    assert.equal(run.status===0,success,run.stderr.toString());
    if(success)return JSON.parse(run.stdout);
  }
  const [normal,depth,object,material]=await extract(createHash('sha256').update(result.exr).digest('hex'),true);
  async function channel({id}){
    const png=await fs.readFile(path.join(dir,'prepared','paint-'+id+'.png'));
    assert.equal(png[24],16);
    assert.equal(png.readUInt32BE(png.indexOf('gAMA')+4),100000);
    const raw=await sharp(png).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const offset=(sample.y*size[0]+sample.x)*6;
    return [0,2,4].map(i=>raw.readUInt16LE(offset+i));
  }
  for(const [mask,expected] of [[object,sample.object],[material,sample.mat]]){
    assert.equal(mask.selection.id,expected);
    const png=await fs.readFile(path.join(dir,'prepared','paint-'+mask.id+'.png'));
    assert.equal(png[24],16);
    const pixels=await sharp(png).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    assert.equal(pixels.readUInt16LE((sample.y*size[0]+sample.x)*8+6),Math.round(sample.weight*65535));
  }
  const [near,far]=depth.depthRange;
  const measured=await channel(normal);
  for(let i=0;i<3;i++)assert.ok(Math.abs(measured[i]-(sample.normal[i]+1)*32767.5)<2);
  const z=1+(far-sample.depth)/(far-near)*65534;
  assert.ok(Math.abs((await channel(depth))[0]-z)<2);
  await extract('0'.repeat(64),false);
  await fs.truncate(file,100);
  run('crypto',[],false,false);
}
