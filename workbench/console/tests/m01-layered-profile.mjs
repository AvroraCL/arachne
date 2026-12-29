// Native layered delivery through the M-01 workbench. Inspect raw samples,
// not a monitor's gamut-mapped rendition of the returned files.
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {FloatType} from 'three';
import {EXRLoader} from 'three/addons/loaders/EXRLoader.js';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';

await using run=await createTestRun('m01-layered-profile-');
const original=await openM01Fixture(run.path);
const {projectDir,travel,read}=await import('../store.mjs');
const {createPaint,runPaintCommands,exportLayeredImage,importLayeredImage,imageExportInput}=await import('../paint.mjs');
const {stop}=await import('../jobs.mjs');
const {paintToolsExecutable}=await import('../paint-tools.mjs');

async function samples(doc,documentId,settings={}){
  const input=await imageExportInput(doc,{documentId,revision:doc.revision,...settings});
  const png=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(input)});
  return readSamples(png);
}
async function readSamples(file){
  const image=sharp(file,{ignoreIcc:true});
  const {depth,width,height,icc}=await image.metadata();
  const raw=await image.toColourspace(depth==='ushort'?'rgb16':'srgb').raw({depth}).toBuffer();
  const code=depth==='ushort'?new Uint16Array(raw.buffer,raw.byteOffset,raw.length/2):raw;
  const at=x=>Array.from(code.subarray((width*(height/2)+width/2+x)*4,(width*(height/2)+width/2+x+1)*4));
  return {depth,width,height,raw,icc,sample:at(0),next:at(1)};
}

