import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageLivePatchPlan} from '../public/image-layout.mjs';
import {newImageAdjustment,checkImageAdjustment} from '../public/image-adjustments.mjs';
import {imageExportInput} from '../paint.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

test('live effects validate parameters and propagate array and blur reach above the drawing',()=>{
  const adjustment=type=>({kind:'adjustment',id:type,adjustment:newImageAdjustment(type)});
  const layers=[{kind:'pixel',id:'ink'},...['linearArray','motionBlur','halftone'].map(adjustment)];
  layers[1].adjustment.offsetX=-5;
  layers[1].adjustment.offsetY=20;
  const plan=imageLivePatchPlan({width:256,height:256,layers});
  assert.equal(plan.localEdits,true);
  assert.equal(plan.layers.get('ink').bleed,56);
  assert.equal(plan.layers.get('linearArray').bleed,16);
  for(const [type,change] of [['linearArray',{count:1.5}],['motionBlur',{direction:'invalid'}],['halftone',{period:0}]]){
    assert.throws(()=>checkImageAdjustment({...newImageAdjustment(type),...change}));
  }
});

test('editable array, blur and halftone survive a reload and match a cropped preview',async()=>{
  const paint={layers:[],assets:{}},documentId='proof';
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId,...operation});
  edit({action:'create',patch:{width:256,height:256}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[[.49,.5]],radius:14/4096,
    opacity:1,hardness:1,flow:1,spacing:.18,color:'#888888',erase:false}});
  const original=structuredClone(paint.imageDocuments.proof.layers[0]);
  for(const [type,params] of [['linearArray',{offsetX:42}],['motionBlur',{direction:'ascending',radius:5}],
    ['halftone',{ink:'#0011cc',period:9,angle:17}]]){
    const adjustment={...newImageAdjustment(type),...params};
    edit({action:'addLayer',kind:'adjustment',layerId:type,patch:{adjustment}});
  }
  const reload=()=>imageExportInput(JSON.parse(JSON.stringify({paint,revision:1})),{revision:1,documentId},{});
  const invoke=(name,input)=>execFileSync(paintToolsExecutable(),[name],{input:JSON.stringify(input)});
  const config=await reload(),output=invoke('image-export',config);
  const expected=await sharp(output).extract({left:64,top:64,width:128,height:128}).ensureAlpha().raw().toBuffer();
  const tile=invoke('image-preview',{...config,liveResolution:128,imageWindow:[1984,1984,128],imageWindowOnly:true});
  assert.equal(tile[0],87);
  assert.ok(tile.subarray(1).equals(expected));
  const middle=(64*128+65)*4;
  assert.equal(expected[middle+3],255);
  assert.ok(expected[middle+2]>expected[middle] || expected[middle]===255);
  edit({action:'updateLayer',layerId:'linearArray',patch:{adjustment:{type:'linearArray',count:1,offsetX:42,offsetY:0}}});
  const changed=await sharp(invoke('image-export',await reload())).ensureAlpha().raw().toBuffer();
  assert.equal(changed[(128*256+129)*4+3],0);
  assert.deepEqual(paint.imageDocuments.proof.layers[0],original);
});
