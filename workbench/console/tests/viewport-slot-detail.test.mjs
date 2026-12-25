import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,PlaneGeometry,OrthographicCamera} from 'three';
import {slotColorShape,slotDetailPlan,readSlotDetail,slotCoverage,nextSlotDetail,
  flatSlotInfo,shareSlotDetails,detachSlotMaps,slotGroups,slotColorReserve,slotColorRecovery,
  shrinkSlotProxies} from '../public/viewport-slot-detail.mjs';
import {textureUsage,updateTextureUsage,viewportColorSizes,proxyBudget} from '../public/texture-resources.mjs';

const assets={art:{width:4096,height:2048},small:{width:300,height:250}};
const fill={visible:true,channels:{color:true},kind:'fill',opacity:1,blend:'normal'};
const atlas={...fill,maps:{color:'art'}};
const shape=(layers,size=4096,tiles=[])=>slotColorShape({layers},assets,{size,tiles},4096);

test('flat slot sharing is scoped to identical sampling, masks and saved edits',t=>{
  const info=(l,wrap=1)=>flatSlotInfo({layers:[l]},assets,[4096,2048],wrap);
  const flat=info({...atlas,id:'a',name:'A'});
  assert.equal(flat.nativeFill,true);
  assert.equal(info({...atlas,mask:'small'}).nativeFill,false);
  assert.equal(info({...atlas,strokes:[{}]}),null);
  assert.equal(info({...atlas,kind:'decal'}),null);
  assert.equal(flatSlotInfo({layers:[atlas],materialGraph:{}},assets,[4096,2048],1),null);
  let disposed=0;
  const map={image:{width:4096,height:2048},dispose(){disposed++;}};
  const main={flat,maps:{color:map},promoted:true,revision:7};
  const secondary={flat:info({...atlas,id:'b',name:'B'}),maps:{},revision:7};
  const entries=new Map([['main',main],['other',secondary]]);
  const installed=[];
  const install=(name,e,maps)=>{installed.push(name);e.maps=maps;e.promoted=true;};
  for(const change of [{draft:{}},{revision:6},{flat:info(atlas,2)},{flat:info({...atlas,opacity:.9})},
    {flat:info({...atlas,mask:'art'})},{flat:info({...atlas,maps:{color:'small'}})}]){
    entries.set('other',{...secondary,...change});
    shareSlotDetails(entries,7,install);
  }
  assert.deepEqual(installed,[]);
  entries.set('other',secondary);
  shareSlotDetails(entries,7,install);
  assert.deepEqual(installed,['other']);
  assert.equal(secondary.maps,main.maps);
  const slots=new Map([...entries].map(([name,e])=>[name,{...e,tiles:[]}]));
  updateTextureUsage(slots,{sources:[],textures:[main.maps.color,secondary.maps.color],slots});
  t.after(()=>updateTextureUsage(slots,null));
  assert.equal(textureUsage().gpu,4096*2048*4);
  assert.deepEqual(viewportColorSizes(),[['main',4096,2048],['other',4096,2048]]);
  entries.set('small',{promoted:true,maps:{}});
  const groups=slotGroups(entries,new Map([['main',1],['small',2],['other',3]]));
  assert.deepEqual(groups.map(g=>g.area),[2,4]);
  detachSlotMaps(entries,secondary);
  assert.equal(secondary.maps,null);
  assert.equal(disposed,0);
  assert.equal(main.maps.color,map);
  detachSlotMaps(entries,main);
  assert.equal(disposed,1);
});

