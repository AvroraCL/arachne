import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import {layeredImagePlan} from '../public/drawing-layered-plan.mjs';
import {initialFrame,editingSide} from '../public/image-document-size.mjs';
import {imageDocumentOperation,validateImageDocuments} from '../public/image-documents.mjs';
import {imageLayerLimit} from '../public/image-layer-batch.mjs';
import {placedImageBounds} from '../public/image-layout.mjs';
import {imageDocumentInput,imageNativeRegionInput} from '../paint.mjs';
import {livePaint,stopLivePaint} from '../paint-live.mjs';
import {createTestRun} from './test-run-directory.mjs';

const properties={visible:true,opacity:1,blend:'normal',x:0,y:0};
const group=(children,props)=>({...properties,name:'组',children,...props});
const leaf=(props)=>({...properties,name:'标志',file:'leaf.png',...props});
const create=(layers,options={})=>{
  let sequence=0;
  const {width=81,height=37,assets={'leaf.png':{id:'png',width:7,height:5,file:'leaf.png'}},working='srgb'}=options;
  const stack={width,height,layers};
  const plan=layeredImagePlan({stack,assets,working,documentId:'doc',name:'分层',makeId:()=>'i'+(++sequence),...options});
  const paint={layers:[],imageDocuments:{},workingColorSpace:working,
    assets:Object.fromEntries(Object.values(assets).map(asset=>[asset.id,asset]))};
  for(const op of plan.ops)imageDocumentOperation(paint,op);
  validateImageDocuments(paint,{});
  return {...plan,paint,doc:paint.imageDocuments.doc};
};

test('layered import preserves the highest precision and rejects unrecognized sample depths',()=>{
  const load=bitDepth=>create([],{stack:{width:81,height:37,layers:[leaf()],bitDepth}}).doc;
  assert.equal(load(16).bitDepth,16);
  assert.equal(load(8).bitDepth??8,8);
  assert.equal(load(undefined).bitDepth??8,8);
  for(const depth of [null,32,'16',0])assert.throws(()=>load(depth),/位深/);
});

test('layered import preserves bottom-up groups, visibility, clipping and duplicate sources in the project color space',()=>{
  const nested=group([leaf(),leaf({blend:'multiply',name:'阴影',opacity:.37,clipped:true})],{opacity:.5});
  const layers=[leaf(),group([nested,leaf({visible:false})],{blend:'passThrough'}),group([leaf()],{visible:false})];
  const saved=structuredClone(layers);
  const {doc,ops,layerId,warnings}=create(layers,{working:'display-p3'});
  assert.equal(doc.colorSpace,'display-p3');
  assert.equal(ops.length,9);
  assert.equal(layerId,'i5');
  assert.deepEqual(warnings,[]);
  assert.deepEqual(doc.layers.map(l=>l.parentId??null),[null,null,'i2','i3','i3','i2',null,'i7']);
  assert.equal(doc.layers[1].blend,'passThrough');
  assert.equal(doc.layers[2].opacity,.5);
  const {name,opacity,blend,clipped,asset}=doc.layers[4];
  assert.deepEqual([name,opacity,blend,clipped,asset],['阴影',.37,'multiply',true,'png']);
  assert.equal(doc.layers[5].visible,false);
  assert.deepEqual(layers,saved);
});

test('8K single pixels, negative offsets and completely off-board layers retain exact source bounds',()=>{
  const w=8192,h=2049,assets={'leaf.png':{id:'dot',width:1,height:1}};
  const {doc,paint,warnings,layerId}=create([leaf({x:7700,y:2048}),leaf({x:-3,y:17})],{width:w,height:h,assets});
  const [x,y]=initialFrame(w,h);
  assert.deepEqual(doc.layers[0].stretch,[.5,.5]);
  assert.deepEqual(placedImageBounds(doc.layers[0],paint.assets).map(n=>n*editingSide),[x+3850,y+1024,x+3850.5,y+1024.5]);
  assert.deepEqual(placedImageBounds(doc.layers[1],paint.assets).map(n=>n*editingSide),[x-1.5,y+8.5,x-1,y+9]);
  assert.equal(layerId,'i1');
  assert.match(warnings.join(''),/1 个图层完全位于画板外/);
});

test('empty groups survive and UTF-16 names are shortened without splitting surrogate pairs',()=>{
  const {layerId,warnings,doc}=create([group([group([])])],{assets:{}});
  assert.equal(doc.layers.length,2);
  assert.equal(layerId,'i2');
  assert.match(warnings.join(''),/只有图层组/);
  const title='图'.repeat(99)+'🚢';
  const result=create([group([]),leaf({name:title})],{name:title});
  assert.equal(result.doc.name,'图'.repeat(99));
  assert.equal(result.doc.layers[1].name,result.doc.name);
  assert.match(result.warnings.join(''),/空图层组/);
  assert.match(result.warnings.join(''),/2 个名称/);
});

