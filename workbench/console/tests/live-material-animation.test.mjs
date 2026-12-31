import test from 'node:test';
import assert from 'node:assert/strict';
import {livePaintInput} from '../paint.mjs';
import {animationPaintRequest} from '../public/sequence-paint.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';

test('material previews send sampled layer opacity, not the project timeline',()=>{
  const base={color:'#204060',metallic:0,roughness:.5};
  const layer={id:'coat',name:'Coat',kind:'fill',visible:true,opacity:1,
    values:base,channels:{color:true,metallic:true,roughness:true}};
  const keys=[{frame:1,values:[0],interpolation:'linear'},{frame:25,values:[1],interpolation:'linear'}];
  const animation={start:1,end:25,fps:24,tracks:[{kind:'opacity',target:'coat',keys}]};
  const doc={revision:1,source:{format:'glb',material:'Deck',files:{}},
    paint:{base,layers:[layer],assets:{},animation}};
  const before=structuredClone(doc);
  const request=operations=>JSON.parse(animationPaintRequest(doc,256,operations));
  const preview=operations=>livePaintInput(doc,request(operations)).paint;
  const sample=frame=>sampleAnimation(animation,frame).map(({target,values})=>({id:target,opacity:values[0]}));
  const frames=[preview(),...[1,13,25,1].map(frame=>preview(sample(frame)))];
  assert.deepEqual(frames.map(result=>result.layers[0].opacity),[1,0,.5,1,0]);
  const raw=livePaintInput(doc,{revision:1,resolution:256,format:'pbr8',rawLayer:true,isolatedLayer:'coat'});
  assert.deepEqual(raw.paint.thumbnailBase,{color:'#383838',metallic:0,roughness:.5});
  assert.deepEqual(raw.paint.base,base);
  assert.equal(raw.uvGuide,false);
  assert.equal(livePaintInput(doc,request()).uvGuide,true);
  assert.deepEqual(doc,before);
  for(const paint of [...frames,raw.paint])assert.equal(Object.hasOwn(paint,'animation'),false);
});
