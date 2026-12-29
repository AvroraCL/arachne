import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {FloatType} from 'three';
import {EXRLoader} from 'three/addons/loaders/EXRLoader.js';
import {createTestRun} from './test-run-directory.mjs';
import sharp from 'sharp';
import {gunzipSync} from 'node:zlib';
import {unifyProjectImageColors} from '../public/image-color-spaces.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageDocumentInput,imageExportInput,imageNativeRegionInput} from '../paint.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {brushGridScale,documentFrame,previewDimensions} from '../public/image-document-size.mjs';

test('OpenEXR from a 16-bit board retains linear premultiplied RGB and alpha across ZIP blocks',async()=>{
  await using run=await createTestRun('drawing-exr-');
  const paint={layers:[],assets:{}},documentId='wide';
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
  edit({action:'create',patch:{width:32,height:20,bitDepth:16,colorSpace:'srgb'}});
  edit({action:'addLayer',kind:'shape',layerId:'ink',patch:{opacity:.5,shape:{kind:'rectangle',
    width:32,height:20,fill:'#ff0000',stroke:null,strokeWidth:0,cornerRadius:0}}});
  for(const bitDepth of [16,32]){
    const input=await imageExportInput({paint,revision:0},{documentId,revision:0,exr:{space:'lin_rec709_scene',bitDepth}});
    const exportExrFile=path.join(run.path,bitDepth+'.exr');
    execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify({...input,exportExrFile})});
    const bytes=await readFile(exportExrFile);
    const {width,height,data}=new EXRLoader().setDataType(FloatType).parse(
      bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    assert.deepEqual([width,height],[32,20]);
    for(const y of [1,10,18]){
      const start=(y*width+16)*4;
      assert.deepEqual(Array.from(data.slice(start,start+4)),[.5,0,0,.5]);
    }
  }
});

test('8-bit OpenEXR delivery keeps byte rounding and refuses to truncate an existing output',async()=>{
  await using run=await createTestRun('drawing-exr-byte-');
  const paint={layers:[],assets:{}},documentId='art';
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
  edit({action:'create',patch:{width:128,height:128,colorSpace:'srgb'}});
  edit({action:'addLayer',kind:'shape',layerId:'ink',patch:{opacity:.5,shape:{kind:'rectangle',
    width:128,height:128,fill:'#ff0000',stroke:null,strokeWidth:0,cornerRadius:0}}});
  const request=await imageExportInput({paint,revision:0},{documentId,revision:0,exr:{space:'lin_rec709_scene',bitDepth:32}});
  const exportExrFile=path.join(run.path,'output.exr');
  const save=()=>execFileSync(paintToolsExecutable(),['image-export'],{
    input:JSON.stringify({...request,exportExrFile}),stdio:'pipe'});
  save();
  const bytes=await readFile(exportExrFile);
  const {data}=new EXRLoader().setDataType(FloatType).parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  assert.equal(data[(64*128+64)*4+3],Math.fround(128/255));
  assert.throws(save);
  assert.deepEqual(await readFile(exportExrFile),bytes);
});

test('16-bit PNG converts legacy layers to the project profile without quantizing alpha',async()=>{
  for(const [source,target] of [['srgb','display-p3'],['display-p3','srgb'],['srgb','gray-g22'],['gray-g22','display-p3']]){
    const paint={layers:[],assets:{}},documentId='legacy';
    const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
    edit({action:'create',patch:{width:32,height:16,bitDepth:16,colorSpace:source}});
    edit({action:'addLayer',kind:'shape',layerId:'art',patch:{opacity:.5,shape:{kind:'rectangle',width:32,height:16,
      fill:source==='gray-g22'?'#808080':'#ff0000',stroke:null,strokeWidth:0,cornerRadius:0}}});
    unifyProjectImageColors(paint,target);
    const render=async pngDepth=>{
      const config=await imageExportInput({paint,revision:0},{documentId,revision:0,pngDepth});
      return execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(config)});
    };
    const narrow=await render(8),wide=await render();
    assert.deepEqual(await render(16),wide);
    assert.equal(wide[24],16);
    assert.equal(wide[25],target==='gray-g22'?4:6);
    assert.deepEqual((await sharp(wide).metadata()).icc,(await sharp(narrow).metadata()).icc);
    const raw=png=>sharp(png,{ignoreIcc:true}).ensureAlpha();
    const expected=await raw(narrow).raw().toBuffer();
    const data=await raw(wide).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const samples=new Uint16Array(data.buffer,data.byteOffset,data.byteLength/2);
    const center=(8*32+16)*4;
    assert.equal(samples[center+3],32768);
    for(let c=center;c<center+3;c++)assert.ok(Math.abs(samples[c]/257-expected[c])<2,source+' to '+target);
  }
});

test('4K tiled PNGs retain editing-grid rounding, profiles and transparent bytes',async()=>{
  const documentId='art';
  for(const colorSpace of ['srgb','linear','display-p3','gray-g22','rec709']){
    const paint={layers:[],assets:{}};
    const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
    edit({action:'create',patch:{width:4096,height:128,colorSpace}});
    edit({action:'addLayer',kind:'gradient',layerId:'ramp',patch:{gradient:{
      kind:'linear',start:[.22,.51],end:[.72,.5],colors:['#010101','#ededed'],alpha:[.3,.63]}}});
    edit({action:'addLayer',kind:'pixel',layerId:'ink'});
    edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,opacity:.65,
      color:'#b0b0b0',erase:false,rect:[.14,.497,.67,.506],feather:9}});
    edit({action:'transform',layerId:'ink',transform:{rect:[0,0,1,1],offset:[0,0],
      scale:[-.75,.97],angle:5,interpolation:'linear'}});
    const input=await imageExportInput({paint,revision:1},{documentId,revision:1,pngDepth:8});
    const png=overrides=>execFileSync(paintToolsExecutable(),['image-export'],{
      input:JSON.stringify({...input,...overrides}),maxBuffer:4*1024*1024});
    // An explicit output space uses the original framed exporter, even
    // when no profile conversion is necessary.
    const actual=png({});
    assert.equal(actual[24],8);
    assert.equal(actual[25],colorSpace.startsWith('gray-')?4:6);
    assert.ok(actual.equals(png({exportColorSpace:colorSpace})),colorSpace);
  }
});

