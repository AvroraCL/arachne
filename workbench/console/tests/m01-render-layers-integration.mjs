// Run with ARACHNE_BROWSER and the built native tools. Uses the bundled
// model for pass checks, without a user data directory or a saved project.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {renderPathTrace} from '../path-trace-render.mjs';
import {createTestRun} from './test-run-directory.mjs';

function inspect(file,width,height,bits){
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
  assert.deepEqual([...channels.keys()],['A','B','Depth.Z','G','Material.ID','Normal.X','Normal.Y','Normal.Z','Object.ID','R','Shadow.Y']);
  const start=cursor;cursor+=height*8;
  const masks=new Set(),materials=new Set();
  let normals=0,shadows=0;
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
      if(object){assert.ok(ids.objects[object]);assert.ok(ids.materials[mat]);masks.add(object);materials.add(mat);}
      if(planes['Depth.Z'][x]>0){
        const norm=Math.hypot(...['X','Y','Z'].map(k=>planes['Normal.'+k][x]));
        assert.ok(Math.abs(norm-1)<.001);normals++;
      }
      assert.ok([0,1].includes(planes['Shadow.Y'][x]));
      shadows+=planes['Shadow.Y'][x];
    }
  }
  assert.equal(cursor,file.length);
  assert.ok(masks.size>1&&materials.size>1&&normals>0&&shadows>0);
  console.log({bits,objects:masks.size,materials:materials.size,normals,shadows});
}

await using tmp=await createTestRun('render-layers-');
const archive=await fs.readFile(new URL('../../../examples/m01/M-01.arcd',import.meta.url));
const key='registration/model.glb',model=path.join(tmp.path,'model.glb');
await fs.writeFile(model,unzipSync(archive,{filter:f=>f.name===key})[key]);
for(const bitDepth of [16,32]){
  const region=bitDepth===32?{frame:[320,240],pixels:[50,23,288,210],output:[238,187],crop:true}:undefined;
  const settings={width:320,height:240,samples:2,maxBounces:2,transparent:false,fileFormat:'OPEN_EXR',multilayer:true,bitDepth,device:'auto'};
  const result=await renderPathTrace({material:'Porcelain',maps:{},settings,region,visibility:{},defaultVisibility:{}},{'/input/model.glb':model},{});
  inspect(result.exr,...(region?.output??[320,240]),bitDepth);
}
