import test from 'node:test';
import assert from 'node:assert/strict';
import {imageDocumentOperation,validateImageDocuments,hasImageLayerMask,imageLayerAssets} from '../public/image-documents.mjs';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';

const asset='a'.repeat(64),photo='b'.repeat(64),rect=[-.2,.05,.7,1.01];
const edit=(paint,action,fields={})=>imageDocumentOperation(paint,{op:'image',documentId:'sheet',action,...fields});
const validate=paint=>validateImageDocuments(paint,{checkStroke:s=>assert.ok(s.uv)});
function fixture(){
  const paint={layers:[],workingColorSpace:'display-p3',assets:{
    [asset]:{file:'paint-'+asset+'.png',width:800,height:96},
    [photo]:{file:'paint-'+photo+'.png',width:1024,height:512}
  }};
  edit(paint,'create');
  edit(paint,'addLayer',{layerId:'logo',kind:'image',patch:{
    asset:photo,maskRaster:{asset,rect},maskBase:.25,maskEnabled:true,maskDensity:.8,maskFeather:1
  }});
  return paint;
}

test('mask coverage may extend outside the editing grid and round-trips through project restore',()=>{
  const paint=fixture();
  validate(paint);
  const restored=restoreArchivedPaint(paint);
  validate(restored);
  const [layer]=restored.imageDocuments.sheet.layers;
  assert.deepEqual(layer.maskRaster,{asset,rect});
  assert.deepEqual(imageLayerAssets(layer),[photo,asset]);
  assert.equal(hasImageLayerMask(layer),true);
});

test('drawing validation rejects missing mask data and damaged coverage metadata',()=>{
  for(const patch of [{asset:'../missing.png'},{asset:'c'.repeat(64)},{rect:[0,0,1,0]},{rect:[0,0,1,33]},
    {rect:[0,0,1]},{rect:[1,0,.5,1]},{rect:[0,0,'1',1]},{inverted:1},{extra:true}]){
    const paint=fixture();
    Object.assign(paint.imageDocuments.sheet.layers[0].maskRaster,patch);
    assert.throws(()=>validate(paint),/蒙版底图/);
  }
  const paint=fixture();
  for(const width of [0,.5,8193]){
    paint.assets[asset].width=width;
    assert.throws(()=>validate(paint),/蒙版底图/);
  }
});