test('raw RGBA planes preserve the editing quantizer, hidden colors and grayscale PNG layout',async()=>{
  const documentId='art',layerId='ink';
  for(const [width,colorSpace] of [[4096,'display-p3'],[8192,'srgb'],[4096,'gray-linear']]){
    const paint={layers:[],assets:{}};
    const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
    edit({action:'create',patch:{width,height:8,bitDepth:16,colorSpace}});
    edit({action:'addLayer',layerId,kind:'pixel'});
    for(const [x,opacity] of [[.125,.3],[.625,.001]]){
      edit({action:'stroke',target:'pixels',layerId,stroke:{uv:true,opacity,color:'#f33664',erase:false,
        rect:[x,0,x+.25,1]}});
    }
    for(const imageChannel of ['r','g','b','a']){
      const input=await imageExportInput({paint,revision:1},{documentId,revision:1,imageChannel});
      const bytes=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(input)});
      const image=sharp(bytes);
      const info=await image.metadata();
      assert.deepEqual([info.width,info.height,info.depth,info.channels,info.hasProfile],
        [width,8,'uchar',1,false]);
      const pixels=await image.greyscale().raw().toBuffer();
      assert.equal(pixels[0],0);
      assert.ok(pixels[width/4]>0);
      if(imageChannel==='a'){
        assert.equal(pixels[width/4],76,'use ties-to-even when opacity is 30%');
        assert.equal(pixels[width*3/4],0);
      }else{
        assert.equal(pixels[width/4],pixels[width*3/4],'keep color when tiny alpha rounds to zero');
      }
    }
  }
});

test('same-size linked boards retain native alpha, fine detail and nested 16-bit samples',async()=>{
  for(const [width,height,bitDepth] of [[128,64,16],[8192,128,16],[8192,128,8]]){
    const paint={layers:[],assets:{}},revision=0;
    const edit=(documentId,action,fields)=>imageDocumentOperation(paint,{op:'image',documentId,action,...fields});
    for(const id of ['source','copy','nested'])edit(id,'create',{patch:{width,height,bitDepth}});
    edit('source','addLayer',{kind:'gradient',layerId:'ramp',patch:{gradient:{
      kind:'linear',start:[0,0],end:[1,0],colors:['#000000','#ffffff'],alpha:[.5,.5]}}});
    edit('source','addLayer',{kind:'pixel',layerId:'ink'});
    edit('source','stroke',{target:'pixels',layerId:'ink',stroke:{uv:true,opacity:1,color:'#ff3122',erase:false,
      rect:[.5-1/8192,0,.5+1/8192,1]}});
    edit('source','updateLayer',{layerId:'ink',patch:{locked:true}});
    edit('source','placeDocument',{target:'copy',newLayerId:'a'});
    edit('copy','placeDocument',{target:'nested',newLayerId:'b'});
    const doc=JSON.parse(JSON.stringify({paint,revision}));
    const invoke=(cmd,input)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(input)});
    const png=async documentId=>invoke('image-export',await imageExportInput(doc,{documentId,revision}));
    const original=await png('source');
    for(const id of ['copy','nested']){
      const image=await png(id);
      assert.ok(original.equals(image),id+' at '+width+' px, '+bitDepth+' bits');
    }
    if(width>4096){
      const sample=documentId=>invoke('image-preview',imageNativeRegionInput(doc,{
        documentId,revision,nativeRegion:[4090,56,12,16]}));
      const detail=sample('source');
      assert.equal(detail[0],78);
      assert.ok(detail.equals(sample('nested')));
      assert.equal(detail[1+4*6+3],255,'last pixel of the mark remains opaque');
      assert.equal(detail[1+4*7+3],128,'next pixel remains translucent');
      const preview=invoke('image-preview',imageDocumentInput(doc,{revision,documentId:'nested',resolution:256}));
      assert.equal(preview.length,256*256*4);
      assert.equal(preview[(128*256+64)*4+3],128,'preview keeps half transparency');
      assert.equal(preview[3],0,'preview keeps the non-square board extent');
    }
    // An edited intermediate link must still be composited.
    imageDocumentOperation(doc.paint,{op:'image',documentId:'copy',action:'updateLayer',
      layerId:'a',patch:{opacity:.5}});
    const faded=await png('copy');
    assert.ok(!faded.equals(original));
    assert.ok(faded.equals(await png('nested')));
  }
});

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

test('high resolution drawing regions match export at odd origins and across tile edges',async()=>{
  const {detailRegions}=await import('../public/image-native-detail.mjs');
  const paint={layers:[],assets:{}};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:4097,height:32}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  const image=paint.imageDocuments.art,[x,y]=documentFrame(image);
  assert.equal(brushGridScale(image),.5);
  assert.equal(brushGridScale({width:4096,height:32}),1);
  const boxes=detailRegions(image,[[x,x+2049],[y,y+16]]);
  assert.deepEqual(boxes,[[0,0,1280,32],[1280,0,1280,32],[2560,0,1280,32],[3840,0,257,32]]);
  assert.deepEqual(detailRegions(image,[[0,1],[0,1]]),[]);
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[[.5,.5]],radius:8/8192,
    opacity:1,hardness:1,flow:1,spacing:.18,color:'#ff0000',erase:false}});
  const doc={paint,revision:1},origin={documentId:'art',revision:1};
  const config=await imageExportInput(doc,origin,{});
  const png=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(config)});
  const region=nativeRegion=>imageNativeRegionInput(doc,{...origin,nativeRegion});
  for(const invalid of [[4096,0,2,1],[0,0,1537,1],[0,-1,4,1],[0,0,1.5,1],[0,0,1]])
    assert.throws(()=>region(invalid),/原生预览范围/);
  for(const box of [[2029,1,35,29],[2048,1,17,29],[4066,10,31,22]]){
    const [left,top,width,height]=box;
    const expected=await sharp(png).extract({left,top,width,height}).ensureAlpha().raw().toBuffer();
    if(left===2029)assert.ok(expected.some(byte=>byte>0));
    const bytes=execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(region(box))});
    assert.equal(bytes[0],78);
    assert.deepEqual(bytes.subarray(1),expected);
  }
});

