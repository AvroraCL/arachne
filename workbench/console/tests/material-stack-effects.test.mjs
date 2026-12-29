import test from 'node:test';
import assert from 'node:assert/strict';
import {saveEffectEdit,createStackEffect,effectIdAt,effectProp,filterChannels,layerEffectKinds} from '../public/material-stack-effects.mjs';

test('effect selection distinguishes the mask from the layer and supports legacy rows',()=>{
  assert.equal(effectProp('mask'),'maskEffects');
  assert.equal(effectProp('material'),'layerEffects');
  assert.equal(effectIdAt({id:'a'},4),'a');
  assert.equal(effectIdAt({},4),'legacy-4');
});

test('the layer menu and property panel offer effects for the enabled channels',()=>{
  const scalar={channels:{roughness:true}};
  assert.ok(layerEffectKinds(scalar).includes('levels'));
  assert.ok(layerEffectKinds(scalar).includes('blur'));
  assert.ok(!layerEffectKinds(scalar).includes('hsl'));
  assert.ok(layerEffectKinds({channels:{color:true}}).includes('hsl'));
  assert.deepEqual(layerEffectKinds({channels:{normal:true}}),[]);
  assert.deepEqual(filterChannels(scalar,'metallic').map(([key])=>key),['metallic','roughness']);
});

test('new filters prefer the selected channel and fall back to the first enabled one',()=>{
  const layer={channels:{roughness:true,height:true}};
  const filter=createStackEffect('blur',layer,true,'height');
  const fallback=createStackEffect('blur',layer,true,'color');
  assert.equal(filter.channel,'height');
  assert.equal(fallback.channel,'roughness');
  assert.notEqual(filter.id,fallback.id);
  assert.equal(createStackEffect('levels',layer,true,'height').channel,'roughness');
  assert.equal(createStackEffect('blur',layer,false,'height').channel,undefined);
});

test('effect focus changes only after a successful edit and follows later selections',async()=>{
  const original={layerId:'a',prop:'maskEffects',effectId:'legacy-0'};
  const session={layerSelectionGeneration:1,selected:'a',paintTarget:'mask',activeEffect:original};
  const save=(id,command)=>saveEffectEdit(session,'a','maskEffects','legacy-0',id,command);
  await assert.rejects(save(null,async()=>{throw Error('failed');}),/failed/);
  assert.equal(session.activeEffect,original);
  await save('copy',async()=>false);
  assert.equal(session.activeEffect,original);
  await save('copy',async()=>{session.layerSelectionGeneration++;return true;});
  assert.equal(session.activeEffect,original);
  const doc={revision:2};
  assert.equal(await save('copy',async()=>doc),doc);
  assert.deepEqual(session.activeEffect,{...original,effectId:'copy'});
  await save(null,async()=>doc);
  assert.equal(session.activeEffect.effectId,'copy','deleting a different effect leaves the selection alone');
  await saveEffectEdit(session,'a','maskEffects','copy',null,async()=>doc);
  assert.equal(session.activeEffect,null);
});