test('invalid hierarchy and unrepresentable layers fail before project edits',()=>{
  for(const layers of [[leaf({clipped:true})],[leaf(),group([leaf({clipped:true})])],
    [leaf(),group([],{clipped:true})],[group([leaf()]),leaf({clipped:true})]])
    assert.throws(()=>create(layers),/剪贴蒙版/);
  assert.throws(()=>create([leaf({file:'__proto__'})]),/素材/);
  assert.throws(()=>create([leaf({x:-50000})]),/移近画板/);
  assert.throws(()=>create([leaf({children:[]})]),/结构/);
  assert.throws(()=>create([leaf({opacity:NaN})]),/不透明度/);
  assert.throws(()=>create([leaf({blend:'passThrough'})]),/混合模式/);
  assert.throws(()=>create([leaf(),leaf()],{makeId:()=> 'bad'}),/重复/);
  assert.throws(()=>create(Array.from({length:imageLayerLimit+1},()=>leaf())),/上限/);
  let layers=[leaf()];
  for(let i=0;i<33;i++)layers=[group(layers)];
  assert.throws(()=>create(layers),/嵌套过深/);
});

test('native drawing preview places a partially off-board PNG at the source pixel, once per nested tree',async t=>{
  await using run=await createTestRun('layered-import-');
  t.after(stopLivePaint);
  const image=path.join(run.path,'leaf.png');
  await sharp({create:{width:7,height:5,channels:4,background:'#ff0000'}}).png().toFile(image);
  const id=createHash('sha256').update(await readFile(image)).digest('hex');
  const assets={'leaf.png':{id,width:7,height:5,file:'leaf.png'}};
  const {paint}=create([group([group([leaf({x:-2,y:3})],{x:17,y:15})]),leaf({x:40,y:15,visible:false})],{assets});
  const input=imageDocumentInput({id:'layered',revision:1,paint},{documentId:'doc',revision:1,resolution:4096,documentView:true});
  input.assets[id]=image;
  const pixels=await livePaint(input);
  assert.equal(pixels.length,81*37*4);
  const positions=[];
  for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]){
    assert.deepEqual([...pixels.subarray(i,i+4)],[255,0,0,255]);
    positions.push(i/4);
  }
  assert.deepEqual(positions,Array.from({length:25},(_,i)=>(3+Math.floor(i/5))*81+i%5));
});

test('native 8K crop keeps a 1×1 image in the final odd scanline',async t=>{
  await using run=await createTestRun('layered-pixel-');
  t.after(stopLivePaint);
  const image=path.join(run.path,'leaf.png');
  await sharp({create:{width:1,height:1,channels:4,background:'#00ff00'}}).png().toFile(image);
  const id=createHash('sha256').update(await readFile(image)).digest('hex');
  const assets={'leaf.png':{id,width:1,height:1,file:'leaf.png'}};
  const {paint}=create([leaf({x:8191,y:2048})],{width:8192,height:2049,assets});
  const input=imageNativeRegionInput({id:'layered',revision:1,paint},{documentId:'doc',revision:1,nativeRegion:[8189,2046,3,3]});
  input.assets[id]=image;
  const pixels=await livePaint(input);
  assert.deepEqual([...pixels],[78,...Array(32).fill(0),0,255,0,255]);
});

test('nested edit locks apply from the inside out, independent of clipping and position',()=>{
  const base=leaf({editing:{locked:true,colorTag:'gray'}});
  const top=leaf({clipped:true,editing:{positionLocked:true,colorTag:'purple'}});
  const stack=group([group([base,top],{editing:{locked:true}})],{editing:{locked:true}});
  const {doc,paint}=create([stack]);
  const [outer,inner,ink,stamp]=doc.layers;
  assert.equal(ink.colorTag,'gray');
  assert.equal(stamp.colorTag,'purple');
  assert.equal(stamp.clipped,true);
  const update=(l,patch)=>imageDocumentOperation(paint,{op:'image',action:'updateLayer',documentId:'doc',layerId:l.id,patch});
  for(const layer of [outer,inner]){
    assert.equal(layer.locked,true);
    assert.throws(()=>update(stamp,{opacity:.2}),/锁定/);
    update(layer,{locked:false});
  }
  assert.throws(()=>update(ink,{opacity:.2}),/锁定/);
  update(stamp,{opacity:.2});
  assert.throws(()=>update(stamp,{x:.5}),/位置已锁定/);
  update(stamp,{positionLocked:false});
  update(stamp,{x:.5});
  assert.throws(()=>create([leaf({editing:{locked:'no'}})]),/锁定/);
});
