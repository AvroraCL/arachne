// Native integration. Run with node tests/m01-mask-precision.mjs.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';
import {openM01Fixture} from './m01-fixture.mjs';

await using run=await createTestRun('m01-mask-precision-');
const base=await openM01Fixture(run.path);
const {projectDir,read}=await import('../store.mjs');
const {runPaintCommands,imageExportInput,exportLayeredImage,importLayeredImage}=await import('../paint.mjs');
const {stop}=await import('../jobs.mjs');
const {paintToolsExecutable}=await import('../paint-tools.mjs');
const marks=base.paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
const documentId='silk',width=512,height=512,rect=[.4375,.4375,.5625,.5625];
const op=(action,fields)=>({op:'image',action,documentId,...fields});

async function samples(doc,board,layer){
  const request={revision:doc.revision,documentId:board,...(layer?{maskLayerId:layer}:{})};
  const input=await imageExportInput(doc,request);
  const bytes=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(input),maxBuffer:4096*1024});
  assert.equal(bytes[24],16);
  assert.equal(bytes[25],layer?0:6);
  const pixels=await sharp(bytes,{ignoreIcc:true}).toColourspace(layer?'grey16':'rgb16').raw({depth:'ushort'}).toBuffer();
  const values=new Uint16Array(pixels.buffer,pixels.byteOffset,pixels.length/2);
  const image=doc.paint.imageDocuments[board];
  assert.equal(values.length,image.width*image.height*(layer?1:4));
  return layer?values:values.filter((_,i)=>i%4===3);
}

async function reopen(doc,board){
  const scratch=await fs.mkdtemp(path.join(run.path,'export-'));
  await exportLayeredImage(doc,{documentId:board,format:'psd'},{scratch});
  const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  await fs.copyFile(path.join(scratch,'output'),path.join(stage,'incoming'));
  return importLayeredImage(doc.id,{name:'silk.psd',format:'psd',revision:doc.revision},stage);
}

function compare(a,b){
  let max=0,count=0;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i]){
    count++;
    max=Math.max(max,Math.abs(a[i]-b[i]));
  }
  assert.deepEqual({max,count},{max:0,count:0});
}

try{
  let doc=await runPaintCommands(base,{revision:base.revision,operations:[
    op('create',{patch:{name:'M-01 丝印',width,height,bitDepth:16}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'丝印',maskEnabled:true,maskBase:0,
      maskRaster:{asset:marks,rect}}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect,opacity:1,color:'#fd692b',erase:false}}),
    op('stroke',{layerId:'ink',target:'mask',stroke:{uv:true,rect:[.45,.45,.55,.55],opacity:.72341,value:.52173}})
  ]});
  let board=documentId;
  const before=await samples(doc,board,'ink');
  const subByte=before.filter(v=>v%257).length;
  console.log({subByte,distinct:new Set(before).size});
  assert.ok(subByte>1000);
  compare(before,await samples(doc,board));
  for(let round=0;round<2;round++){
    const opened=await reopen(doc,board);
    doc=read(doc.id);
    board=opened.documentId;
    const image=doc.paint.imageDocuments[board];
    assert.equal(image.bitDepth,16);
    const layer=image.layers.find(l=>l.maskRaster);
    assert.ok(layer);
    compare(before,await samples(doc,board,layer.id));
    compare(before,await samples(doc,board));
  }
  console.log('PASS M-01 16-bit PSD mask, two round trips, standalone grayscale and composed alpha');
  // Separate from the PSD checks. The mask now requires reconstruction
  // between editing samples and must never pass through the byte preview.
  doc=await runPaintCommands(doc,{revision:doc.revision,operations:[
    op('updateLayer',{layerId:'ink',patch:{maskFeather:1.75,maskDensity:.83}}),
    op('resizeImage',{patch:{width:257,height:191}})
  ]});
  const resized=await samples(doc,documentId,'ink');
  const distinct=new Set(resized).size;
  console.log({resizedGrayLevels:distinct});
  assert.ok(distinct>256);
  compare(resized,await samples(doc,documentId));
  console.log('PASS M-01 resampled 16-bit density, feather, paint and bitmap');
}finally{await stop();}
