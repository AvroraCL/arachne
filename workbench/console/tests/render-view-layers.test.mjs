import test from 'node:test';
import assert from 'node:assert/strict';
import {applyProjectRender,normalizeProjectRender} from '../public/paint-delivery-options.mjs';
import {resolveViewLayer,layerLights} from '../public/render-view-layers.mjs';
import {pathTraceOptions} from '../render-options.mjs';

const layer={name:'检查',samples:8,material:'Alloy',lights:null,collections:['body']};
function save(layers){
  const paint={};
  applyProjectRender(paint,{op:'renderViewLayers',layers});
  normalizeProjectRender(paint);
  return paint;
}
test('视图层保存、请求标识和参数校验',()=>{
  assert.deepEqual(save([layer]).renderViewLayers,[layer]);
  assert.equal(pathTraceOptions({viewLayer:layer.name}).viewLayer,layer.name);
  assert.ok(!('viewLayer' in pathTraceOptions({})));
  for(const bad of [{samples:0},{samples:1.1},{samples:4097},{name:' '},{lights:['a','a']},{collections:[1]}])
    assert.throws(()=>save([{...layer,...bad}]),/视图层/);
  assert.throws(()=>save([layer,layer]),/重复/);
});
test('视图层按集合树和灯光 ID 筛选，保留场景原值并拒绝失效引用',()=>{
  const rig={preset:'studio'},lights=layerLights(rig);
  const paint={renderLighting:rig,textureSets:{Alloy:{}},sceneCollections:{
    collections:[{id:'body'},{id:'head',parentId:'body'}],members:{Cowl:'head',Deck:'body',Foot:'leg'}
  }};
  const doc={paint,source:{material:'Base'}};
  function resolve(patch){
    paint.renderViewLayers=[{...layer,...patch}];
    return resolveViewLayer(doc,layer.name);
  }
  const result=resolve({lights:[lights[1].id]});
  assert.deepEqual(result.objects,['Cowl','Deck']);
  assert.deepEqual(result.lighting.lights,[lights[1]]);
  assert.equal(result.overrideLighting,true);
  assert.equal(resolve({lights:[]}).overrideLighting,true);
  assert.equal(resolve({}).overrideLighting,false);
  assert.deepEqual(resolve({lights:[]}).lighting.lights,[]);
  assert.equal(resolve({}).lighting,rig);
  assert.equal(resolve({collections:[]}).objects,null);
  assert.deepEqual(rig,{preset:'studio'});
  for(const bad of [{collections:['gone']},{lights:['gone']},{material:'gone'}])
    assert.throws(()=>resolve(bad),/已移除/);
});
