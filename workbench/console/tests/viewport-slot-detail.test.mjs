import test from 'node:test';
import assert from 'node:assert/strict';
import {slotColorShape,slotDetailPlan,readSlotDetail} from '../public/viewport-slot-detail.mjs';

const assets={art:{width:4096,height:2048},small:{width:300,height:250}};
const fill={visible:true,channels:{color:true},kind:'fill',opacity:1,blend:'normal'};
const atlas={...fill,maps:{color:'art'}};
const shape=(layers,size=4096,tiles=[])=>slotColorShape({layers},assets,{size,tiles},4096);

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