test('stacked spatial filters on both sides of a tile boundary match full density output',async()=>{
  const paint={layers:[],assets:{}};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:4096,height:256}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[[.493,.5],[.501,.504]],radius:13/4096,
    opacity:.82,hardness:1,flow:1,spacing:.18,color:'#fe5b33',erase:false}});
  for(const adjustment of [{type:'gaussianBlur',radius:12.3},{type:'unsharpMask',radius:4.7,amount:135,threshold:1}])
    edit({action:'addLayer',kind:'adjustment',layerId:adjustment.type,patch:{adjustment}});
  const doc={paint,revision:1},origin={documentId:'art',revision:1};
  const config=await imageExportInput(doc,origin,{});
  const invoke=(command,data)=>execFileSync(paintToolsExecutable(),[command],{input:JSON.stringify(data),maxBuffer:4*1024*1024});
  const png=invoke('image-export',config);
  for(const left of [1792,2048]){
    const expected=await sharp(png).extract({left,top:0,width:256,height:256}).ensureAlpha().raw().toBuffer();
    assert.ok(expected.some(b=>b>0));
    const tile=invoke('image-preview',{...config,liveResolution:256,imageWindow:[left,1920,256],imageWindowOnly:true});
    assert.equal(tile[0],87);
    assert.ok(tile.subarray(1).equals(expected),'filtered window at '+left);
  }
  // A filter stack beyond the maximum halo still falls back without rendering a partial result.
  const oversized=structuredClone(config);
  oversized.paint.imageDocuments.art.layers.push({...paint.imageDocuments.art.layers.at(-1),
    id:'extra',adjustment:{type:'gaussianBlur',radius:256}});
  assert.equal(invoke('image-preview',{...oversized,liveResolution:256,imageWindow:[1024,1024,2048],imageWindowOnly:true}).length,0);
  const image=paint.imageDocuments.art;
  image.width=8192;image.height=512;
  const high=await imageExportInput(doc,origin,{});
  const highPNG=invoke('image-export',high);
  const crop=await sharp(highPNG).extract({left:4095,top:159,width:96,height:192}).ensureAlpha().raw().toBuffer();
  const native=invoke('image-preview',imageNativeRegionInput(doc,{...origin,nativeRegion:[4095,159,96,192]}));
  assert.ok(crop.some(b=>b>0));
  assert.equal(native[0],78);
  assert.ok(native.subarray(1).equals(crop),'8K filtered detail at an odd origin');
});

test('transformed masks sample the original ink across displaced and warped window edges',async()=>{
  const {imageLivePatchPlan}=await import('../public/image-layout.mjs');
  const paint={layers:[],assets:{}};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:4096,height:512}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  const image=paint.imageDocuments.art,layer=image.layers[0];
  layer.strokes=[{uv:true,rect:[.31,.4,.7,.6],color:'#ee7711',opacity:1,erase:false}];
  const identity=[1,0,0,1,0,0];
  const space=[.89,.38,-.24,1.02,.228,-.20];
  const placement=[.35,0,0,.31,.325,.345];
  const to={mode:'smooth',u:[0,.5,1],v:[0,.5,1],points:[
    [0,0],[.5,0],[1,0],[0,.5],[.38,.61],[1,.5],[0,1],[.5,1],[1,1]]};
  Object.assign(layer,{maskEnabled:true,maskBase:0,maskDensity:.83,maskTransform:space,maskFeather:3.6,
    maskStrokes:[{uv:true,rect:[.41,.48,.51,.55],value:1,opacity:.85},
      {uv:true,stamps:[[.48,.5],[.5,.52]],radius:.016,hardness:.9,spacing:.12,flow:.8,value:0,opacity:.5}]});
  const invoke=(cmd,input)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(input),maxBuffer:16*1024*1024});
  for(const warped of [false,true]){
    if(warped){
      layer.maskWarpSteps=[{space:identity,placement,to}];
      layer.maskStrokes.push({uv:true,rect:[.493,.48,.51,.51],maskWarpIndex:1,maskSpace:space,value:.16,opacity:.6});
    }
    assert.equal(imageLivePatchPlan({...image}).localEdits,true);
    const config=await imageExportInput({paint,revision:1},{revision:1,documentId:'art'},{});
    const png=invoke('image-export',config);
    for(const left of [1792,2048]){
      const expected=await sharp(png).extract({left,top:128,width:256,height:256}).ensureAlpha().raw().toBuffer();
      assert.ok(expected.some(Boolean));
      const window=invoke('image-preview',{...config,liveResolution:256,imageWindow:[left,1920,256],imageWindowOnly:true});
      assert.equal(window[0],87);
      assert.ok(window.subarray(1).equals(expected),'window mismatch at '+left+', warped='+warped);
    }
  }
});


test('native tile budget includes layer effects and feather but skips hidden folders',async()=>{
  const {imageLivePatchPlan}=await import('../public/image-layout.mjs');
  const shadow={enabled:true,x:18,y:13,blur:5};
  const blur={id:'soft',kind:'adjustment',adjustment:{type:'gaussianBlur',radius:256}};
  const ink={id:'ink',kind:'image',styles:{shadow},maskFeather:1.25};
  const tile=(...layers)=>imageLivePatchPlan({width:8192,height:2048,layers}).detailTile;
  assert.equal(tile(ink),1280);
  assert.equal(tile(blur),1022);
  // 35 editing pixels for the shifted shadow and 5 for the feather.
  assert.equal(tile(ink,blur),1022-4*(35+5));
  assert.equal(tile({...ink,styles:{...ink.styles,outline:{enabled:true,width:1.5}}},blur),854);
  assert.equal(tile({...ink,opacity:0},blur),1022);
  assert.equal(tile({id:'hidden',kind:'group',visible:false},{...ink,parentId:'hidden'},blur),1022);
});