async function check(space,bitDepth,width){
  let doc=await createPaint({sourceProjectId:original.id,name:'M-01 '+space,workingColorSpace:space});
  const documentId='tiny',height=128,grid=width>4096?8192:4096;
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  const pixel=(x,w,color,opacity)=>op('stroke',{layerId:'ink',target:'pixels',stroke:{
    uv:true,rect:[.5+x/grid,.495,.5+(x+w)/grid,.505],opacity,color,erase:false}});
  doc=await runPaintCommands(doc,{revision:doc.revision,operations:[
    op('create',{patch:{name:'M-01 色板',width,height,bitDepth,colorSpace:space}}),
    op('addLayer',{kind:'pixel',layerId:'ink'}),
    pixel(-48,49,'#00ff00',1),pixel(1,48,'#ff0033',.653)
  ]});
  const ref=await samples(doc,documentId);
  assert.deepEqual([ref.width,ref.height,ref.depth],[width,height,bitDepth===16?'ushort':'uchar']);
  assert.ok(ref.icc?.length>0);
  assert.deepEqual(ref.sample,bitDepth===16?[0,65535,0,65535]:[0,255,0,255]);
  assert.notEqual(ref.next[3],ref.sample[3],'single-pixel boundary must survive 8K sampling');
  if(width===8192&&bitDepth===16&&space==='display-p3'){
    const {livePaint}=await import('../paint-live.mjs');
    for(const bits of [16,32]){
      const input=await imageExportInput(doc,{documentId,revision:doc.revision,
        exr:{space:'lin_p3d65_scene',bitDepth:bits}});
      const exportExrFile=path.join(run.path,'M-01-'+bits+'.exr');
      await livePaint({...input,exportExrFile});
      const bytes=await fs.readFile(exportExrFile);
      const decoded=new EXRLoader().setDataType(FloatType).parse(
        bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
      assert.deepEqual([decoded.width,decoded.height],[width,height]);
      const center=(height/2*width+width/2)*4;
      assert.deepEqual(Array.from(decoded.data.slice(center,center+4)),[0,1,0,1]);
      const alpha=decoded.data[center+7];
      assert.ok(Math.abs(alpha-ref.next[3]/65535)<(bits===16?.00025:.00001),'lost native alpha '+alpha);
      assert.equal(decoded.data[center+4],alpha,'red must be premultiplied once');
      console.log('PASS M-01 8K Display P3 EXR',bits,'alpha',alpha);
    }
  }
  for(const format of ['psd','ora']){
    const scratch=await fs.mkdtemp(path.join(run.path,'copy-'));
    const receipt=await exportLayeredImage(doc,{documentId,format,colorSpace:'document'},{scratch});
    assert.equal(receipt.layeredSpace,space);
    const merged=await readSamples(path.join(scratch,'merged.png'));
    const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
    await fs.copyFile(path.join(scratch,'output'),path.join(stage,'incoming'));
    const result=await importLayeredImage(doc.id,{revision:doc.revision,name:'Profile.'+format,format},stage);
    const restored=await samples(result.document,result.documentId);
    for(const [kind,copy] of Object.entries({merged,restored})){
      assert.deepEqual([copy.width,copy.height,copy.depth],[ref.width,ref.height,ref.depth]);
      assert.ok(copy.icc?.equals(ref.icc),kind+' ICC changed for '+space);
      assert.ok(copy.raw.equals(ref.raw),kind+' samples changed for '+space+' '+format+' '+bitDepth);
    }
    console.log('PASS M-01',format,space,width,bitDepth,'bit, full channel and ICC match');
    doc=travel(doc.id,result.document.revision,'undo',1);
    if(space==='display-p3'){
      const scratch=await fs.mkdtemp(path.join(run.path,'srgb-'));
      const receipt=await exportLayeredImage(doc,{documentId,format},{scratch});
      assert.equal(receipt.layeredSpace,'srgb');
      const converted=await readSamples(path.join(scratch,'merged.png'));
      assert.equal(converted.next[3],ref.next[3]);
      assert.notDeepEqual(converted.next,ref.next,'compatibility copy must actually convert to sRGB');
      if(bitDepth===8){
        const png=await samples(doc,documentId,{outputSpace:'srgb'});
        assert.ok(converted.raw.equals(png.raw),'PNG and layered delivery must use the same RGB and alpha');
      }
      await assert.rejects(exportLayeredImage(doc,{documentId,format,colorSpace:'unknown'},{scratch}),/颜色空间/);
    }
  }
}
// Upper edge of the stencil crosses the board. Its off-board samples
// remain editable, while the exposed strip must keep its fractional alpha.
async function checkMask(){
  const documentId='ink-mask',format='psd';
  const stencil=original.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  const rect=[2048-3604,2048-216,2048+492,2048+3880].map(v=>v/4096);
  const doc=await runPaintCommands(original,{revision:original.revision,operations:[
    op('create',{patch:{name:'局部蒙版',width:512,height:512,bitDepth:16}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{maskEnabled:true,maskBase:.35,
      maskLinked:false,maskRaster:{asset:stencil,rect}}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.44,.44,.56,.56],
      opacity:1,color:'#00ff00',erase:false}})
  ]});
  const ref=await samples(doc,documentId);
  assert.equal(new Uint16Array(ref.raw.buffer,ref.raw.byteOffset,ref.raw.length/2)[(20*512+256)*4+3],22937);
  const scratch=await fs.mkdtemp(path.join(run.path,'mask-'));
  await exportLayeredImage(doc,{documentId,format},{scratch});
  const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  await fs.copyFile(path.join(scratch,'output'),path.join(stage,'incoming'));
  const result=await importLayeredImage(doc.id,{revision:doc.revision,name:'Mask.psd',format},stage);
  const ink=result.document.paint.imageDocuments[result.documentId].layers.at(-1);
  assert.equal(ink.maskLinked,false);
  const restored=await samples(result.document,result.documentId);
  assert.ok(restored.raw.equals(ref.raw),'reopening PSD changed masked ink');
  assert.equal(ink.maskBase,.35);
  const shift=(documentId,layerId)=>op('transformMask',{documentId,layerId,
    transform:{pivot:[.5,.5],offset:[0,80/4096],scale:[1,1],angle:0}});
  const moved=await runPaintCommands(result.document,{revision:result.document.revision,operations:[
    shift(documentId,'ink'),shift(result.documentId,ink.id)
  ]});
  const source=await samples(moved,documentId),copy=await samples(moved,result.documentId);
  assert.ok(!source.raw.equals(ref.raw),'moving the mask must expose its exterior');
  assert.ok(copy.raw.equals(source.raw),'mask movement exposed a different background');
  console.log('PASS M-01 16-bit PSD mask, independent placement and fractional exterior after moving');
}
// Compare both immediately after opening and after the user reframes the
// imported stencil. A cropped copy can match the first check and lose the rest.
async function checkPlaced(){
  const documentId='offboard',width=512,height=256;
  const stencil=original.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  const current=read(original.id);
  let doc=await runPaintCommands(current,{revision:current.revision,operations:[
    op('create',{patch:{name:'M-01 画板外像素',width,height,colorSpace:'srgb'}}),
    op('addLayer',{kind:'image',layerId:'ink',patch:{asset:stencil,name:'M-01 丝印',scale:1,x:492/4096,y:3880/4096}}),
    op('groupLayers',{layerId:'printed',layerIds:['ink'],patch:{name:'丝印'}}),
    op('updateLayer',{layerId:'ink',patch:{positionLocked:true,colorTag:'purple'}}),
    op('updateLayer',{layerId:'printed',patch:{locked:true,colorTag:'green'}})
  ]});
  const before=await samples(doc,documentId);
  for(const format of ['psd','ora']){
    const scratch=await fs.mkdtemp(path.join(run.path,'placed-'));
    const receipt=await exportLayeredImage(doc,{documentId,format,keepPlaced:true},{scratch});
    assert.equal(receipt.keptPlaced,1);
    const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
    await fs.copyFile(path.join(scratch,'output'),path.join(stage,'incoming'));
    const result=await importLayeredImage(doc.id,{revision:doc.revision,name:'Placed.'+format,format},stage);
    const restored=await samples(result.document,result.documentId);
    assert.ok(before.raw.equals(restored.raw),'initial placement differs');
    const layers=result.document.paint.imageDocuments[result.documentId].layers;
    const layer=layers.find(l=>l.kind==='image'),info=result.document.paint.assets[layer.asset];
    const group=layers.find(l=>l.kind==='group');
    assert.equal(layer.parentId,group.id);
    assert.deepEqual([group.locked,group.colorTag,layer.positionLocked,layer.colorTag],[true,'green',true,'purple']);
    assert.deepEqual([info.width,info.height,layer.x,layer.y],[4096,4096,492/4096,3880/4096]);
    const move=(documentId,parent,ink)=>[
      op('updateLayer',{documentId,layerId:parent,patch:{locked:false}}),
      op('updateLayer',{documentId,layerId:ink,patch:{positionLocked:false}}),
      op('updateLayer',{documentId,layerId:ink,patch:{x:.5,y:.5}})
    ];
    const shifted=await runPaintCommands(result.document,{revision:result.document.revision,operations:[
      ...move(documentId,'printed','ink'),...move(result.documentId,group.id,layer.id)
    ]});
    const source=await samples(shifted,documentId),copy=await samples(shifted,result.documentId);
    assert.ok(!before.raw.equals(source.raw),'reframing must expose different pixels');
    assert.ok(source.raw.equals(copy.raw),'off-board pixels lost on reopening and reframing');
    doc=travel(doc.id,shifted.revision,'undo',2);
    console.log('PASS M-01',format,'protected and tagged 4K grouped stencil, exact placement and recentered samples');
  }
}
// A rendered comparison cannot see RGB stored beneath transparent pixels.
// Read the saved asset after each import, including the off-board column.
async function checkStraightSamples(){
  const id=original.id;
  const open=async(format,bytes)=>{
    const stage=await fs.mkdtemp(path.join(projectDir(id),'.file-import-'));
    await fs.writeFile(path.join(stage,'incoming'),bytes);
    return importLayeredImage(id,{revision:read(id).revision,name:'Straight.'+format,format},stage);
  };
  const raw=Buffer.from([212,162,105,0, 16,142,73,0, 31,29,99,1, 141,255,212,255]);
  const png=await sharp(raw,{raw:{width:4,height:1,channels:4}}).png().toBuffer();
  const {documentId}=await open('ora',zipSync({
    mimetype:strToU8('image/openraster'),
    'stack.xml':strToU8('<image w="3" h="1"><stack><layer src="data/ink.png" x="-1"/></stack></image>'),
    'data/ink.png':png
  },{level:0}));
  for(const format of ['psd','ora']){
    const scratch=await fs.mkdtemp(path.join(run.path,'straight-'));
    const receipt=await exportLayeredImage(read(id),{documentId,format,keepPlaced:true},{scratch});
    assert.equal(receipt.keptPlaced,1);
    const {documentId:copy}=await open(format,await fs.readFile(path.join(scratch,'output')));
    const saved=read(id),layer=saved.paint.imageDocuments[copy].layers[0];
    const input=await imageExportInput(saved,{documentId:copy,revision:saved.revision});
    assert.deepEqual(await sharp(input.assets[layer.asset]).raw().toBuffer(),raw);
    console.log('PASS M-01',format,'saved original-size RGB under zero alpha, on and off board');
  }
}
// PSD layer opacity and mask density have byte storage, even when the
// channel data is 16-bit. Confirm both the clipping graph and raw result.
async function checkClippedOpacity(){
  const documentId='overprint',format='psd';
  const asset=original.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  const current=read(original.id);
  const doc=await runPaintCommands(current,{revision:current.revision,operations:[
    op('create',{patch:{name:'半透明剪贴',width:512,height:256,bitDepth:16}}),
    op('addLayer',{kind:'image',layerId:'ink',patch:{asset,name:'丝印',scale:1,x:492/4096,y:3880/4096,opacity:.5}}),
    op('groupLayers',{layerId:'group',layerIds:['ink'],patch:{name:'印刷'}}),
    op('addLayer',{kind:'pixel',parentId:'group',layerId:'mark',patch:{
      name:'过印',clipped:true,opacity:.73,maskEnabled:true,maskDensity:.375,maskBase:0}}),
    op('stroke',{layerId:'mark',target:'pixels',stroke:{
      uv:true,rect:[.45,.48,.55,.52],opacity:1,color:'#ff0000',erase:false}}),
    op('stroke',{layerId:'mark',target:'mask',stroke:{
      uv:true,rect:[.48,.475,.52,.525],opacity:1,value:1}}),
    op('updateLayer',{layerId:'group',patch:{opacity:.65}})
  ]});
  const before=await samples(doc,documentId);
  const scratch=await fs.mkdtemp(path.join(run.path,'overprint-'));
  await exportLayeredImage(doc,{documentId,format},{scratch});
  const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  await fs.copyFile(path.join(scratch,'output'),path.join(stage,'incoming'));
  const result=await importLayeredImage(doc.id,{revision:doc.revision,name:'Overprint.psd',format},stage);
  const [group,base,mark]=result.document.paint.imageDocuments[result.documentId].layers;
  assert.deepEqual([group.opacity,base.opacity,mark.opacity,mark.maskDensity],[.65,.5,.73,.375]);
  assert.ok(mark.clipped&&mark.parentId===group.id&&base.parentId===group.id);
  const restored=await samples(result.document,result.documentId);
  assert.ok(before.raw.equals(restored.raw),'16-bit clipped layer changed appearance');
  console.log('PASS M-01 16-bit PSD grouped overprint, opacity, clipping, mask density and samples');
}
try{
  await checkMask();
  await checkClippedOpacity();
  await checkPlaced();
  await checkStraightSamples();
  for(const depth of [8,16]){
    await check('display-p3',depth,8192);
    await check('adobe-rgb',depth,1024);
    await check('linear-srgb',depth,512);
  }
}finally{await stop();}
