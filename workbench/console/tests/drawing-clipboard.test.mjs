import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {imageClipboardInput,imageExportInput} from '../paint.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {imageClipboardPaste,imageClipboardPlacement} from '../public/image-clipboard.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {clipboardWindow,documentClip} from '../public/image-document-size.mjs';
import {planClipboardEdit} from '../public/uv-selection-geometry.mjs';

function board(width,bitDepth,colorSpace='srgb',resize){
  const paint={layers:[],assets:{}},documentId='art',revision=0;
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
  edit({action:'create',patch:{width,height:16,bitDepth,colorSpace}});
  edit({action:'addLayer',kind:'gradient',layerId:'ramp',patch:{gradient:{
    kind:'linear',start:[0,0],end:[1,0],colors:['#000000','#ffffff'],alpha:[.5,.5]}}});
  if(resize)edit({action:'resizeImage',patch:resize});
  const doc={paint,revision},origin={documentId,revision},image=paint.imageDocuments.art;
  const render=(name,input)=>execFileSync(paintToolsExecutable(),[name],{
    input:JSON.stringify(input),maxBuffer:4*1024*1024,stdio:'pipe'});
  const copy=shape=>render('image-preview',imageClipboardInput(doc,{
    ...origin,merged:true,rect:documentClip(image),...shape}));
  return {image,copy,exported:async()=>render('image-export',await imageExportInput(doc,origin))};
}

test('merged clipboard matches native PNG dimensions, profile and translucent samples',async()=>{
  for(const [width,depth,space] of [[128,8,'srgb'],[128,16,'srgb'],[512,16,'gray-g22'],
    [8192,8,'srgb'],[8192,16,'linear'],[8192,16,'display-p3']]){
    const {copy,exported}=board(width,depth,space);
    const original=await exported(),clipboard=copy();
    const info=await sharp(clipboard).metadata();
    assert.deepEqual([info.width,info.height,clipboard[24]],[width,16,depth]);
    assert.deepEqual(info.icc,(await sharp(original).metadata()).icc);
    const samples=png=>sharp(png,{ignoreIcc:true}).ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    assert.ok((await samples(original)).equals(await samples(clipboard)),[width,depth,space].join(' '));
  }
});

test('8K clipboard centers an odd crop on the native grid and pastes at destination density',()=>{
  const n=1/8192,clip=[4093*n,4092*n,4098*n,4095*n];
  const origin={id:'p',documentId:'source',revision:3,layerId:'ink'};
  const {center}=planClipboardEdit({action:'copy',origin,region:{clip},merged:true,cut:false,native:true});
  assert.deepEqual(center,[4095.5*n,4093.5*n]);
  const image={width:5,height:3,center,projectId:'p',documentId:'source'};
  const native={width:8192,height:16},small={width:512,height:512,frame:[90,120,512,512]};
  assert.deepEqual(imageClipboardPaste(image,'p','source',false,native),{x:center[0],y:center[1],scale:5*n});
  assert.deepEqual(imageClipboardPaste(image,'p','other',false,small),{x:346/4096,y:376/4096,scale:5/4096});
  assert.deepEqual(imageClipboardPaste(image,'p','other',true,small),{x:center[0],y:center[1],scale:5/4096});
  assert.deepEqual(imageClipboardPlacement(5,3,null,false,native),{x:.5,y:.5,scale:5*n});
});

test('8K clipboard multiplies alpha only inside the original contour, with the saved row orientation',async()=>{
  const n=1/8192,{copy}=board(8192,16);
  const rect=[4093*n,4092*n,4098*n,4095*n];
  const polygon=[[4093*n,4092*n],[4094*n,4092*n],[4094*n,4094*n],[4093*n,4094*n]];
  const png=copy({rect,regions:[[polygon]]});
  const {data,info}=await sharp(png,{ignoreIcc:true}).ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height],[5,3]);
  const samples=new Uint16Array(data.buffer,data.byteOffset,data.byteLength/2);
  assert.deepEqual(Array.from(samples).filter((_,i)=>i%4===3),[
    32768,0,0,0,0,
    32768,0,0,0,0,
    0,0,0,0,0
  ]);
});

test('paste fits single native pixels and compensates for an independently resized board',()=>{
  const single={width:1,height:1,center:[.5,.5],projectId:'p',documentId:'a'};
  const wide={width:8192,height:128},stretched={width:2048,height:64,frame:[1920,2040,256,16]};
  for(const [board,stretch] of [[wide,[.5,.5]],[stretched,[.125,.25]]]){
    const placement={x:.5,y:.5,scale:1/4096,stretch};
    assert.deepEqual(imageClipboardPaste(single,'p','b',false,board),placement);
    assert.deepEqual(imageClipboardPlacement(1,1,undefined,false,board),placement);
  }
});

test('resized boards copy native samples, rectangular crop and vector coverage on the delivery grid',async()=>{
  for(const [width,height,depth,space] of [[2048,64,8,'srgb'],[2048,64,16,'display-p3'],
    [8192,32,16,'linear'],[128,8,8,'srgb']]){
    const {image,copy,exported}=board(256,depth,space,{width,height});
    const original=await exported(),clipboard=copy();
    const info=await sharp(clipboard).metadata();
    assert.deepEqual([info.width,info.height,clipboard[24]],[width,height,depth]);
    assert.deepEqual(info.icc,(await sharp(original).metadata()).icc);
    const samples=png=>sharp(png,{ignoreIcc:true}).ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const expected=await samples(original);
    assert.ok(expected.equals(await samples(clipboard)),[width,height,depth,space].join(' '));
    const [u,v,u1,v1]=documentClip(image);
    const point=(x,y)=>[u+x*(u1-u)/width,v+y*(v1-v)/height];
    // The editing grid requires a 1-unit envelope even around a single native pixel.
    const rect=[...point(3,1),...point(36,6)];
    const region=[point(3,1),point(4,1),point(4,3),point(3,3)];
    const window=clipboardWindow(image,rect);
    assert.deepEqual(window,{crop:[3,1,33,5],center:point(19.5,3.5)});
    const local=await samples(copy({rect}));
    const masked=await samples(copy({rect,regions:[[region]]}));
    assert.equal(local.length,33*5*8);assert.equal(masked.length,local.length);
    for(let i=0;i<165;i++){
      const offset=((1+Math.floor(i/33))*width+3+i%33)*8;
      const pixel=expected.subarray(offset,offset+8);
      assert.deepEqual(local.subarray(i*8,i*8+8),pixel);
      assert.deepEqual(masked.subarray(i*8,i*8+8),i===0||i===33?pixel:Buffer.alloc(8));
    }
  }
});
