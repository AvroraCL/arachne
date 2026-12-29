import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {createTestRun} from './test-run-directory.mjs';
import {textureDisk} from '../texture-disk-cache.mjs';
import {createDetailCache} from '../paint-detail-cache.mjs';
import {paintToolsPath} from '../paint-tools.mjs';
import {applyProjectRender,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {blendUdimTip,reduceMaterial,projectUdimStroke,planTexturePages} from '../public/uv-selection-geometry.mjs';
import {tilePages} from '../public/texture-pager.mjs';
import {readDetailPixels} from '../public/paint-live-view.mjs';
import {tileMap,patchTiles,textureLayout,udimAt,tileFiles,proxySize} from '../public/texture-layout.mjs';
import {proxyBudget,textureSize,textureUsage,updateTextureUsage} from '../public/texture-resources.mjs';

test('UDIM cells follow per-tile resolution, source pixels, viewport budget and hardware limits',()=>{
  const plan=tilePages({size:512,tiles:[
    {number:1001,asset:'a',maps:{roughness:{asset:'a'}}},
    {number:1012,size:4096,asset:'a',maps:{height:{asset:'a'}}},
    {number:1999,color:'#e33333',maps:{metallic:{color:'#624352'}}}
  ]},{a:{width:2048,height:1024}});
  assert.equal(plan.target,2048);
  assert.equal(plan.cols,2);
  assert.deepEqual(plan.pages.map(p=>p.index),[0,1,0,1,2,3]);
  const slots=[{active:false,cols:2,target:plan.target},{active:true,cols:1,target:4096},
    {active:false,cols:1,target:0}];
  assert.deepEqual(planTexturePages(slots,256,16384),[1024,2048,2]);
  assert.deepEqual(planTexturePages(slots,2048,16384),[2048,4096,2]);
  assert.deepEqual(planTexturePages(slots,2048,1024),[512,1024,2]);
  assert.throws(()=>planTexturePages([{cols:0,active:true,target:0}],256,4096),/瓦片/);
  for(const count of [1,6,36,256]){
    const many=Array.from({length:count},(_,i)=>({active:i===count-1,cols:1+i%11,target:4096}));
    const sizes=planTexturePages(many,32,2048);
    assert.ok(sizes.every((s,i)=>s>=2&&s*many[i].cols<=2048));
    assert.ok(sizes.reduce((n,s,i)=>n+4*(s*many[i].cols)**2,0)<=8*1024**2);
  }
});

test('texture sets keep independent output sizes and sorted, validated tiles across archive restore',()=>{
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}};
  const edit=layout=>applyProjectRender(paint,{op:'textureLayout',layout});
  const tile=number=>({number,color:'#ee9955'});
  edit({Shell:{size:1024,tiles:[tile(1011),tile(1002)]},Trim:{size:512,tiles:[]}});
  assert.deepEqual(paint.textureLayout.Shell.tiles,[tile(1002),tile(1011)]);
  assert.deepEqual(restoreArchivedPaint(paint).textureLayout,paint.textureLayout);
  for(const tiles of [[tile(1000)],[tile(1001),tile(1001)],[{...tile(1002),asset:'0'.repeat(64)}]])
    assert.throws(()=>edit({Shell:{size:1024,tiles}}));
  assert.throws(()=>edit({Shell:{size:765,tiles:[]}}));
  assert.equal(textureLayout({paint},'Trim').size,512);
  edit(null);
  assert.deepEqual(textureLayout({paint},'Trim'),{size:4096,tiles:[]});
});