test('maximum blur keeps the full halo on a wide draft and odd-origin native detail',async()=>{
  const {imageLivePatchPlan}=await import('../public/image-layout.mjs');
  const {detailRegions}=await import('../public/image-native-detail.mjs');
  for(const scale of [1,2]){
    const paint={layers:[],assets:{}};
    const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
    edit({action:'create',patch:{width:4096*scale,height:256*scale}});
    edit({action:'addLayer',kind:'pixel',layerId:'ink'});
    edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[[.494,.503],[.515,.507]],radius:96/4096,
      opacity:.82,hardness:1,flow:1,spacing:.18,color:'#fe5b33',erase:false}});
    edit({action:'addLayer',kind:'adjustment',layerId:'blur',patch:{adjustment:{type:'gaussianBlur',radius:256}}});
    const image=paint.imageDocuments.art;
    const {detailTile}=imageLivePatchPlan(image);
    assert.equal(detailTile,1022);
    const doc={paint,revision:1},origin={documentId:'art',revision:1};
    const config=await imageExportInput(doc,origin,{});
    const invoke=(command,data)=>execFileSync(paintToolsExecutable(),[command],{input:JSON.stringify(data),maxBuffer:12*1024*1024});
    const png=invoke('image-export',config);
    if(scale===1){
      const tile=invoke('image-preview',{...config,liveResolution:256,imageWindow:[1280,1280,1536],imageWindowOnly:true});
      assert.equal(tile[0],87);
      const expected=await sharp(png).extract({left:1280,top:0,width:1536,height:256}).ensureAlpha().raw().toBuffer();
      assert.ok(expected.some(b=>b));
      assert.ok(tile.subarray(1+640*1536*4,1+896*1536*4).equals(expected));
    }else{
      const boxes=detailRegions(image,[[1792.5,2360],[1920.5,2090]],detailTile);
      assert.deepEqual(boxes[0],[3585,1,1022,339]);
      for(const nativeRegion of boxes){
        const [left,top,width,height]=nativeRegion;
        const expected=await sharp(png).extract({left,top,width,height}).ensureAlpha().raw().toBuffer();
        const tile=invoke('image-preview',imageNativeRegionInput(doc,{...origin,nativeRegion}));
        assert.equal(tile[0],78);
        assert.ok(expected.some(b=>b));
        assert.ok(tile.subarray(1).equals(expected));
      }
    }
  }
});

test('dropper windows and partial move strips preserve blur, masks and samples against the editing-grid edge',async()=>{
  const paint={layers:[],assets:{}},doc={paint,revision:1},request={revision:1,documentId:'art'};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:4096,height:256}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  edit({action:'stroke',layerId:'ink',target:'pixels',stroke:{uv:true,stamps:[[.5,.5],[.99,.5],[1,.5]],
    radius:28/4096,opacity:.92,hardness:.73,spacing:.18,flow:.7,color:'#e53b26',erase:false}});
  edit({action:'addLayer',kind:'adjustment',layerId:'blur',patch:{adjustment:{type:'gaussianBlur',radius:12.25}}});
  Object.assign(paint.imageDocuments.art.layers.at(-1),{opacity:.75,maskEnabled:true,maskBase:.6});
  const invoke=(cmd,input)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(input),maxBuffer:8388608});
  const png=invoke('image-export',await imageExportInput(doc,request,{}));
  const plain={...doc,paint:structuredClone(paint)};plain.paint.imageDocuments.art.layers.pop();
  const ink=invoke('image-export',await imageExportInput(plain,request,{}));
  for(const window of [[2048,2048,1,1],[4095,2048,1,1],[4045,1998,51,101],[3071,2041,1025,13]]){
    const [left,top,width,height]=window;
    const query={...request,window,windowOnly:true,...(width<=101?{sampleScope:'merged'}:{isolatedImageLayer:'ink'})};
    const tile=invoke('image-preview',imageDocumentInput(doc,query));
    const expected=await sharp(width<=101?png:ink).extract({left,top:top-1920,width,height}).ensureAlpha().raw().toBuffer();
    const saved={...request,window,windowOnly:true,documentView:true};
    const merged=invoke('image-preview',imageDocumentInput(doc,saved));
    const composite=await sharp(png).extract({left,top:top-1920,width,height}).ensureAlpha().raw().toBuffer();
    assert.equal(merged[0],87);
    assert.ok(merged.subarray(1).equals(composite),'saved strip mismatch at '+window);
    assert.throws(()=>imageDocumentInput(doc,{...saved,inspectMask:'ink'}),/局部预览范围无效/);
    assert.equal(tile[0],87);assert.ok(expected.some(Boolean));
    assert.ok(tile.subarray(1).equals(expected),'dropper mismatch at '+window);
  }
});

test('sparse blur tracks all ink layers and leaves masked or translucent stacks exact',async()=>{
  const paint={layers:[],assets:{}};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:4096,height:512}});
  for(const [layerId,v] of [['upper',.535],['lower',.465]]){
    edit({action:'addLayer',kind:'pixel',layerId});
    edit({action:'stroke',target:'pixels',layerId,stroke:{uv:true,stamps:[[.49,v],[.51,v]],radius:45/4096,
      opacity:.82,hardness:1,flow:1,spacing:.18,color:'#fe5b33',erase:false}});
  }
  edit({action:'addLayer',kind:'adjustment',layerId:'blur',patch:{adjustment:{type:'gaussianBlur',radius:80.5}}});
  const filter=paint.imageDocuments.art.layers.at(-1);
  const invoke=(cmd,input)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(input),maxBuffer:16*1024*1024});
  for(const patch of [{},{opacity:.6,maskEnabled:true,maskBase:.4}]){
    Object.assign(filter,patch);
    const input=await imageExportInput({paint,revision:1},{documentId:'art',revision:1},{});
    const png=invoke('image-export',input);
    for(const top of [0,256]){
      const expected=await sharp(png).extract({left:1920,top,width:256,height:256}).ensureAlpha().raw().toBuffer();
      const tile=invoke('image-preview',{...input,liveResolution:256,imageWindow:[1920,1792+top,256],imageWindowOnly:true});
      assert.equal(tile[0],87);
      assert.ok(expected.some(Boolean)&&tile.subarray(1).equals(expected));
    }
  }
});

