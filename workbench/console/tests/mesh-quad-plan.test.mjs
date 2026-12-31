import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Vector2,Vector3} from 'three';
import {plan,quadPairs} from '../mesh-quad-plan.mjs';
import {planTriangleQuads} from '../public/uv-selection-geometry.mjs';

test('三角形配对保留面编号、部分选区、保护边和分缝 UV',()=>{
  const faces=new Map();
  for(let i=0;i<32;i++){
    const c=(j,x,y)=>({id:4*i+j,p:new Vector3(x+2*i,y,0),uv:new Vector2(x,y)});
    faces.set(10*i,[c(0,0,0),c(1,1,0),c(2,1,1)]);
    faces.set(10*i+1,[c(0,0,0),c(2,1,1),c(3,0,1)]);
  }
  const ids=new Set(faces.keys()),mesh={faces,seams:[[2,0]],sharpEdges:[[4,6]]};
  ids.delete(21);
  faces.get(31)[0].uv.x=.5;
  const reference=plan(mesh,ids,'quads',[]);
  const packed=planTriangleQuads(mesh,ids);
  if(packed)assert.deepEqual(packed,reference);
  assert.deepEqual(quadPairs(mesh,ids).map(p=>p.id),Array.from({length:28},(_,i)=>10*(i+4)));
  faces.set(999,faces.get(41));
  assert.equal(quadPairs(mesh,ids).length,27,'未选中的第三个相邻面也会阻止配对');
  faces.delete(999);
  faces.get(41)[0].id=faces.get(41)[1].id;
  assert.throws(()=>quadPairs(mesh,ids),/零长度边/);
});

test('三角面缓冲拒绝截断、非法索引和非有限坐标',async t=>{
  const bytes=await readFile(new URL('../public/uv-selection-kernel.wasm',import.meta.url));
  const {instance:{exports:k}}=await WebAssembly.instantiate(bytes,{arachne_material:{asset_dimensions:()=>0}});
  if(!k.edit_quad_pairs)return t.skip('旧几何内核走 JSON 兼容路径');
  const ptr=k.allocate_coordinates(20);
  try{
    const data=new Float64Array(k.memory.buffer,ptr,20);
    data.set([1, 0,0,0,0,0,0, 1,1,0,0,1,0, 2,1,1,0,1,1]);
    assert.equal(k.edit_quad_pairs(ptr,18,1),-1);
    assert.equal(k.edit_quad_pairs(ptr,20,1),-1);
    assert.equal(k.edit_quad_pairs(ptr,19,0xffffffff),-1);
    for(const [i,value] of [[0,2],[1,-1],[1,1.5],[1,2**32],[2,Infinity],[6,NaN]]){
      const previous=data[i];
      data[i]=value;
      assert.equal(k.edit_quad_pairs(ptr,19,1),-1);
      data[i]=previous;
    }
    assert.equal(k.edit_quad_pairs(ptr,19,1),0);
  }finally{k.release_coordinates(ptr,20);}
});