test('recover native fill centers along the oversampled axis, including both sides of a band seam',async t=>{
  const raw=new Uint8Array(64*64*15);
  const src=i=>[36,210,68,152][i%4];
  const decode=x=>((x/255+.055)/1.055)**2.4;
  const encode=x=>Math.round(255*(1.055*x**(1/2.4)-.055));
  t.mock.method(globalThis,'fetch',async()=>new Response(raw,{headers:{'X-Paint-Resolution':'64','X-Paint-Revision':'7'}}));
  const create=(_,w,h=w)=>({image:{data:new Uint8Array(w*h*4)},dispose(){}});
  for(const vertical of [true,false]){
    const [w,h]=vertical?[64,32]:[32,64];
    for(let y=0;y<64;y++)for(let x=0;x<64;x++){
      const p=vertical?y:x,i=p>>1;
      const neighbor=(i+(p%2?1:31))%32;
      const v=encode(.75*decode(src(i))+.25*decode(src(neighbor)));
      raw.set([v,(vertical?x:y)%2*255,77,112,133],(y*64+x)*15);
    }
    const read=nativeFill=>readSlotDetail({id:'p',textureSet:'art',revision:7},
      {size:64,proxy:32,colorShape:[w,h],nativeFill},[],create,new AbortController().signal);
    const before=await read(false),after=await read(true);
    assert.deepEqual(after.scalar.image.data,before.scalar.image.data);
    let err=0,base=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=(y*w+x)*4,v=src(vertical?y:x);
      assert.equal(after.color.image.data[i+1],(vertical?x:y)%2*255);
      assert.equal(after.color.image.data[i+2],77);
      err+=Math.abs(after.color.image.data[i]-v);
      base+=Math.abs(before.color.image.data[i]-v);
    }
    assert.ok(err<base*.1);
  }
});

test('secondary detail follows visible images, masks and UV decal density',()=>{
  assert.deepEqual(shape([atlas]),[4096,2048]);
  assert.equal(shape([atlas,fill]),null);
  assert.equal(shape([fill,{...atlas,visible:false}]),null);
  assert.equal(shape([atlas],4096,[{number:1001}]),null);
  assert.deepEqual(shape([{...fill,mask:'art'}]),[4096,2048]);
  assert.deepEqual(shape([atlas],1024),[1024,1024]);
  const decal={...fill,kind:'decal',space:'uv',uvScale:[1,2],image:'small',scale:300/2048};
  assert.deepEqual(shape([fill,decal]),[2048,1024]);
  assert.deepEqual(shape([{...decal,rotation:90}]),[1024,2048]);
});

test('retain long-axis detail before reducing color under memory pressure',()=>{
  const plan=limit=>slotDetailPlan([4096,2048],(w,h,proxy)=>w*h+2*proxy**2<=limit*1024**2);
  assert.deepEqual(plan(10),{size:4096,proxy:1024,colorShape:[4096,2048]});
  assert.deepEqual(plan(4),{size:2048,proxy:1024,colorShape:[2048,1024]});
  assert.deepEqual(plan(2),{size:2048,proxy:512,colorShape:[1024,1024]});
  assert.equal(plan(1),null);
});

test('visible coverage prioritizes large surfaces even when a small part loads first',()=>{
  const model=new Group(),camera=new OrthographicCamera(-1,1,1,-1,.1,10);
  function part(name,size,x=0,z=-2){
    const mesh=new Mesh(new PlaneGeometry(size,size));
    mesh.material.userData.sourceMaterial=name;
    mesh.position.set(x,0,z);model.add(mesh);return mesh;
  }
  part('trim',.5);
  part('body',2,1);
  part('hidden',4).visible=false;
  part('behind',4,0,2);
  part('offscreen',2,3);
  part('masked',3).layers.set(1);
  model.updateMatrixWorld();
  const areas=slotCoverage(model,camera);
  assert.deepEqual([...areas],[['trim',.25],['body',2]]);
  const ready={revision:1,maps:{},colorShape:[4096,2048]};
  const body={colorShape:ready.colorShape,view:{pendingFrame:()=>true}};
  const entries=new Map([['trim',ready],['body',body]]);
  const next=()=>nextSlotDetail(entries,areas,1,()=>true)?.name;
  assert.equal(next(),undefined);
  body.view.pendingFrame=()=>false;
  assert.equal(next(),'trim','a failed preview cannot block other uploads');
  Object.assign(body,ready);
  assert.equal(next(),'body');
  body.attempted=true;
  assert.equal(next(),'trim');
});