test('UDIM uses glTF vertical origin, rejects duplicate files and respects the set resolution',()=>{
  assert.equal(udimAt(1.2,.8).number,1002);
  assert.equal(udimAt(.2,-.2).number,1011);
  assert.equal(udimAt(10,.9),null);
  assert.equal(udimAt(-.1,.9),null);
  const file={name:'Shell.1001.png'};
  assert.deepEqual(tileFiles([file,{name:'Trim_1011_color.png'}]),[1001,1011]);
  assert.deepEqual(tileFiles([{name:'Panel_1012.1024.png'}]),[1012]);
  assert.deepEqual(tileFiles([{name:'Panel_1024.png'}]),[1024]);
  assert.deepEqual(tileFiles([{name:'Set-1001.1024.512.png'},{name:'Set-1001.1012.1024.png'}]),[1024,1012]);
  assert.deepEqual(tileFiles([{name:'Set-1001.1024.1024.png'},{name:'Set-1001.1024.1012.png'}]),[1024,1012]);
  assert.throws(()=>tileFiles([file,file]));
  assert.throws(()=>tileFiles([{name:'Model.1555.1001.png'},{name:'Model.1556.1001.png'}]),/重复的瓦片编号 · 1001/);
  assert.throws(()=>tileFiles([{name:'Model.1555.1001.512.png'},{name:'Model.1556.1001.1024.png'}]),/重复的瓦片编号 · 1001/);
  assert.throws(()=>tileFiles([{name:'x11001.png'}]));
  assert.equal(proxySize(4096,4096,500),512);
  assert.equal(proxySize(4096,1024,2400),1024);
  assert.equal(proxySize(4096,4096,2400),2048);
});

test('Rust band reduction filters sRGB and scalar data separately and preserves flags',()=>{
  const band=new Uint8Array(1024*32*15);
  for(let p=0;p<band.length;p+=30){
    band[p+5]=2;band[p+15]=255;band[p+18]=255;band[p+20]=1;
  }
  const output=reduceMaterial(band,1024,512,32);
  assert.equal(output.length,512*16*15);
  assert.deepEqual([...output.slice(-15,-9)],[188,0,0,128,0,3]);
  assert.equal(band[0],0);
});

test('texture counters deduplicate shared pixel views and track mipmaps',()=>{
  const data=new Uint8Array(1024),map={image:{data},generateMipmaps:true};
  updateTextureUsage(map,{textures:[map,map],sources:[data.subarray(0,32)]});
  assert.deepEqual(textureUsage(),{gpu:1024*4/3,ram:1024});
  updateTextureUsage(map,null);
  assert.deepEqual(textureUsage(),{gpu:0,ram:0});
});

test('interactive proxy budget counts other viewports and recovers on release',()=>{
  const budget=proxyBudget(),map={image:{width:8192,height:8192},generateMipmaps:false};
  assert.equal(budget(2048),2048);
  assert.ok(budget.fitsColor(4096,2048));
  assert.ok(!budget.fitsColor(8192,512));
  updateTextureUsage(map,{textures:[map],sources:[]});
  assert.equal(budget(2048),512);
  assert.ok(!budget.fitsColor(4096,512));
  map.image.height=4096;
  updateTextureUsage(map,{textures:[map],sources:[]});
  assert.equal(budget(2048),2048);
  assert.equal(budget(2048,null,4096),1024);
  assert.ok(budget.fitsColor(4096,1024));
  assert.ok(!budget.fitsColor(4096,2048));
  updateTextureUsage(map,null);
  assert.equal(budget(2048),2048);
  assert.ok(budget.fitsColor(4096,2048));
});

test('split prioritizes pending primary colors over optional detail and releases the claim on close',t=>{
  const first=proxyBudget(),second=proxyBudget(),slot=proxyBudget();
  const primary={color:{image:{width:4096,height:4096},generateMipmaps:true}};
  const extra={image:{width:4096,height:4096},generateMipmaps:true};
  const usage=textures=>updateTextureUsage(first,{textures,sources:[]});
  t.after(()=>{first.claimColor(0);second.claimColor(0);updateTextureUsage(first,null);});
  let drops=0,retries=0;
  usage([primary.color,extra]);
  first.claimColor(4096,()=>primary,(pressure,relaxed)=>{
    if(pressure()){drops++;usage([primary.color]);}
    if(relaxed)retries++;
  });
  assert.equal(drops,0);
  second.claimColor(4096,()=>null,()=>{});
  assert.equal(drops,1);
  assert.ok(second.fitsColor(4096,1024));
  const maps={color:{},scalar:{}};
  assert.ok(!slot.fitsSlot(4096,4096,512,maps));
  assert.ok(slot.fitsSlot(2048,2048,512,maps));
  second.claimColor(0);
  assert.equal(retries,1);
  assert.ok(slot.fitsSlot(4096,4096,512,maps));
});

