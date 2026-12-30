import assert from 'node:assert/strict';
import test from 'node:test';
import {BufferAttribute,Float32BufferAttribute} from 'three';
import {AttributesTextureArray} from 'three-gpu-pathtracer/src/uniforms/AttributesTextureArray.js';
import {refreshFrameAttributes,useFrameAttributes} from '../public/trace-frame-attributes.mjs';

function geometry(n){
  return [3,4,2,4].map(size=>new Float32BufferAttribute(
    Array.from({length:n*size},(_,i)=>(i+1)/17),size));
}
function exact(table,entries){
  const expected=new AttributesTextureArray();
  expected.updateFrom(...entries);
  assert.deepEqual(table.image.data,expected.image.data);
  expected.dispose();
}

test('animated vertex data matches the full tracer, even without attribute version bumps',()=>{
  const entries=geometry(100);
  const table=new AttributesTextureArray();
  table.updateFrom(...entries);
  const {version}=table,base=table.image.data;
  assert.equal(refreshFrameAttributes(table,entries),true);
  assert.equal(table.version,version);
  for(let layer=0;layer<4;layer++){
    const {array}=entries[layer];
    array[array.length-1]=-0;
    assert.equal(refreshFrameAttributes(table,entries),true);
    assert.equal(table.image.data,base);
    assert.deepEqual([...table.layerUpdates],[layer]);
    exact(table,entries);
    table.clearLayerUpdates();
  }
  const smaller=geometry(84);
  assert.equal(refreshFrameAttributes(table,smaller),true);
  exact(table,smaller);
  assert.equal(refreshFrameAttributes(table,geometry(101)),false);
  assert.equal(refreshFrameAttributes(table,geometry(0)),false);
  const bytes=geometry(84);
  bytes[3]=new BufferAttribute(new Uint8Array(84*4),4,true);
  assert.equal(refreshFrameAttributes(table,bytes),false);
  table.dispose();
});

test('only refit a resident texture and fall back to the full upload when context or format changes',()=>{
  const table=new AttributesTextureArray(),attrs=geometry(24),state={};
  const engine={_pathTracer:{material:{attributesArray:table}},frameReuse:{}};
  useFrameAttributes(engine,{properties:{get:()=>state}});
  table.updateFrom(...attrs);
  assert.equal(table.layerUpdates.size,0);
  state.__version=table.version;
  attrs[0].array[0]=9;
  attrs[1].array[8]=8;
  table.updateFrom(...attrs);
  assert.deepEqual([...table.layerUpdates],[0,1]);
  exact(table,attrs);
  attrs[2].array[7]=5;
  table.updateFrom(...attrs);
  assert.equal(table.layerUpdates.size,0);
  exact(table,attrs);
  delete state.__version;
  attrs[3].array[12]=7;
  table.updateFrom(...attrs);
  assert.equal(table.layerUpdates.size,0);
  exact(table,attrs);
  table.dispose();
});

test('resident material and triangle indices survive translations but follow reordered faces',async()=>{
  const {PhysicalPathTracingMaterial}=await import('three-gpu-pathtracer');
  const material=new PhysicalPathTracingMaterial();
  const engine={_pathTracer:{material},frameReuse:{}};
  const resident=new Map();
  useFrameAttributes(engine,{properties:{get:key=>resident.get(key)||{}}});
  for(const [texture,values] of [
    [material.materialIndexAttribute,new Uint8Array([1,2,3,4,5])],
    [material.bvh.index,new Uint32Array([1,2,3,3,4,5,6,7,8])]
  ]){
    const attribute=new BufferAttribute(values,1);
    texture.updateFrom(attribute);
    resident.set(texture,{__version:texture.version});
    const old=texture.image.data;
    texture.updateFrom(attribute.clone());
    assert.equal(texture.image.data,old);
    values[values.length-1]++;
    texture.updateFrom(attribute);
    assert.notEqual(texture.image.data,old);
    const next=texture.image.data;
    resident.delete(texture);
    texture.updateFrom(attribute);
    assert.notEqual(texture.image.data,next);
    assert.deepEqual(texture.image.data,next);
    texture.dispose();
  }
  material.dispose();
});
