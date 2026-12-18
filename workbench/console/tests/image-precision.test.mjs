import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageExportInput} from '../paint.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {documentFrame,previewDimensions} from '../public/image-document-size.mjs';

test('8K gradient survives document reload with 8192 distinct samples across tile edges',async()=>{
  const paint={layers:[],assets:{}};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'test',...operation});
  edit({action:'create',patch:{width:8192,height:8,bitDepth:16,colorSpace:'linear'}});
  edit({action:'addLayer',kind:'gradient',layerId:'ramp',patch:{gradient:{
    kind:'linear',start:[0,0],end:[1,0],colors:['#000000','#ffffff'],alpha:[1,1]}}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  const doc=JSON.parse(JSON.stringify({paint,revision:0}));
  assert.deepEqual(documentFrame(doc.paint.imageDocuments.test),[0,2046,4096,4]);
  assert.deepEqual(previewDimensions(doc.paint.imageDocuments.test,4096),[4096,4]);
  const config=await imageExportInput(doc,{documentId:'test',revision:0},{});
  const png=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(config)});
  assert.equal(png[24],16);
  const rgb=await sharp(png).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  const samples=new Uint16Array(rgb.buffer,rgb.byteOffset,rgb.byteLength/2);
  assert.equal(samples.length,8192*8*4);
  for(let i=0;i<8192;i++)assert.equal(samples[i*4],Math.round((i+.5)*65535/8192));
  assert.throws(()=>edit({action:'create',documentId:'big',patch:{width:8193,height:4}}));
  assert.throws(()=>edit({action:'create',documentId:'bad',patch:{bitDepth:15}}));
});