test('disk eviction, checksums and clear touch only derived previews',async()=>{
  await using run=await createTestRun('texture-pages-');
  const disk=textureDisk(run.path,38),a='a'.repeat(64),b='b'.repeat(64);
  const dir=path.join(run.path,'.texture-cache-v1');
  await disk.save(a,Buffer.from('first'));
  await fs.utimes(path.join(dir,a+'.gz'),1,1);
  await disk.save(b,Buffer.from('second'));
  assert.equal(disk.bytes,38);
  assert.equal(await disk.read(a),null);
  assert.equal((await disk.read(b)).toString(),'second');
  await fs.writeFile(path.join(dir,b+'.gz'),'broken');
  assert.equal(await disk.read(b),null);
  await fs.writeFile(path.join(dir,'source.png'),'original');
  await disk.save(a,Buffer.from('new'));
  await disk.clear();
  assert.equal(disk.bytes,0);
  assert.equal(await fs.readFile(path.join(dir,'source.png'),'utf8'),'original');
});

test('a fresh preview cache can page in saved frames and rejects stale inputs',
  {skip:!existsSync(paintToolsPath())},async()=>{
    await using run=await createTestRun('texture-resume-');
    const disk=textureDisk(run.path),config={revision:3};
    let renders=0,checks=0;
    const compose=async()=>Buffer.from([++renders]);
    await createDetailCache({disk}).read(config,{},compose);
    await disk.read('0'.repeat(64));
    const next=createDetailCache({disk:textureDisk(run.path)});
    await assert.rejects(next.read(config,{verifyInputs(){throw Error('stale');}},compose),/stale/);
    assert.deepEqual(await next.read(config,{verifyInputs(){checks++;}},compose),Buffer.from([1]));
    assert.equal(checks,1);
    assert.equal(renders,1);
  });

test('8K sets keep independent UDIM channels while editing and clearing individual maps',()=>{
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}};
  const edit=set=>applyProjectRender(paint,{op:'textureLayout',layout:{A:set}});
  const asset='a'.repeat(64),number=1002;
  let set={size:8192,tiles:[{number,asset}]};
  for(const name of ['metallic','roughness','height','emission','ao','normal','alpha']){
    set=patchTiles(set,name,[{number,color:'#909090'}]);
  }
  edit(set);
  assert.deepEqual(restoreArchivedPaint(paint).textureLayout.A,set);
  assert.throws(()=>edit(patchTiles(set,'other',[{number,color:'#ffffff'}])));
  assert.throws(()=>edit(patchTiles(set,'alpha',[{number,asset:'bad'}])));
  set=patchTiles(set,'roughness',[{number}]);
  assert.equal(tileMap(set.tiles[0],'roughness'),undefined);
  assert.deepEqual(tileMap(set.tiles[0],'color'),{asset});
  edit(patchTiles(set,'color',[{number}]));
  assert.deepEqual(tileMap(paint.textureLayout.A.tiles[0],'alpha'),{color:'#909090'});
  assert.equal(tileMap(paint.textureLayout.A.tiles[0],'color'),undefined);
  assert.deepEqual(patchTiles({size:8192,tiles:[{number,asset}]},'color',[{number}]).tiles,[]);
});

test('streamed PBR downsampling handles split rows and returns only the requested size',async()=>{
  const input=new Uint8Array(1024*1024*6);
  for(let i=0;i<input.length;i+=6){input[i]=(i/6)%239;input[i+5]=i%3;}
  const stream=new ReadableStream({start(c){
    for(let i=0;i<input.length;i+=100009)c.enqueue(input.subarray(i,i+100009));
    c.close();
  }});
  const actual=await readDetailPixels(stream,input.length,()=>{},512,1024);
  assert.equal(actual.buffer.byteLength,512*512*6);
  assert.deepEqual(actual,reduceMaterial(input,1024,512));
});

test('viewport erasure masks preserve precision, ignore repeated samples and drop restored masks',async()=>{
  const {createCodec}=await import('../public/texture-codec.mjs');
  function apply(runs,old=[],reveal=false){
    const codec=createCodec(),ptr=codec.paint16_file(runs.length+old.length);
    assert.ok(ptr);
    const stage=new Uint8Array(codec.memory.buffer,ptr,runs.length+old.length);
    stage.set(runs);stage.set(old,runs.length);
    const result=codec.paint16_edit_mask(512,runs.length,reveal);
    if(result!==3)return result;
    return new Uint8Array(codec.memory.buffer,codec.paint16_mask_bytes(),codec.paint16_size()).slice();
  }
  const span=[1,0,3,0,6,0,127],mask=apply(span);
  assert.equal(mask[24],16);
  assert.equal(mask[25],0);
  assert.deepEqual(apply([...span,...span]),mask);
  assert.equal(apply(span,[],true),1);
  assert.equal(apply([...span.slice(0,-1),255],mask,true),2);
  assert.equal(apply([1,0,0,0,1,2,255]),0);
  assert.equal(apply(span,[0,1,2]),0);
});

