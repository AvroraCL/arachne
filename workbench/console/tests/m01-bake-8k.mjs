// Optional native integration. Run with node tests/m01-bake-8k.mjs.
// Use ARACHNE_KEEP_TEST_DATA=1 to retain export requests and 16-bit PNGs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {arachneCliPath} from '../paint-tools.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-bake-8k-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel}=await import('../store.mjs');
const {restorePaint,runPaintCommands,bakeImageLayers,imageExportInput,imageNativeRegionInput}=await import('../paint.mjs');
const {livePaint,stopLivePaint}=await import('../paint-live.mjs');
const {stop}=await import('../jobs.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const base=read(id),documentId='ink8k',width=8192,height=2048;
const marks=base.paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
assert.equal(base.paint.assets[marks].width,4096);
const op=(action,fields)=>({op:'image',action,documentId,...fields});
const board=doc=>doc.paint.imageDocuments[documentId];
async function exportImage(doc,name){
  const file=path.join(tmp.path,name+'.png');
  const input=await imageExportInput(doc,{documentId,revision:doc.revision,pngDepth:16});
  await fs.writeFile(path.join(tmp.path,name+'.json'),JSON.stringify(input));
  await livePaint(input,{outputFile:file});
  const info=await sharp(file).metadata();
  assert.deepEqual([info.width,info.height,info.channels,info.depth],[board(doc).width,board(doc).height,4,'ushort']);
  return file;
}
const run=(doc,...operations)=>runPaintCommands(doc,{revision:doc.revision,operations});
const stamp=doc=>bakeImageLayers(doc,{revision:doc.revision,documentId,action:'stampVisible',layerIds:[],newLayerId:'stamp'});
const mark=op('addLayer',{kind:'image',layerId:'mark',patch:{name:'机身丝印',asset:marks,x:.5,y:.5,scale:.18}});
const crop=file=>sharp(file).extract({left:3351,top:281,width:1490,height:1488}).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
async function reopen(doc,name){
  const file=path.join(tmp.path,name+'.arcd');
  execFileSync(arachneCliPath(),['project','save','--project',doc.id,'--data-dir',tmp.path,'--json','--output',file]);
  const folder=await fs.mkdtemp(path.join(tmp.path,'restore-'));
  const reopened=read((await restorePaint(file,folder)).id);
  assert.deepEqual(board(reopened),board(doc));
  return reopened;
}
try{
  const formed=await run(base,op('create',{patch:{name:'M-01',width:width/2,height:height/2,bitDepth:16}}),mark);
  const checkpoint=await stamp(formed);
  const layer=board(checkpoint).layers.at(-1);
  assert.equal(checkpoint.paint.assets[layer.raster].width,4096);
  const wide=await run(checkpoint,op('resizeImage',{patch:{width,height}}));
  const legacy=await exportImage(wide,'legacy');
  const upscaled=await crop(legacy);
  const {assets}=await imageExportInput(wide,{documentId,revision:wide.revision,pngDepth:16});
  const original=await sharp(assets[layer.raster]).extract({left:1676,top:1676,width:744,height:744})
    .resize(1488,1488,{kernel:'nearest'}).raw().toBuffer();
  assert.ok(original.some(v=>v>0));
  const expanded=await sharp(legacy).extract({left:3352,top:280,width:1488,height:1488}).raw().toBuffer();
  assert.ok(expanded.equals(original),'each old pixel covers exactly four native samples');
  const region=[4031,977,127,157];
  const tile=await livePaint(imageNativeRegionInput(wide,{revision:wide.revision,documentId,nativeRegion:region}));
  assert.equal(tile[0],78,'native-detail preview');
  const expected=await sharp(legacy).extract({left:region[0],top:region[1],width:region[2],height:region[3]}).raw().toBuffer();
  assert.ok(tile.subarray(1).equals(expected));
  const edited=await run(wide,op('stroke',{layerId:'stamp',target:'pixels',stroke:{
    uv:true,rect:[.5,.41,.5+3/width,.59],opacity:.875,color:'#4777dd',erase:false}}));
  const painted=await crop(await exportImage(edited,'painted'));
  assert.ok(!painted.equals(upscaled));
  const reopened=await reopen(edited,'edited');
  assert.ok((await crop(await exportImage(reopened,'restored'))).equals(painted));
  const undone=travel(id,edited.revision,'undo',1);
  assert.deepEqual(board(undone),board(wide));
  assert.ok((await crop(await exportImage(undone,'undone'))).equals(upscaled));
  console.log('PASS 4K checkpoint on 8K board, local preview, paint, export, archive and undo');

  const first=travel(id,undone.revision,'undo',2);
  assert.deepEqual(board(first),board(formed));
  const start=await run(first,
    op('resizeImage',{patch:{width,height}}),
    op('addLayer',{kind:'pixel',layerId:'trim'}),
    op('stroke',{layerId:'trim',target:'pixels',stroke:{
      uv:true,rect:[.5,.41,.5+3/width,.59],opacity:.875,color:'#4777dd',erase:false}})
  );
  const reference=await fs.readFile(await exportImage(start,'before'));
  let current=start;
  for(const [action,layerIds,index] of [['stampVisible',[],2],['mergeDown',['trim'],0],['rasterize',['mark'],0]]){
    const baked=action==='stampVisible'?await stamp(current):
      await bakeImageLayers(current,{revision:current.revision,documentId,action,layerIds});
    const target=board(baked).layers[index];
    assert.equal(target.kind,'image');
    const {width:w,height:h}=baked.paint.assets[target.asset];
    assert.deepEqual([w,h],[8192,8192]);
    const actual=await fs.readFile(await exportImage(baked,action));
    assert.ok(reference.equals(actual),action+' changed native 16-bit samples');
    if(action==='stampVisible')await reopen(baked,'stamp');
    current=travel(id,baked.revision,'undo',1);
    assert.deepEqual(board(current),board(start));
    console.log('PASS M-01 8K',action,'16-bit output and undo');
  }
}finally{stopLivePaint();await stop();}