test('tiled ICC copies preserve transparent ink and row order across 8K tile boundaries',async()=>{
  const paint={layers:[],assets:{}},documentId='art',doc={paint,revision:1};
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
  edit({action:'create',patch:{width:8192,height:36}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  for(const [rect,color] of [[[0,0,.5,.5],'#de5029'],[[.5,.5,1,1],'#1562ea']]){
    edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,rect,opacity:.68,color,erase:false}});
  }
  const input=await imageExportInput(doc,{revision:1,documentId},{});
  const exportProfile={file:path.resolve(import.meta.dirname,'../public/color-profiles/DisplayP3-v4.icc'),
    mode:'RGB',intent:'relative'};
  const copy=async(width,height)=>{
    const request=structuredClone(input);
    Object.assign(request.paint.imageDocuments.art,{width,height,frame:undefined});
    const png=execFileSync(paintToolsExecutable(),['image-export'],{
      input:JSON.stringify({...request,exportProfile}),maxBuffer:2*1024*1024});
    const {info,data}=await sharp(png,{ignoreIcc:true}).raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height,info.channels],[width,height,4]);
    return (x,y)=>data.readUInt32BE((y*width+x)*4);
  };
  const full=await copy(8192,36),reference=await copy(2,2);
  assert.notEqual(reference(0,0),reference(1,1));
  for(const y of [0,17,18,35]){
    for(let x=0;x<8192;x++)assert.equal(full(x,y),reference(x>>12,y<18?0:1));
  }
});

test('resized and cropped eyedropper regions match exported pixels at fractional borders',async()=>{
  const {drawingSampleRegion}=await import('../public/drawing-sampler.mjs');
  const paint={layers:[],assets:{}},doc={paint,revision:1},origin={documentId:'art',revision:1};
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId:'art',...op});
  edit({action:'create',patch:{width:111,height:75}});
  const initial=paint.imageDocuments.art,[left,top]=documentFrame(initial);
  assert.deepEqual(drawingSampleRegion(initial,{u:left/4096,v:top/4096},50),
    {native:false,region:[left,top,51,51],cx:left,cy:top});
  edit({action:'addLayer',kind:'gradient',layerId:'ink',patch:{gradient:{
    kind:'linear',start:[.49,.49],end:[.51,.51],colors:['#e43606','#102bba'],alpha:[.13,.8]}}});
  edit({action:'resizeImage',patch:{width:557,height:379}});
  const invoke=(cmd,input)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(input),maxBuffer:4*1024*1024});
  for(const crop of [false,true]){
    if(crop)edit({action:'cropCanvas',patch:{left:1,top:1,width:539,height:340}});
    const image=paint.imageDocuments.art,{width:w,height:h}=image;
    const [x,y,fw,fh]=documentFrame(image);
    assert.deepEqual(drawingSampleRegion(image,{u:x/4096,v:y/4096},50),
      {native:true,region:[0,0,51,51],cx:0,cy:0});
    assert.deepEqual(drawingSampleRegion(image,{u:(x+fw)/4096,v:(y+fh)/4096},50),
      {native:true,region:[w-51,h-51,51,51],cx:w-1,cy:h-1});
    const png=invoke('image-export',await imageExportInput(doc,origin,{}));
    for(const nativeRegion of [[0,0,51,51],[w-51,h-51,51,51],[202,137,101,101],[250,175,1,1]]){
      const [left,top,width,height]=nativeRegion;
      const input=imageNativeRegionInput(doc,{...origin,nativeRegion,exactSample:true,sampleScope:'merged'});
      const reply=invoke('image-preview',input);
      const expected=await sharp(png).extract({left,top,width,height}).ensureAlpha().raw().toBuffer();
      assert.equal(reply[0],78);
      assert.ok(reply.subarray(1).equals(expected),`sample ${nativeRegion} of ${w}x${h}`);
    }
  }
});

test('dropper fetches exact 8K edge pixels for each scope without resizing the document',async()=>{
  const {sampleImagePixel}=await import('../public/uv-selection-geometry.mjs');
  const paint={layers:[],assets:{}},doc={paint,revision:1};
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId:'art',...op});
  edit({action:'create',patch:{width:8192,height:32}});
  for(const [layerId,color,radius] of [['bottom','#ff0000',7],['top','#0000ff',3]]){
    edit({action:'addLayer',kind:'pixel',layerId});
    edit({action:'stroke',target:'pixels',layerId,stroke:{uv:true,stamps:[[.5,.5]],radius:radius/8192,
      opacity:1,hardness:1,flow:1,spacing:.18,color,erase:false}});
  }
  const sample=(scope,x)=>{
    const input=imageNativeRegionInput(doc,{revision:1,documentId:'art',nativeRegion:[4096+x,16,1,1],
      ...(scope==='layer'?{isolatedImageLayer:'bottom'}:{sampleScope:scope,sampleLayer:'bottom'})});
    const reply=execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(input)});
    assert.equal(reply.length,5);
    return sampleImagePixel(reply.subarray(1),[1,1],[0,0,1,1],.5,.5);
  };
  for(const scope of ['layer','below','belowRaw','merged','visibleRaw']){
    assert.equal(sample(scope,6),'#ff0000');
    assert.equal(sample(scope,7),null);
    assert.equal(sample(scope,0),['merged','visibleRaw'].includes(scope)?'#0000ff':'#ff0000');
  }
  const pixels=new Uint8Array(101*101*4).fill(255);
  pixels.set([0,0,0,255],5100*4);
  assert.equal(sampleImagePixel(pixels,[101,101],[0,0,1,1],.5,.5,50),'#ffffff');
});

