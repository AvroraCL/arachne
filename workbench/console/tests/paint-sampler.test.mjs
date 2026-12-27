import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {paintSampler,bindPaintSampler,paintSamplerKey,createPaintTextureBindings} from '../public/paint-sampler.mjs';

test('UV0 paint retains the corresponding sampler, not KHR transforms or secondary UV settings',()=>{
  const map=new T.Texture(),normalMap=new T.Texture(),emissiveMap=new T.Texture();
  map.wrapT=T.MirroredRepeatWrapping;map.magFilter=T.NearestFilter;
  map.rotation=.25;map.updateMatrix();
  normalMap.wrapS=T.RepeatWrapping;normalMap.wrapT=T.RepeatWrapping;
  emissiveMap.channel=1;emissiveMap.wrapS=T.RepeatWrapping;
  const material={map,normalMap,emissiveMap};
  const copy=new T.Texture();
  bindPaintSampler(copy,paintSampler(material,'color'));
  assert.equal(copy.wrapT,T.MirroredRepeatWrapping);
  assert.equal(copy.magFilter,T.NearestFilter);
  assert.equal(copy.matrix.equals(new T.Matrix3()),true);
  const version=copy.version;
  bindPaintSampler(copy,paintSampler(material,'color'));
  assert.equal(copy.version,version);
  bindPaintSampler(copy,paintSampler(material,'normal'));
  assert.equal(copy.wrapT,T.RepeatWrapping);
  assert.equal(copy.magFilter,T.LinearFilter);
  assert.equal(paintSampler(material,'emission')[0],T.ClampToEdgeWrapping);
  assert.notDeepEqual(paintSamplerKey(material),paintSamplerKey({...material,normalMap:map}));
  bindPaintSampler(copy,paintSampler(material,'color',true));
  assert.equal(copy.wrapS,T.ClampToEdgeWrapping);
  assert.equal(copy.wrapT,T.ClampToEdgeWrapping);
});

test('traced alpha and normal can share a decoded PNG without changing each other’s sampler',()=>{
  const map=new T.Texture(),normalMap=new T.Texture(),ink=new T.Texture();
  map.wrapT=T.MirroredRepeatWrapping;
  normalMap.wrapS=T.RepeatWrapping;
  const bind=createPaintTextureBindings();
  const a=bind({normal:ink,alpha:ink},{map,normalMap});
  const b=bind({normal:ink,alpha:ink},{map:normalMap,normalMap:map});
  assert.notEqual(a.normal,a.alpha);
  assert.equal(a.normal.source,a.alpha.source);
  assert.equal(a.normal,b.alpha);
  assert.equal(a.alpha,b.normal);
  assert.equal(a.normal.wrapS,T.RepeatWrapping);
  assert.equal(a.alpha.wrapT,T.MirroredRepeatWrapping);
});

test('explicit repeat survives registration without a base map, including single-channel inspection',()=>{
  const source={userData:{arachneRepeatUV:true}};
  const inspection=new T.DataTexture(new Uint8Array(4),1,1);
  bindPaintSampler(inspection,paintSampler(source,'metallic'),true);
  assert.deepEqual([inspection.wrapS,inspection.wrapT],[T.RepeatWrapping,T.RepeatWrapping]);
  assert.equal(inspection.minFilter,T.NearestFilter,'the inspection map has no mip levels');
  assert.notDeepEqual(paintSamplerKey(source),paintSamplerKey({}));
  assert.equal(paintSampler(source,'color',true)[0],T.ClampToEdgeWrapping);
  assert.equal(paintSampler({...source,map:new T.Texture()},'color')[0],T.ClampToEdgeWrapping);
  assert.equal(paintSampler({...source,normalMap:new T.Texture()},'normal')[0],T.ClampToEdgeWrapping);
  assert.equal(paintSampler({userData:{arachneRepeatUV:false}},'alpha')[0],T.ClampToEdgeWrapping);
});
