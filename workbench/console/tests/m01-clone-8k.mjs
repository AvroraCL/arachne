// Optional native integration. Run with node tests/m01-clone-8k.mjs.
// Use ARACHNE_KEEP_TEST_DATA=1 to retain export requests and 16-bit PNGs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {arachneCliPath} from '../paint-tools.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-clone-8k-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel,projectDir}=await import('../store.mjs');
const {restorePaint,runPaintCommands,captureImageCloneSource,imageExportInput,imageNativeRegionInput}=await import('../paint.mjs');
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
try{
  const start=await runPaintCommands(base,{revision:base.revision,operations:[
    op('create',{patch:{name:'M-01 8K',width,height,bitDepth:16}}),
    op('addLayer',{kind:'image',layerId:'mark',patch:{name:'机身丝印',asset:marks,x:.5,y:.5,scale:.18}}),
    op('addLayer',{kind:'pixel',layerId:'color'}),
    op('stroke',{layerId:'color',target:'pixels',stroke:{uv:true,rect:[.47,.48,.50,.52],opacity:1,color:'#ed6821',erase:false}}),
    op('addLayer',{kind:'pixel',layerId:'retouch'})
  ]});
  const {asset}=await captureImageCloneSource(start,{revision:start.revision,documentId,layerId:'retouch',mode:'visible'});
  const input=path.join(projectDir(id),'assets','paint-'+asset+'.png');
  const meta=await sharp(input).metadata();
  assert.deepEqual([meta.width,meta.height],[4096,4096]);
  const stamp=(x,clone)=>op('stroke',{layerId:'retouch',target:'pixels',stroke:{
    uv:true,stamps:[[x,.5,1]],radius:.045,hardness:1,opacity:1,flow:1,spacing:.18,
    color:'#227799',erase:false,clone:{asset,...clone}}});
  const clone=await runPaintCommands(start,{revision:start.revision,operations:[
    stamp(.75,{offset:[-.25,0]}),
    stamp(.25,{offset:[.25,0],transform:[.5,.5,1.25,90]})
  ]});
  const after=await exportImage(clone,'clone');
  const strip=(file,left,top,width,height)=>sharp(file).extract({left,top,width,height}).raw().toBuffer();
  const pixel=async (x,y)=>Array.from(await strip(after,x,y,1,1));
  const orange=[237,104,33,255],black=[0,0,0,255];
  assert.deepEqual(await pixel(6144-80,1024),orange);
  assert.deepEqual(await pixel(6144+80,1024),black);
  assert.deepEqual(await pixel(2048,1024-80),orange);
  assert.deepEqual(await pixel(2048,1024+80),black);
  assert.deepEqual(await pixel(6144+500,1024),[0,0,0,0]);
  async function comparePreview(doc,file,left,region=[left-90,941,180,166]){
    const tile=await livePaint(imageNativeRegionInput(doc,{revision:doc.revision,documentId,nativeRegion:region}));
    assert.equal(tile[0],78,'native-detail preview');
    const expected=await strip(file,...region);
    assert.equal(tile.length,expected.length+1);
    // The viewer rounds directly to 8 bits, whereas sharp drops the low byte.
    assert.ok(expected.every((value,i)=>Math.abs(tile[i+1]-value)<=1));
  }
  // Each dab crosses two tile seams. Its preview must keep the original
  // sampling coordinates, including the rotated stamp and antialiased edge.
  for(const left of [2048,6144])await comparePreview(clone,after,left);
  const file=path.join(tmp.path,'cloned.arcd');
  execFileSync(arachneCliPath(),['project','save','--project',id,'--data-dir',tmp.path,'--json','--output',file]);
  const folder=await fs.mkdtemp(path.join(tmp.path,'restore-'));
  const reopened=read((await restorePaint(file,folder)).id);
  assert.deepEqual(board(reopened),board(clone));
  const restored=await exportImage(reopened,'restored');
  assert.ok((await fs.readFile(after)).equals(await fs.readFile(restored)));
  const undone=travel(id,clone.revision,'undo',1);
  assert.deepEqual(board(undone),board(start));
  console.log('PASS M-01 cross-layer clone, transformed stamp, native preview, 8K 16-bit export, archive and undo');
  // The last clone can reach its original source only through three prior
  // edits. Its narrow preview must include the *sum* of all source offsets.
  const chain=await runPaintCommands(undone,{revision:undone.revision,operations:
    [.5,.505,.51,.515].map((x,i)=>op('stroke',{layerId:'color',target:'pixels',stroke:{
      uv:true,stamps:[[x,.5,1]],radius:.0015,hardness:1,opacity:1,flow:1,spacing:.18,
      color:'#227799',erase:false,clone:{offset:[-.005,0],...(i===3?{transform:[.51,.5,1.25,37]}:{})}}}))
  });
  const chainPng=await exportImage(chain,'chain');
  assert.deepEqual(Array.from(await strip(chainPng,4219,1024,1,1)),orange);
  await comparePreview(chain,chainPng,4219,[4207,1011,25,26]);
  const original=travel(id,chain.revision,'undo',1);
  assert.deepEqual(board(original),board(start));
  console.log('PASS M-01 multistage current-layer clone, transformed sampling, native preview and undo');

  // A narrow defect on an otherwise flat patch crosses the board center.
  const scratched=await runPaintCommands(original,{revision:original.revision,operations:[
    op('stroke',{layerId:'color',target:'pixels',stroke:{uv:true,rect:[.49,.49,.51,.51],opacity:1,color:'#364887',erase:false}}),
    op('stroke',{layerId:'color',target:'pixels',stroke:{uv:true,rect:[.499,.4995,.501,.5005],opacity:1,color:'#ffffff',erase:false}})
  ]});
  const {asset:backdrop}=await captureImageCloneSource(scratched,{revision:scratched.revision,documentId,layerId:'retouch',mode:'visible'});
  const repair=(kind,fields)=>op('stroke',{layerId:'retouch',target:'pixels',stroke:{
    uv:true,stamps:[[.498,.5,1],[.502,.5,1]],radius:.002,hardness:1,opacity:1,flow:1,spacing:.18,
    color:'#227799',erase:false,clone:{kind,...fields},
    ...(kind==='spot'?{clip:[.4998,.48,.525,.524]}:{feather:2,clip:[.499,.48,.525,.524]})}});
  let current=scratched;
  for(const [kind,fields] of [['heal',{asset,backdrop,offset:[-.012,0]}],['spot',{asset:backdrop,offset:[0,0]}]]){
    const result=await runPaintCommands(current,{revision:current.revision,operations:[repair(kind,fields)]});
    const repaired=await exportImage(result,kind);
    assert.notDeepEqual(Array.from(await strip(repaired,4096,1024,1,1)),[255,255,255,255]);
    if(kind==='spot'){
      assert.deepEqual(Array.from(await strip(repaired,4090,1024,1,1)),[255,255,255,255]);
      assert.deepEqual(Array.from(await strip(repaired,4099,1024,1,1)),[54,72,135,255]);
    }
    await comparePreview(result,repaired,4096);
    current=travel(id,result.revision,'undo',1);
    assert.deepEqual(board(current),board(scratched));
    console.log('PASS M-01 8K',kind,'across tile seams, matching preview and undo');
  }
}finally{stopLivePaint();await stop();}
