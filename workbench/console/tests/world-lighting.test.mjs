import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {worldDefaults,daylight,importPanorama,worldTexture} from '../public/world-texture.mjs';
import {checkRenderLighting,renderLightingDefaults} from '../public/render-lighting.mjs';
import {projectEnvironment,projectLightRig} from '../public/path-trace-lighting.mjs';

const lighting=patch=>checkRenderLighting({...renderLightingDefaults,world:{...worldDefaults,...patch}});
test('Rust daylight uses one direction for the sky and scene sun',()=>{
  const l=lighting({azimuth:90,elevation:30});
  const [sun]=projectLightRig(l,new Vector3(),1);
  assert.ok(Math.abs(sun.position.x-Math.sqrt(3))<1e-6);
  assert.ok(Math.abs(daylight(l.world).direction[1]-.5)<1e-6);
  const map=projectEnvironment(null,l);
  assert.ok(map.image.data.some(n=>n>1));
  map.dispose();
  for(const patch of [{fog:-1},{haze:2},{sky:'hdr'},{hdr:'untrusted'},{elevation:91},{invalid:1}])
    assert.throws(()=>lighting(patch));
});
test('HDR is linear, north up and retained when background is disabled',async()=>{
  const header='#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n';
  const bytes=Uint8Array.from([...Array(4).fill([128,0,0,131]),...Array(4).fill([0,128,0,129])].flat());
  const patch=await importPanorama(new File([header,bytes],'sky.hdr'));
  const l=lighting({...patch,background:false});
  assert.equal(l.world.background,false);
  const texture=worldTexture(l.world);
  assert.ok(texture.image.data[1]>.9);
  assert.ok(texture.image.data.at(-4)>3.9);
  texture.dispose();
  await assert.rejects(importPanorama(new File(['invalid'],'sky.hdr')));
  await assert.rejects(importPanorama(new File(['invalid'],'sky.exr')));
});