test('close-up primary proxies leave room for rectangular colors during a multi-slot load',t=>{
  const budget=proxyBudget();
  const map=(width,height=width)=>({image:{width,height},generateMipmaps:true});
  const entries=new Map();
  for(const [name,shape] of Object.entries({body:[4096,2048],turret:[4096,2048],
    gun:[2048,1024],mount:[1024,1024],trim:[2048,2048],ammo:[2048,1024]})){
    entries.set(name,{colorShape:shape,maps:{color:map(512),scalar:map(512),detail:map(512),normal:map(512)}});
  }
  const textures=()=>[...entries.values()].flatMap(e=>Object.values(e.maps));
  t.after(()=>updateTextureUsage(entries,null));
  updateTextureUsage(entries,{textures:textures(),sources:[]});
  assert.equal(budget(2048,null,4096),2048);
  const reserve=slotColorReserve(entries);
  assert.equal(reserve,25*1024**2-6*512**2);
  assert.equal(budget(2048,null,4096,reserve),512);
  const turret=entries.get('turret');
  turret.maps.color=map(2048,1024);
  assert.equal(slotColorReserve(entries),reserve-2048*1024+512**2);
  turret.attempted=true;
  assert.equal(slotColorReserve(entries),reserve-4096*2048+512**2);
  for(const entry of entries.values())entry.draft=true;
  assert.equal(slotColorReserve(entries),0);
});

test('reserve other colors during bootstrap and replan after the primary frame takes memory',()=>{
  const entries=new Map(['trim','body'].map(name=>[name,{revision:4,maps:{},colorShape:[4096,2048]}]));
  const areas=new Map([['body',1]]);
  const next=(free,primary=0)=>nextSlotDetail(entries,areas,4,
    (_,w,h,proxy,reserve)=>w*h+3*proxy**2+reserve<=free*1024**2,primary*1024**2);
  assert.deepEqual(next(35,16).plan,{size:4096,proxy:1024,colorShape:[4096,2048]});
  assert.deepEqual(next(9).plan,{size:4096,proxy:512,colorShape:[4096,2048]});
  assert.deepEqual(next(3).plan,{size:2048,proxy:512,colorShape:[2048,1024]});
  assert.equal(next(1),null);
});

test('recover both turret aliases under 256 MiB without evicting native colors',t=>{
  const budget=proxyBudget(),unit=1024**2;
  const map=(width,height=width)=>({image:{width,height,data:{byteLength:width*height*4}},generateMipmaps:true});
  const slot=(w,h,side)=>({revision:3,attempted:true,promoted:true,colorShape:[w,h],
    previewSize:512,pixels:{},maps:{color:map(w,h),scalar:map(side),normal:map(side),detail:map(side)}});
  const turret={...slot(2048,1024,512),colorShape:[4096,2048],limited:true};
  const body=slot(4096,2048,1024),small=slot(2048,2048,1024);
  const entries=new Map([['body',body],['turret',turret],['turret2',{...turret}],
    ['trim',small],['trim2',{...small}]]);
  const area=new Map([['body',1],['turret',2],['trim',.1]]);
  const failed=new WeakSet();
  const recover=()=>slotColorRecovery(entries,area,3,
    (e,w,h,proxy,reserve)=>budget.fitsSlot(w,h,proxy,e.maps,reserve),failed);
  const usage=extra=>updateTextureUsage(entries,{sources:[],textures:[
    ...[...entries.values()].flatMap(e=>Object.values(e.maps)),map(extra*1024,1024)]});
  t.after(()=>updateTextureUsage(entries,null));
  assert.equal(slotColorReserve(entries),6*unit);
  // 20.75 Mi texels plus 23 Mi for the other textures. Reclaiming one
  // shared 1024 PBR set frees 2.25 Mi, just enough for the missing 6 Mi.
  usage(23);
  const next=recover();
  assert.equal(next.entry,turret);
  assert.deepEqual(next.plan,{size:4096,colorShape:[4096,2048],proxy:512});
  assert.deepEqual(next.release.map(g=>g.slots.map(([name])=>name)),[['trim','trim2']]);
  usage(26);
  assert.equal(recover(),null,'shared PBR credit must not be counted twice');
  usage(20);
  assert.deepEqual(recover().release,[]);
  entries.get('turret2').draft={};
  assert.equal(recover(),null);
  entries.get('turret2').draft=null;
  failed.add(turret.maps);
  assert.equal(recover(),null,'a failed recovery cannot spin on the other alias');
  failed.delete(turret.maps);
  turret.maps.color=map(4096,2048);
  assert.equal(recover(),null);
  assert.equal(slotColorReserve(entries),0);
});

