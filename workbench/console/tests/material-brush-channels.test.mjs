import test from 'node:test';
import assert from 'node:assert/strict';
import {brushChannelKey,materialBrushChannels,readBrushChannels,setBrushChannel} from '../public/material-brush-channels.mjs';

test('material brush filters preserve color defaults and allow dedicated scalar paint layers',()=>{
  const writes=(channels,settings={})=>Object.entries(materialBrushChannels(channels,settings)).filter(([,enabled])=>enabled).map(([name])=>name);
  const channels={color:true,metallic:true,roughness:true};
  assert.deepEqual(writes(channels),['color']);
  assert.deepEqual(writes({roughness:true}),['roughness']);
  assert.deepEqual(writes({metallic:true}),['metallic']);
  assert.deepEqual(writes(channels,{color:false,metallic:true}),['metallic']);
  assert.deepEqual(writes({color:true},{metallic:true}),['color']);
  assert.deepEqual(writes({}),[]);
});

test('one layer brush choice does not change another slot, layer or project',()=>{
  const key=brushChannelKey('project','slot','layer');
  setBrushChannel(key,'roughness',true);
  setBrushChannel(key,'color',false);
  assert.deepEqual(readBrushChannels(key),{roughness:true,color:false});
  for(const args of [['other','slot','layer'],['project','other','layer'],['project','slot','other']]){
    assert.deepEqual(readBrushChannels(brushChannelKey(...args)),{});
  }
});
