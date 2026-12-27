// Optional native integration. Run with node tests/m01-mask-8k.mjs.
// Use ARACHNE_KEEP_TEST_DATA=1 to retain export requests and 16-bit PNGs.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-mask-8k-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel}=await import('../store.mjs');
const {restorePaint,runPaintCommands,bakeImageLayers,imageDocumentInput,imageLayoutProbeInput,imageExportInput,imageNativeRegionInput}=await import('../paint.mjs');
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
async function checkTiles(doc,name){
  const revision=doc.revision;
  const file=path.join(tmp.path,name+'.png');
  await livePaint(await imageExportInput(doc,{revision,documentId,pngDepth:8}),{outputFile:file});
  const regions=[[3837,935,259,172],[4096,935,179,172],[4011,965,149,126]];
  // Match the default native-detail viewport as well as a small brush crop.
  if(name==='perspective')regions.push([3456,384,1280,1280]);
  for(const nativeRegion of regions){
    const [left,top,width,height]=nativeRegion;
    const crop=await sharp(file).extract({left,top,width,height}).ensureAlpha().raw().toBuffer();
    const input=imageNativeRegionInput(doc,{revision,documentId,nativeRegion});
    if(width===1280)await fs.writeFile(path.join(tmp.path,'nativeDetail.json'),JSON.stringify(input));
    const tile=await livePaint(input);
    assert.equal(tile[0],78);
    assert.ok(crop.some(byte=>byte>0));
    assert.ok(tile.subarray(1).equals(crop),name+' detail mismatch at '+nativeRegion);
  }
}
async function decode(file){
  const pixels=await sharp(file).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  return new Uint16Array(pixels.buffer,pixels.byteOffset,pixels.length/2);
}
async function compare(first,second){
  const a=await decode(first),b=await decode(second);
  // The engine composites in linear light. Zero-alpha RGB is undefined,
  // so compare premultiplied linear channels and alpha independently.
  const linear=Float64Array.from({length:65536},(_,i)=>{
    const c=i/65535;
    return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  });
  let maxAlpha=0,maxLinear=0,differences=0,partial=0,nonByte=0,edge=0,edgeWorst=0;
  for(let p=0;p<a.length;p+=4){
    const alpha=a[p+3],other=b[p+3];
    const alphaError=Math.abs(alpha-other);
    if(alpha&&alpha<65535)partial++;
    if(alpha%257)nonByte++;
    maxAlpha=Math.max(maxAlpha,alphaError);
    let colorError=0;
    for(let c=0;c<3;c++){
      colorError=Math.max(colorError,Math.abs(linear[a[p+c]]*alpha-linear[b[p+c]]*other));
    }
    if(alphaError||colorError)differences++;
    maxLinear=Math.max(maxLinear,colorError);
    const x=p/4%width,y=Math.floor(p/4/width);
    if(x%512<2||x%512>=510||y%512<2||y%512>=510){
      if(alpha&&alpha<65535)edge++;
      edgeWorst=Math.max(edgeWorst,alphaError,colorError);
    }
  }
  console.log({partial,nonByte,edge,differences,maxAlpha,maxLinear,edgeWorst});
  assert.ok(partial>4096&&nonByte>4096&&edge>64);
  // A 16-bit mask bake quantizes once before reapplying both the layer
  // shadow and the clipped highlight, then the final PNG quantizes again.
  assert.ok(maxAlpha<=1&&maxLinear<=4);
}
try{
  const doc=await runPaintCommands(base,{revision:base.revision,operations:[
    op('create',{patch:{name:'M-01 8K',width,height,bitDepth:16}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'M-01 丝印',maskEnabled:true,maskBase:0,
      maskRaster:{asset:marks,rect:[-.38,.447,.62,1.447]},maskFeather:1.75,
      styles:{shadow:{enabled:true,color:'#080b17',opacity:66,x:18,y:13,blur:5}}}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[0,0,1,1],opacity:.89325,color:'#fd692b',erase:false}}),
    // Transparent rule crossing both axes and a tile boundary.
    op('stroke',{layerId:'ink',target:'mask',stroke:{uv:true,rect:[.5-1/width,.41,.5+1/width,.59],opacity:.66,value:.657}}),
    op('addLayer',{kind:'pixel',layerId:'trim',patch:{name:'剪贴高光',opacity:.63,clipped:true,blend:'screen'}}),
    op('stroke',{layerId:'trim',target:'pixels',stroke:{uv:true,rect:[.33,.50,.67,.59],opacity:.87,color:'#4777dd',erase:false}})
  ]});
  const params={revision:doc.revision,documentId,layerIds:['ink']};
  await assert.rejects(bakeImageLayers(doc,{...params,action:'applyMask'}),/高分辨率/);
  assert.equal(read(id).revision,doc.revision);
  const before=await exportImage(doc,'before');
  console.log('8K reference saved');
  const next=await bakeImageLayers(doc,{...params,action:'applyMaskCopy',newLayerId:'result'});
  const [hidden,result,trim]=board(next).layers;
  assert.deepEqual(hidden,{...board(doc).layers[0],visible:false});
  assert.deepEqual(trim,board(doc).layers[1]);
  assert.deepEqual(result.styles,hidden.styles);
  assert.equal(result.kind,'image');assert.equal(result.maskEnabled,false);
  assert.equal(next.paint.assets[result.asset].width,width);
  console.log('8K mask applied');
  const after=await exportImage(next,'after');
  await compare(before,after);
  // Read the actual baked asset through the same plans used for an
  // isolated thumbnail, a hue sample and the move tool’s layer bounds.
  const adjusted=await runPaintCommands(next,{revision:next.revision,operations:[
    op('addLayer',{kind:'adjustment',layerId:'tone',patch:{adjustment:{type:'invert'}}})
  ]});
  const request={documentId,revision:adjusted.revision};
  const probes={
    thumbnail:imageDocumentInput(adjusted,{...request,resolution:256,documentView:true,isolatedImageLayer:result.id}),
    hue:imageDocumentInput(adjusted,{...request,resolution:512,beforeImageLayer:'tone',hueSample:[.48,.49]}),
    bounds:imageLayoutProbeInput(adjusted,{...request,layerIds:[result.id]})
  };
  for(const [name,input] of Object.entries(probes)){
    await fs.writeFile(path.join(tmp.path,name+'.json'),JSON.stringify(input));
    const reply=await livePaint(input);
    if(name==='thumbnail')assert.ok(reply.some(v=>v!==0));
    if(name==='hue')assert.ok(Number.isInteger(JSON.parse(reply)));
    if(name==='bounds')assert.equal(JSON.parse(reply).bounds[result.id]?.length,4);
  }
  console.log('PASS M-01 8K placed layer preview, hue and visible bounds');
  const masked=await runPaintCommands(adjusted,{revision:adjusted.revision,operations:[
    op('addLayer',{kind:'pixel',layerId:'proof',patch:{maskEnabled:true,maskLinked:false,maskBase:0,maskFeather:1.25,
      maskRaster:{asset:result.asset,rect:[0,0,1,1],channel:'alpha'}}}),
    op('stroke',{layerId:'proof',target:'pixels',stroke:{uv:true,rect:[0,0,1,1],opacity:.9,color:'#6ff7cc',erase:false}})
  ]});
  const turnedMask=await runPaintCommands(masked,{revision:masked.revision,operations:[
    op('transformMask',{layerId:'proof',transform:{pivot:[.5,.5],offset:[.002,.002],scale:[1,.96],angle:16}})
  ]});
  const checkMask=async(doc,prefix)=>{
    const region=async(name,window)=>{
      const input=imageDocumentInput(doc,{revision:doc.revision,documentId,window,
        windowOnly:true,...(window.length===4?{sampleScope:'merged'}:{})});
      await fs.writeFile(path.join(tmp.path,prefix+name+'.json'),JSON.stringify(input));
      const reply=await livePaint(input);
      assert.equal(reply[0],87);
      return reply.subarray(1);
    };
    const proof=await region('Window',[1920,1920,256]);
    const point=await region('Point',[2048,2048,1,1]);
    const center=(128*256+128)*4;
    assert.ok(proof.some(v=>v>0));
    assert.deepEqual(proof.subarray(center,center+4),point);
    return proof;
  };
  const turnedWindow=await checkMask(turnedMask,'rotatedMask');
  const restoredMask=travel(id,turnedMask.revision,'undo',1);
  assert.deepEqual(board(restoredMask),board(masked));
  assert.ok(!turnedWindow.equals(await checkMask(restoredMask,'mask')));
  console.log('PASS M-01 8K alpha mask, rotation, local brush window, single-point sample and undo');
  const warp={mode:'perspective',points:[[.12,.04],[.92,.09],[1,1],[0,1]]};
  const warped=await runPaintCommands(restoredMask,{revision:restoredMask.revision,operations:[
    op('updateLayer',{layerId:result.id,patch:{maskEnabled:true,maskLinked:true,maskBase:0,
      maskRaster:{asset:result.asset,rect:[0,0,1,1],channel:'alpha'}}}),
    op('updateLayer',{layerId:result.id,patch:{warp}})
  ]});
  assert.equal(board(warped).layers.find(layer=>layer.id===result.id).maskWarpSteps?.length,1);
  await checkMask(warped,'warpedMask');
  const warpPreview=doc=>imageDocumentInput(doc,{documentId,revision:doc.revision,resolution:256,
    isolatedImageLayer:result.id,documentView:true});
  const warpedInput=warpPreview(warped),projected=await livePaint(warpedInput);
  await fs.writeFile(path.join(tmp.path,'perspective.json'),JSON.stringify(warpedInput));
  assert.ok(projected.some(v=>v>0));
  await checkTiles(warped,'perspective');
  // A filter halo can expand a default viewport past 2048px. Its center
  // must match a small exact request even when different PNG decoders run.
  const blurred=await runPaintCommands(warped,{revision:warped.revision,operations:[
    op('addLayer',{kind:'adjustment',layerId:'blur',patch:{adjustment:{type:'gaussianBlur',radius:80.5}}})
  ]});
  const detail=nativeRegion=>imageNativeRegionInput(blurred,{revision:blurred.revision,documentId,nativeRegion});
  const requestBlur=detail([3456,384,1280,1280]);
  await fs.writeFile(path.join(tmp.path,'nativeDetailBlur.json'),JSON.stringify(requestBlur));
  const fullBlur=await livePaint(requestBlur),smallBlur=await livePaint(detail([4080,1008,32,32]));
  assert.equal(fullBlur.length,1+1280*1280*4);
  assert.equal(smallBlur.length,1+32*32*4);
  for(let y=0;y<32;y++){
    const start=1+((624+y)*1280+624)*4;
    assert.ok(fullBlur.subarray(start,start+128).equals(smallBlur.subarray(1+y*128,1+(y+1)*128)));
  }
  const maximum=await runPaintCommands(blurred,{revision:blurred.revision,operations:[
    op('updateLayer',{layerId:'blur',patch:{adjustment:{type:'gaussianBlur',radius:256}}})
  ]});
  const {imageLivePatchPlan}=await import('../public/image-layout.mjs');
  const {detailTile}=imageLivePatchPlan(board(maximum));
  assert.equal(detailTile,862);
  const maxRequest=imageNativeRegionInput(maximum,{revision:maximum.revision,documentId,
    nativeRegion:[3585,513,detailTile,detailTile]});
  await fs.writeFile(path.join(tmp.path,'nativeDetailMax.json'),JSON.stringify(maxRequest));
  const maxTile=await livePaint(maxRequest);
  assert.equal(maxTile[0],78);
  assert.equal(maxTile.length,1+detailTile*detailTile*4);
  assert.ok(maxTile.subarray(1).some(byte=>byte!==0));
  const unwarped=travel(id,maximum.revision,'undo',3);
  assert.deepEqual(board(unwarped),board(restoredMask));
  assert.ok(!projected.equals(await livePaint(warpPreview(unwarped))));
  console.log('PASS M-01 perspective on 8K placed image and linked mask, thumbnail, export, adjoining native tiles and undo');
  const unadjusted=travel(id,unwarped.revision,'undo',2);
  assert.deepEqual(board(unadjusted),board(next));
  const undone=travel(id,unadjusted.revision,'undo',1);
  assert.deepEqual(board(undone),board(doc));
  console.log('PASS M-01 8192x2048 mask, feather, clipped highlight, live shadow, hidden source, undo');

  // The selection blur acts before the editable mask feather and layer
  // shadow. Both brush passes cross the tile boundary at the board center.
  const pathStroke={uv:true,opacity:.81,flow:.36,spacing:.18,hardness:.78,radius:55/width,
    stamps:[[.34,.49],[.47,.475],[.5,.502],[.533,.496],[.62,.515]],feather:6,clip:[.4,.469,.513,.50]};
  const brushed=await runPaintCommands(undone,{revision:undone.revision,operations:[
    op('stroke',{layerId:'ink',target:'mask',stroke:{...pathStroke,value:.75}}),
    op('stroke',{layerId:'trim',target:'pixels',stroke:{...pathStroke,color:'#ef6b41',erase:false}})
  ]});
  await checkTiles(brushed,'brushed');
  console.log('PASS M-01 feathered brush and mask strokes with live shadow match the adjoining native regions');

  const ramp=await runPaintCommands(brushed,{revision:brushed.revision,operations:[
    op('addLayer',{kind:'gradient',layerId:'ramp',patch:{
      gradient:{kind:'linear',start:[.26,.45],end:[.76,.57],colors:['#9859d6','#4a88f0'],alpha:[.85,.38],
        clip:[.35,.42,.65,.58],polygon:[[.35,.42],[.65,.58],[.35,.58]],feather:9},
      maskEnabled:true,maskBase:.55,maskFeather:2.4,
      maskGradient:{kind:'radial',start:[.5,.52],end:[.35,.41],colors:['#151515','#ededed'],
        alpha:[.95,.88],clip:[.42,.4,.50,.6],feather:4}
    }}),
    op('layoutLayers',{transforms:[{layerIds:['ramp'],pivot:[.5,.5],offset:[.001,0],scale:.87,angle:11}]})
  ]});
  const layer=board(ramp).layers.find(l=>l.id==='ramp');
  assert.ok(layer.gradientTransform&&layer.maskTransform);
  await exportImage(ramp,'ramp16');
  await checkTiles(ramp,'ramp');
  const previous=travel(id,ramp.revision,'undo',1);
  assert.deepEqual(board(previous),board(brushed));
  console.log('PASS M-01 transformed gradient, mask, adjacent native tiles and undo');

  const translate=(x,y)=>op('transform',{layerId:'trim',transform:{
    rect:[0,0,1,1],offset:[x/width,y/width],scale:[1,1],angle:0,interpolation:'linear'
  }});
  const moved=await runPaintCommands(previous,{revision:previous.revision,operations:[
    translate(1951.5,-47.75),translate(-731,51)
  ]});
  await exportImage(moved,'moved16');
  await checkTiles(moved,'moved');
  const restored=travel(id,moved.revision,'undo',1);
  assert.deepEqual(board(restored),board(previous));
  console.log('PASS M-01 consecutive subpixel moves, native zoom and undo');

  const turned=await runPaintCommands(restored,{revision:restored.revision,operations:[
    op('transform',{layerId:'trim',transform:{
      rect:[0,0,1,1],offset:[.001,-.002],scale:[-.85,1.1],angle:19,interpolation:'linear'
    }})
  ]});
  await exportImage(turned,'turned16');
  await checkTiles(turned,'turned');
  console.log('PASS M-01 mirrored, rotated and scaled ink at native resolution');
  const painted=await runPaintCommands(turned,{revision:turned.revision,operations:[
    op('stroke',{layerId:'trim',target:'pixels',stroke:{...pathStroke,color:'#f19566',erase:false}}),
    op('clear',{layerId:'trim',rect:[.499,.498,.525,.52],feather:7})
  ]});
  await exportImage(painted,'painted16');
  await checkTiles(painted,'painted');
  const alpha=await imageExportInput(painted,{revision:painted.revision,documentId,imageChannel:'a'});
  const alphaFile=path.join(tmp.path,'painted-alpha.png');
  await livePaint(alpha,{outputFile:alphaFile});
  const info=await sharp(alphaFile).metadata();
  assert.deepEqual([info.width,info.height,info.channels,info.depth,info.hasProfile],
    [width,height,1,'uchar',false]);
  const crop={left:3837,top:935,width:438,height:172};
  const coverage=await sharp(alphaFile).extract(crop).greyscale().raw().toBuffer();
  const referenceAlpha=await sharp(path.join(tmp.path,'painted.png')).extract(crop).extractChannel(3).raw().toBuffer();
  assert.ok(coverage.some(a=>a>0&&a<255));
  // A raw channel rounds ties to even. Native 8K display PNGs round up.
  assert.ok(coverage.every((a,i)=>Math.abs(referenceAlpha[i]-a)<=1));
  console.log('PASS M-01 raw alpha across an 8K boundary, untagged 8-bit grayscale');
  const resized=await runPaintCommands(painted,{revision:painted.revision,operations:[
    op('resizeImage',{patch:{width:width/2,height:height/2}})
  ]});
  await exportImage(resized,'painted4k16');
  const revision=resized.revision,reference=path.join(tmp.path,'painted4k.png');
  await livePaint(await imageExportInput(resized,{revision,documentId,pngDepth:8}),{outputFile:reference});
  for(const window of [[2048,2048,1,1],[2031,2012,67,71],[1920,1920,256]]){
    const [left,y,w,h=w]=window;
    const tile=await livePaint(imageDocumentInput(resized,{revision,documentId,window,windowOnly:true,
      ...(window.length===4?{sampleScope:'merged'}:{})}));
    const crop=await sharp(reference).extract({left,top:y-1536,width:w,height:h}).ensureAlpha().raw().toBuffer();
    assert.equal(tile[0],87);
    assert.ok(tile.subarray(1).equals(crop),'4K transformed ink at '+window);
  }
  assert.deepEqual(board(travel(id,resized.revision,'undo',2)),board(turned));
  console.log('PASS M-01 post-transform painting, clearing, native zoom, 4K editing, sampling and undo');
}finally{stopLivePaint();await stop();}
