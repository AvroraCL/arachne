import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {compPreviewRequest} from '../public/drawing-comp-compare.mjs';
import {previewDimensions} from '../public/image-document-size.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageDocumentInput,livePaintInput} from '../paint.mjs';
import {livePaint,stopLivePaint} from '../paint-live.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

function scene(){
  const paint={layers:[],assets:{},base:{color:'#262a30',metallic:0,roughness:.46}};
  const edit=(action,patch,extra)=>imageDocumentOperation(paint,{op:'image',documentId:'doc',action,patch,...extra});
  edit('create',{width:2048,height:1024});
  edit('addLayer',{shape:{kind:'rectangle',width:320,height:192,fill:'#ee7700',stroke:null,strokeWidth:0,cornerRadius:0}},
    {kind:'shape',layerId:'box'});
  const settings={visibility:true,position:true,appearance:true};
  edit('saveComp',{...settings,name:'原稿'});
  edit('updateLayer',{x:.6,opacity:.5},{layerId:'box'});
  edit('saveComp',{...settings,name:'半透明'});
  edit('updateLayer',{visible:false},{layerId:'box'});
  return {id:'comp-preview',revision:3,paint};
}

test('comparing two comps and the canvas keeps the original image and revision intact',async t=>{
  const doc=scene(),original=structuredClone(doc);
  const plain=compPreviewRequest(3,'doc','');
  const inputs=['原稿','半透明',''].map(name=>{
    const request=compPreviewRequest(3,'doc',name);
    const input=imageDocumentInput(doc,request),applied=structuredClone(original);
    if(name)imageDocumentOperation(applied.paint,request.operation);
    assert.deepEqual(input,imageDocumentInput(applied,plain));
    assert.deepEqual(doc,original);
    return input;
  });
  if(!existsSync(paintToolsPath()))return;
  t.after(stopLivePaint);
  const [width,height]=previewDimensions(doc.paint.imageDocuments.doc,plain.resolution);
  const alpha=[];
  for(const input of inputs){
    const pixels=await livePaint(input);
    assert.equal(pixels.length,width*height*4);
    let max=0;
    for(let i=3;i<pixels.length;i+=4)max=Math.max(max,pixels[i]);
    alpha.push(max);
  }
  assert.deepEqual(alpha,[255,128,0]);
});

test('comp preview only accepts a named comp from the requested image at the current revision',()=>{
  const doc=scene(),original=structuredClone(doc),request=compPreviewRequest(3,'doc','原稿');
  const preview=patch=>imageDocumentInput(doc,{...request,operation:{...request.operation,...patch}});
  assert.throws(()=>preview({documentId:'other'}),/实时预览/);
  assert.throws(()=>preview({patch:{name:'原稿',appearance:false}}),/实时预览/);
  assert.throws(()=>preview({action:'removeComp'}),/实时预览/);
  assert.throws(()=>preview({patch:{name:'不存在'}}));
  assert.throws(()=>imageDocumentInput(doc,{...request,revision:1}));
  assert.throws(()=>livePaintInput(doc,request),/实时预览/);
  assert.deepEqual(doc,original);
});