test('8K half-pixel brush makes a continuous hairline and stays sampleable after a transform',()=>{
  const paint={layers:[],assets:{}},doc={paint,revision:1};
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId:'art',...op});
  edit({action:'create',patch:{width:8192,height:32}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[[.5,.5],[.5+20/8192,.5]],radius:.5/8192,
    opacity:1,hardness:1,flow:1,spacing:.18,color:'#ff0000',erase:false}});
  const read=(x,exactSample)=>execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(
    imageNativeRegionInput(doc,{revision:1,documentId:'art',sampleScope:'merged',nativeRegion:[x,16,20,1],exactSample}))});
  const expected=Buffer.from('4e'+'ff0000ff'.repeat(20),'hex');
  assert.deepEqual(read(4096,true),expected);
  edit({action:'transform',layerId:'ink',transform:{rect:[0,0,1,1],offset:[4/8192,0],scale:[1,1],angle:0,interpolation:'nearest'}});
  assert.deepEqual(read(4100,false),expected);
  assert.deepEqual(read(4100,true),expected);
});

test('stretched pen strokes and thin rectangles match analytic pixel overlap in both axes at 8K',()=>{
  for(const rotation of [0,90])for(const shift of [.25,.5,.75])for(const path of [false,true]){
    const paint={layers:[],assets:{}},documentId='art',revision=1;
    const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
    edit({action:'create',patch:{width:8192,height:128,bitDepth:16}});
    const shape=path?{kind:'path',width:32,height:32,cornerRadius:0,stroke:'#ff0000',strokeWidth:.0625,
      fill:null,geometry:{closed:false,anchors:[{point:[.5,0]},{point:[.5,1]}]}}:
      {kind:'rectangle',width:1,height:1,cornerRadius:0,fill:'#ff0000',stroke:null,strokeWidth:0};
    edit({action:'addLayer',kind:'shape',layerId:'ink',patch:{shape,rotation,
      x:.5+(rotation?0:shift/8192),y:.5+(rotation?shift/8192:0),
      scale:(path?32:1)/4096,stretch:path?[-8,.125]:[-.125,4]}});
    const input=imageNativeRegionInput({paint,revision},{documentId,revision,
      nativeRegion:[4092,61,8,6],sampleScope:'merged',exactSample:true});
    const raw=execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(input)});
    assert.equal(raw[0],78);
    const half=path?.5:.125;
    for(let row=0;row<6;row++)for(let col=0;col<8;col++){
      const n=rotation?row-3:col-4;
      const overlap=Math.max(0,Math.min(n+1,shift+half)-Math.max(n,shift-half));
      assert.equal(raw[1+(row*8+col)*4+3],Math.round(255*overlap),[shape.kind,rotation,shift,col,row].join('/'));
    }
  }
});

function nativeSelectionBoard(){
  const paint={layers:[],assets:{}};
  const origin={documentId:'art',revision:1},doc={paint,revision:1};
  const edit=operation=>imageDocumentOperation(paint,{op:'image',documentId:'art',...operation});
  edit({action:'create',patch:{width:8192,height:128,bitDepth:16}});
  const invoke=(cmd,data)=>execFileSync(paintToolsExecutable(),[cmd],{input:JSON.stringify(data),maxBuffer:8*1024*1024});
  const check=async regions=>{
    const png=invoke('image-export',await imageExportInput(doc,{...origin,pngDepth:8}));
    for(const nativeRegion of regions){
      const [left,top,width,height]=nativeRegion;
      const tile=invoke('image-preview',imageNativeRegionInput(doc,{...origin,nativeRegion}));
      const crop=await sharp(png).extract({left,top,width,height}).ensureAlpha().raw().toBuffer();
      assert.equal(tile[0],78);
      assert.ok(crop.some((value,i)=>i%4===3&&value>0&&value<255));
      assert.ok(tile.subarray(1).equals(crop),'native detail mismatch at '+nativeRegion);
    }
  };
  return {paint,edit,check};
}

test('native zoom retains a feathered fill across the 8K export tile boundary',async()=>{
  const {edit,check}=nativeSelectionBoard();
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,rect:[.49,.497,.5,.503],
    feather:5,color:'#ff0000',opacity:1,erase:false}});
  await check([[4061,23,79,89],[4096,35,41,44]]);
});

test('feathered freehand ink and mapped mask strokes keep exact native edges under a shadow',async()=>{
  const {paint,edit,check}=nativeSelectionBoard();
  edit({action:'addLayer',kind:'pixel',layerId:'ink',patch:{maskEnabled:true,maskBase:1,maskFeather:2,
    styles:{shadow:{enabled:true,color:'#080b17',opacity:66,x:9,y:5,blur:3}}}});
  const geometry={uv:true,opacity:.81,flow:.36,spacing:.18,hardness:.78,radius:31/8192,
    stamps:[[0,.501],[.5,.498],[1,.503]],feather:6,clip:[0,.49,1,.501]};
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{...geometry,color:'#ef6b41',erase:false}});
  edit({action:'stroke',target:'mask',layerId:'ink',stroke:{...geometry,clip:[.003,.50,.998,.512],value:.1}});
  const layer=paint.imageDocuments.art.layers[0];
  for(const transform of [undefined,[1,0,0,1,.00031,.00011],[1.01,-.01,.01,.95,-.01,.03]]){
    layer.maskTransform=transform;
    await check([0,4071,4096,8095].map(x=>[x,17,97,83]));
  }
});