test('a soft UDIM tip is independent of event density and overlapping passes',()=>{
  const mask=()=>({width:18,height:9,data:new Uint8ClampedArray(18*9*4)});
  const a=mask(),b=mask();
  const line=(p,x,y)=>blendUdimTip(p,x,4.5,y,4.5,4,0,0x102030);
  line(a,2.5,15.5);
  line(b,2.5,9.5);line(b,9.5,15.5);line(b,9.5,9.5);
  assert.deepEqual(a,b);
  assert.deepEqual([0,1,2,3,4].map(y=>a.data[(y*18+9)*4+3]),[0,64,128,191,255]);
  assert.deepEqual([...a.data.slice(4*(4*18+2),4*(4*18+3))],[16,32,48,255]);
  assert.throws(()=>blendUdimTip(a,0,0,1,1,2,101,0));
});

test('a pen can vary size, opacity or both without building opacity on stationary samples',()=>{
  for(const [axes,center,edge] of [[1,255,0],[2,128,128],[3,128,0]]){
    const mask={width:21,height:21,data:new Uint8ClampedArray(21*21*4)};
    const point=(a,b)=>blendUdimTip(mask,10.5,10.5,10.5,10.5,8,100,0x123abc,axes,a,b);
    point(.2,.5);point(.5,.5);
    assert.equal(mask.data[(10*21+10)*4+3],center);
    assert.equal(mask.data[(10*21+16)*4+3],edge);
    assert.throws(()=>point(.5,1.1));
    assert.throws(()=>point(NaN,0));
  }
});

test('one viewport footprint reaches all four UDIM corners with continuous coverage',()=>{
  const a=[0,0,0,1,.75,-.25],b=[8,0,0,1,1.25,-.25],c=[8,8,0,1,1.25,.25],d=[0,8,0,1,.75,.25];
  const mask={width:8,height:8,data:new Uint8Array(8*8*4).fill(255)};
  const faces=[1,...a,...b,...c,1,...a,...c,...d];
  const tiles=projectUdimStroke(512,new Float32Array(faces),mask);
  assert.deepEqual(tiles.map(t=>t.number),[1001,1002,1011,1012]);
  const light=projectUdimStroke(512,new Float32Array(faces),mask,{opacity:45});
  assert.equal(light.length,4);
  for(const {runs} of light)for(let i=6;i<runs.byteLength;i+=7)assert.equal(runs.getUint8(i),115);
  for(const opacity of [0,101])assert.throws(()=>projectUdimStroke(512,new Float32Array(faces),mask,{opacity}));
  for(const {number,runs} of tiles){
    const start=number%2?384:0,rows=new Set();
    for(let i=0;i<runs.byteLength;i+=7){
      const y=runs.getUint16(i,true);
      assert.ok(number>1010?y>=384:y<128);
      assert.equal(runs.getUint8(i+6),255);
      for(let x=runs.getUint16(i+2,true);x<runs.getUint16(i+4,true);x++){
        assert.ok(x>=start&&x<start+128);
        rows.add(y*512+x);
      }
    }
    assert.equal(rows.size,128*128);
  }
  const blocker=faces.map((n,i)=>i%19===0?0:[3,9,15].includes(i%19)?-.5:n);
  assert.deepEqual(projectUdimStroke(512,new Float32Array([...faces,...blocker]),mask),[]);
  mask.data.fill(0);
  assert.deepEqual(projectUdimStroke(512,new Float32Array(faces),mask),[]);
});
test('mixed tile sizes match independent passes for paint, stamp, clone and smear',()=>{
  const a=[0,0,0,1,.98,-.02],b=[8,0,0,1,1.02,-.02],c=[8,8,0,1,1.02,.02],d=[0,8,0,1,.98,.02];
  const mask={width:8,height:8,data:new Uint8Array(8*8*4).fill(255)};
  const faces=new Float32Array([1,...a,...b,...c,1,...a,...c,...d]);
  const tileSizes=[[1002,1024],[1011,2048],[1012,4096],[1999,8192]],sides=new Map(tileSizes);
  for(const options of [{},{stamp:true},{offset:[-.2,.1]},{smear:.2}]){
    const tiles=projectUdimStroke(512,faces,mask,{...options,tileSizes});
    assert.deepEqual(tiles.map(t=>t.number),[1001,1002,1011,1012]);
    for(const {number,runs} of tiles){
      const expected=projectUdimStroke(sides.get(number)??512,faces,mask,options).find(t=>t.number===number);
      assert.deepEqual(new Uint8Array(runs.buffer),new Uint8Array(expected.runs.buffer));
    }
  }
  for(const invalid of [[[1000,512]],[[2000,512]],[[1001,37]],[[1002,512],[1002,1024]]])
    assert.throws(()=>projectUdimStroke(512,faces,mask,{tileSizes:invalid}),/笔触数据无效/);
});