test('cached Rust proxy repack retains shared color and retires old scalar maps once',()=>{
  const disposed=[],color={dispose(){assert.fail('resident color discarded')}};
  const map=k=>({dispose(){disposed.push(k)}});
  const maps={color,normal:map('normal'),scalar:map('scalar')};
  const pixels=new Uint8Array(32*32*15);
  pixels.set([100,80,20,11,22]);
  const entry={maps,pixels,previewSize:32,enabled:new Set(['color','normal'])};
  const group={slots:[['one',entry],['two',{...entry}]]};
  const bound=[];
  shrinkSlotProxies(group,(_,w)=>({image:{data:new Uint8Array(w*w*4)},dispose(){}}),
    (name,e)=>{assert.equal(e.maps.color,color);assert.ok(e.limited);bound.push(name);});
  assert.deepEqual(bound,['one','two']);
  assert.deepEqual(disposed.sort(),['normal','scalar']);
  assert.deepEqual([...maps.scalar.image.data.slice(0,4)],[0,22,11,255]);
  assert.ok(maps.normal.needsUpdate);
});

test('streamed color retains one-pixel lines through band boundaries and only averages the short axis',async t=>{
  const raw=new Uint8Array(64*64*15);
  for(let y=0;y<64;y++)for(let x=0;x<64;x++)
    raw.set([x%2?0:240,y*2,100,11,22,0,133,144,245],(y*64+x)*15);
  const headers={'X-Paint-Resolution':'64','X-Paint-Revision':'7'};
  const context={id:'project',revision:7,textureSet:'slot'};
  let disposed=0;
  const create=(_,w,h=w)=>({image:{data:new Uint8Array(w*h*4)},dispose(){disposed++;}});
  const read=colorShape=>readSlotDetail(context,{size:64,proxy:32,colorShape},['normal'],create,new AbortController().signal);
  const mock=t.mock.method(globalThis,'fetch',async(_,init)=>{
    assert.equal(JSON.parse(init.body).textureSet,'slot');
    return new Response(raw,{headers});
  });
  for(const [w,h] of [[64,32],[32,64],[32,32],[64,64]]){
    const maps=await read([w,h]);
    const data=maps.color.image.data;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=(y*w+x)*4;
      assert.equal(data[i],w===32?120:x%2?0:240);
      assert.equal(data[i+1],h===32?4*y+1:2*y);
      assert.equal(data[i+3],255);
    }
    assert.deepEqual([...maps.normal.image.data.slice(-4)],[133,144,245,255]);
    assert.deepEqual([...maps.scalar.image.data.slice(-4)],[0,22,11,255]);
  }
  mock.mock.mockImplementation(async()=>new Response(raw.slice(0,-1),{headers}));
  await assert.rejects(read([64,32]),/不完整/);
  assert.equal(disposed,3);
  headers['X-Paint-Revision']='8';
  await assert.rejects(read([64,32]),/修订/);
  assert.equal(disposed,3);
});