test('native detail follows distant, fractional and reversed pixel moves without losing the original feather',async()=>{
  const {edit,check}=nativeSelectionBoard();
  const layerId='ink';
  edit({action:'addLayer',kind:'pixel',layerId});
  edit({action:'stroke',target:'pixels',layerId,stroke:{uv:true,rect:[.22,.481,.28,.515],feather:8,
    color:'#9c804c',opacity:.67,erase:false}});
  const move=(x,y)=>edit({action:'transform',layerId,transform:{rect:[0,0,1,1],offset:[x/8192,y/8192],
    scale:[1,1],angle:0,interpolation:'linear'}});
  const edge=1802;
  move(2048.5,5.75);
  await check([[edge+1993,17,85,91],[4096,9,71,81]]);
  move(-1024.25,-13.25);
  await check([[edge+996,17,91,91]]);
  move(-1024.25,7.5);
  await check([[edge-27,17,87,91]]);
});

test('8K whole-layer scaling, rotation and mirroring keep local brush detail and bounded footprints',async()=>{
  const {paint,edit,check}=nativeSelectionBoard();
  const layerId='ink';
  edit({action:'addLayer',kind:'pixel',layerId});
  edit({action:'stroke',target:'pixels',layerId,stroke:{uv:true,rect:[.45,.48,.55,.52],feather:6,
    color:'#4789dc',opacity:.67,erase:false}});
  const strokes=paint.imageDocuments.art.layers[0].strokes;
  for(const [scale,angle,interpolation] of [[[-1,1],90,'nearest'],[[.53,.84],-37,'linear'],[[1.45,-.6],11,'linear']]){
    strokes.push({transformUV:{rect:[0,0,1,1],offset:[17.5/8192,0],scale,angle,interpolation}});
    await check([[4025,0,71,128],[4096,5,91,121],[4095,53,5,17]]);
    strokes.pop();
  }
  // The inverse of this odd-sized crop spans more than one source
  // window. Its internal seams cross non-empty, partially transparent ink.
  strokes.push({transformUV:{rect:[0,0,1,1],offset:[0,0],scale:[.16,-.16],angle:19,interpolation:'linear'}});
  await check([[3825,0,799,128],[4051,2,119,125]]);
  strokes.pop();
  strokes.push({transformUV:{rect:[0,0,1,1],offset:[0,0],scale:[.05,.05],angle:0,interpolation:'linear'}});
  const preview=nativeRegion=>execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(
    imageNativeRegionInput({paint,revision:1},{revision:1,documentId:'art',nativeRegion}))});
  assert.equal(preview([3996,0,200,128]).length,0,'oversized source must not flatten the whole board for zoom');
  assert.equal(preview([4096,64,1,1]).length,5,'a tiny footprint still fits');
});

test('painting, erasing and clearing after a transform use destination UV even outside the transformed layer',async()=>{
  const {edit,check}=nativeSelectionBoard();
  const layerId='ink';
  edit({action:'addLayer',kind:'pixel',layerId});
  const dab={uv:true,opacity:.65,erase:false,color:'#4789dc'};
  const add=stroke=>edit({action:'stroke',target:'pixels',layerId,stroke:{...dab,...stroke}});
  add({rect:[.45,.48,.55,.52],feather:6});
  edit({action:'transform',layerId,transform:{rect:[0,0,1,1],offset:[0,0],scale:[-.22,.22],angle:19,interpolation:'linear'}});
  const center=[[4095,53,5,17],[3661,0,839,128],[4078,17,97,83]];
  add({rect:[.001,.493,.502,.508],color:'#f19566',feather:5});
  await check([...center,[0,0,153,128]]);
  add({stamps:[[.45,.497],[.55,.505]],radius:18/8192,opacity:.8,hardness:.8,flow:1,spacing:.18,
    clip:[.475,.477,.502,.509],feather:5,erase:true});
  edit({action:'clear',layerId,rect:[.499,.498,.525,.52],feather:7});
  await check([...center,[0,0,153,128]]);
});

test('rotated 4K paint stays available as a brush backdrop, filtered strip and single editing pixel',async()=>{
  const paint={layers:[],assets:{}};
  const layerId='ink',documentId='art';
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
  edit({action:'create',patch:{width:4096,height:256}});
  edit({action:'addLayer',kind:'pixel',layerId});
  const stroke={uv:true,opacity:.71,color:'#bacfee',erase:false,rect:[.33,.39,.63,.58],feather:6};
  edit({action:'stroke',layerId,target:'pixels',stroke});
  edit({action:'transform',layerId,transform:{rect:[0,0,1,1],offset:[0,0],scale:[-.35,.27],angle:19,interpolation:'linear'}});
  edit({action:'stroke',layerId,target:'pixels',stroke:{...stroke,rect:[.47,.493,.502,.53],color:'#ff6c41'}});
  edit({action:'clear',layerId,rect:[.499,.498,.525,.52],feather:7});
  const config=await imageExportInput({paint,revision:1},{documentId,revision:1});
  const invoke=(command,opts)=>execFileSync(paintToolsExecutable(),[command],{input:JSON.stringify({...config,...opts}),maxBuffer:8*1024*1024});
  const request={liveResolution:256,imageBrushTile:{window:[1792,1792,512],layerId}};
  const packet=invoke('image-preview',request);
  assert.ok(packet.length>0,'brush backdrop was unavailable');
  const backdrop=gunzipSync(packet);
  assert.equal(backdrop.readUInt32LE(0),0);
  assert.ok(backdrop.subarray(4).some(x=>x>0));
  config.paint.imageDocuments.art.layers.push({id:'blur',kind:'adjustment',visible:true,
    maskEnabled:false,opacity:1,blend:'normal',adjustment:{type:'gaussianBlur',radius:5.5}});
  const png=invoke('image-export',{pngDepth:8});
  for(const imageWindow of [[2048,2048,1,1],[1901,1984,339,91],[1920,1920,256]]){
    const [left,y,width,height=width]=imageWindow;
    const expected=await sharp(png).extract({left,top:y-1920,width,height}).ensureAlpha().raw().toBuffer();
    assert.ok(expected.some(b=>b>0));
    const tile=invoke('image-preview',{liveResolution:256,imageWindow,imageWindowOnly:true});
    assert.equal(tile[0],87);
    // Box blur accumulates the full row for PNGs. Window starts can
    // change hidden RGB where alpha rounds to zero. Every alpha and all
    // visible color bytes must still agree exactly.
    assert.equal(tile.length,1+expected.length);
    assert.ok(expected.every((v,i)=>tile[1+i]===v||((i&3)!==3&&expected[i|3]===0)),
      'filtered editing grid at '+imageWindow);
  }
});