test('a single small stroke can reach the full texture set without splitting undo history',()=>{
  const mask={width:202,height:2,data:new Uint8Array(202*2*4).fill(255)};
  const faces=Array.from({length:101},(_,i)=>{
    const x=i*2,u=i%10+.1,v=.1-Math.floor(i/10);
    return [1,x,0,0,1,u,v,x+2,0,0,1,u+.02,v,x,2,0,1,u,v+.02];
  });
  const tiles=projectUdimStroke(512,new Float32Array(faces.slice(0,100).flat()),mask);
  assert.deepEqual(tiles.map(t=>t.number),Array.from({length:100},(_,i)=>1001+i));
  assert.throws(()=>projectUdimStroke(512,new Float32Array(faces.flat()),mask),/100 个瓦片/);
});

test('perspective stroke leaves gaps between disconnected UV islands and clips outside the viewport',()=>{
  const face=(u,w)=>[1,-2,-2,0,1,u,.1, 6*w,-2*w,0,w,u+.1,.1, -2,6,0,1,u,.2];
  const mask={width:4,height:4,data:new Uint8Array(64).fill(130)};
  const tiles=projectUdimStroke(512,new Float32Array([...face(.1,2),...face(2.1,2)]),mask);
  assert.deepEqual(tiles.map(t=>t.number),[1001,1003]);
  for(const {runs} of tiles)for(let j=0;j<runs.byteLength;j+=7){
    assert.ok(runs.getUint16(j+2,true)>=58&&runs.getUint16(j+4,true)<=83);
    assert.equal(runs.getUint8(j+6),130);
  }
});

test('clone samples visible donor UVs across tiles and rejects occluded donors',()=>{
  const a=[0,0,0,1,.75,.25],b=[8,0,0,1,1.25,.25],c=[8,8,0,1,1.25,.75],d=[0,8,0,1,.75,.75];
  const mask={width:8,height:8,data:new Uint8Array(8*8*4)};
  mask.data[4*(3*8+5)+3]=255;
  const faces=[1,...a,...b,...c,1,...a,...c,...d];
  const run=extra=>projectUdimStroke(512,new Float32Array([...faces,...extra]),mask,{offset:[-4,0]});
  const [{number,runs}]=run([]);
  assert.equal(number,1002);
  assert.equal(runs.byteLength,32*32*11);
  for(let i=0;i<runs.byteLength;i+=11){
    assert.equal(runs.getUint16(i+4,true),1001);
    assert.equal(runs.getUint16(i+6,true)>>>7,runs.getUint16(i+2,true)+384);
  }
  const cover=[0,...[a,b,d].flatMap(p=>p.map((v,i)=>i===2?-.1:v))];
  assert.deepEqual(run(cover),[]);
});

test('texture monitor distinguishes missing counters, zero, small and large allocations',()=>{
  assert.equal(textureSize(undefined),'—');
  assert.equal(textureSize(0),'0 MiB');
  assert.equal(textureSize(1024),'<1 MiB');
  assert.equal(textureSize(47*1024**2),'47 MiB');
  assert.equal(textureSize(1.25*1024**3),'1.25 GiB');
});
