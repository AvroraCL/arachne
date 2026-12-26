import assert from 'node:assert/strict';
import test from 'node:test';
import {maskBitmapPatch,maskBitmapPreview,maskBitmapSources,exportMaskBitmap} from '../public/drawing-bitmap-mask.mjs';

test('bitmap mask chooser lists project images and skips private selection coverage',()=>{
  const dimensions={width:8192,height:1};
  const assets={photo:dimensions,selection:{...dimensions,purpose:'selection'},broken:{...dimensions,width:0},bad:null};
  assert.deepEqual(maskBitmapSources(assets),[['photo',dimensions]]);
});

test('new bitmap masks cover the top-down frame, replacement changes only the backing',()=>{
  const board={width:512,height:256,frame:[300,220,512,256]};
  const rect=[300,220,812,476].map(v=>v/4096);
  assert.deepEqual(maskBitmapPatch(board,{},'photo','gray'),{
    maskEnabled:true,maskBase:0,maskRaster:{asset:'photo',rect,channel:'gray'}
  });
  const ink={maskEnabled:false,maskStrokes:[],maskLinked:false,maskDensity:.5};
  assert.deepEqual(maskBitmapPatch(board,ink,'photo','alpha'),{maskRaster:{asset:'photo',rect,channel:'alpha'}});
  const previous={...ink,maskRaster:{asset:'old',rect:[-.1,0,.9,.7],inverted:true}};
  const replacement=maskBitmapPatch(board,previous,'new','gray');
  assert.deepEqual(replacement,{maskRaster:{asset:'new',channel:'gray',rect:previous.maskRaster.rect}});
  assert.notEqual(replacement.maskRaster.rect,previous.maskRaster.rect);
  assert.throws(()=>maskBitmapPatch(board,{},'photo','r'),/蒙版来源/);
});

test('preview uses grayscale times alpha, or just alpha, as in native coverage',()=>{
  const rgba=new Uint8ClampedArray([255,0,0,255,0,255,0,128,0,0,255,255,255,255,255,0]);
  const a=rgba.slice();
  maskBitmapPreview(rgba,'gray');
  maskBitmapPreview(a,'alpha');
  assert.deepEqual([...rgba],[76,76,76,255,75,75,75,255,29,29,29,255,0,0,0,255]);
  assert.deepEqual([...a],[255,255,255,255,128,128,128,255,255,255,255,255,0,0,0,255]);
});

test('mask export is pinned to the selected revision and rejects stale data',async t=>{
  const origin={id:'p',revision:8,documentId:'board',layerId:'active'},ctrl=new AbortController();
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/api/projects/p/paint/image-export');
    assert.equal(options.signal,ctrl.signal);
    assert.deepEqual(JSON.parse(options.body),{revision:8,documentId:'board',maskLayerId:'target'});
    return new Response(null,{status:204});
  });
  await assert.rejects(exportMaskBitmap(origin,{id:'target'},ctrl.signal),/画板已变化/);
});