test('native gradient detail keeps feathered color and mask clips across adjoining 8K regions',async()=>{
  const {paint,edit,check}=nativeSelectionBoard();
  const ramp={kind:'linear',start:[.25,.48],end:[.76,.59],colors:['#f58967','#5d3daf'],alpha:[1,.38]};
  const maskGradient={kind:'radial',start:[.55,.49],end:[.35,.41],colors:['#151515','#ededed'],
    alpha:[.75,.31],clip:[.39,.401,.502,.602],feather:12};
  edit({action:'addLayer',kind:'gradient',layerId:'ramp',patch:{maskEnabled:true,maskBase:.6,maskFeather:2,
    gradient:{...ramp,clip:[.0001,.47,.9999,.503],feather:9},maskGradient}});
  for(const moved of [false,true]){
    if(moved)Object.assign(paint.imageDocuments.art.layers[0],{gradient:ramp,gradientTransform:[.9,.07,-.03,.81,.052,.07]});
    await check([0,4069,4096,8063].map(x=>[x,13,129,101]));
  }
});

test('8K transformed gradient samples its original polygon and feather in both neighboring tiles',async()=>{
  const {paint,edit,check}=nativeSelectionBoard();
  edit({action:'addLayer',kind:'gradient',layerId:'ramp',patch:{gradient:{
    kind:'linear',start:[.25,.48],end:[.76,.59],colors:['#f58967','#5d3daf'],alpha:[.8,.38],
    clip:[.35,.42,.65,.58],polygon:[[.35,.42],[.65,.58],[.35,.58]],feather:9
  }}});
  const layer=paint.imageDocuments.art.layers[0];
  for(const gradientTransform of [[.9,.07,-.03,.81,.065,.06],[-1,0,0,1,1,0]]){
    layer.gradientTransform=gradientTransform;
    await check([[4009,9,87,81],[4096,9,97,81],[4095,63,3,3]]);
  }
});

test('affine and warped mask gradient clips keep the original nearest coverage at 8K',async()=>{
  const {imageLivePatchPlan}=await import('../public/image-layout.mjs');
  const {paint,edit,check}=nativeSelectionBoard();
  const maskGradient={kind:'radial',start:[.5,.52],end:[.35,.41],colors:['#151515','#ededed'],
    alpha:[.95,.88],clip:[.42,.4,.50,.6]};
  edit({action:'addLayer',kind:'pixel',layerId:'ink',patch:{maskEnabled:true,maskBase:.55,maskGradient}});
  edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,rect:[.3,.43,.7,.57],opacity:.83,color:'#af3689',erase:false}});
  const image=paint.imageDocuments.art,layer=image.layers[0],identity=[1,0,0,1,0,0];
  const placement=[.35,0,0,.31,.325,.345];
  const to={mode:'smooth',u:[0,.5,1],v:[0,.5,1],points:[
    [0,0],[.5,0],[1,0],[0,.5],[.502,.51],[1,.5],[0,1],[.5,1],[1,1]]};
  layer.maskTransform=[1.01,-.03,.03,.977,-.02,.0265];
  for(const warped of [false,true]){
    if(warped){
      layer.maskWarpSteps=[{space:identity,placement,to}];
      layer.maskFeather=2.4;
      layer.maskGradient={...maskGradient,feather:4};
    }
    assert.equal(imageLivePatchPlan({...image}).localEdits,true);
    await check([[4017,9,79,81],[4096,9,103,81],[4059,17,121,85]]);
  }
});

test('native zoom skips hidden stacks while a mask-only request can inspect their original pixels',()=>{
  const {paint,edit}=nativeSelectionBoard();
  const doc={paint,revision:1},origin={documentId:'art',revision:1,nativeRegion:[4063,23,79,83]};
  const layerId='ink';
  edit({action:'addLayer',kind:'pixel',layerId,patch:{maskEnabled:true,maskBase:0}});
  edit({action:'stroke',target:'mask',layerId,stroke:{uv:true,rect:[.5,.47,.5+1/8192,.53],opacity:1,value:1}});
  edit({action:'updateLayer',layerId,patch:{visible:false}});
  const preview=data=>execFileSync(paintToolsExecutable(),['image-preview'],{input:JSON.stringify(data)});
  const only=imageNativeRegionInput(doc,{...origin,inspectMask:layerId});
  assert.equal(only.paint.imageDocuments.art.layers[0].kind,undefined);
  const pixels=preview(only);
  assert.equal(pixels[0],78);
  assert.equal(pixels.length,1+79*83*4);
  assert.ok(pixels.subarray(1).every((v,i)=>v===(i%4===3||(i>>2)%79===33?255:0)));

  // Standalone renderer callers may submit the whole stack without the
  // workbench's visibility filtering. A hidden rotation needs no global replay.
  const input=imageNativeRegionInput(doc,origin);
  const group={id:'g',kind:'group',visible:false,opacity:1,blend:'normal',maskEnabled:false};
  const transformed={...group,id:'moved',kind:'pixel',parentId:'g',visible:true,strokes:[{
    transformUV:{rect:[.1,.1,.9,.9],offset:[.1,0],scale:[1,1],angle:31,interpolation:'nearest'}
  }]};
  const blank=preview(input);
  assert.equal(blank[0],78);
  input.paint.imageDocuments.art.layers=[group,transformed];
  assert.deepEqual(preview(input),blank);
  group.visible=true;
  group.opacity=0;
  assert.deepEqual(preview(input),blank);
});
