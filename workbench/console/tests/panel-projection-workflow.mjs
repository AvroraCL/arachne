import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {mappedLibraryMaterial} from '../public/paint-library-maps.mjs';
import {newMaskEffect} from '../public/paint-mask-effects.mjs';
import {nativeModelSteps} from '../model-binding.mjs';
import {bakeMaterialStack} from '../paint.mjs';

export async function verifyPanelProjection({page,api,url,paint,origin,folder,python}){
  const pixels=path.join(import.meta.dirname,'panel-projection-pixels.py');
  execFileSync(python,[pixels,'pattern',folder]);
  let doc=await api(url);
  const maps={};
  for(const channel of ['color','normal']){
    const data=(await fs.readFile(path.join(folder,channel+'.png'))).toString('base64');
    const uploaded=await api(paint+'/assets',{revision:doc.revision,name:channel+'.png',data});
    maps[channel]=uploaded.asset.id;doc=uploaded.document;
  }
  const graph=mappedLibraryMaterial(maps,doc.paint.assets);
  doc=await api(paint+'/commands',{revision:doc.revision,operations:[
    {op:'library',library:'materials',id:'arrows',action:'create',patch:{name:'箭头条纹',graph}},
    {op:'add',kind:'fill',patch:{name:'方向标记',materialId:'arrows',channels:{color:true,normal:true,metallic:false,roughness:false}}}
  ]});
  const id=doc.paint.layers.at(-1).id;
  await page.goto(origin+'/paint.html?project='+doc.id);
  await page.locator('[data-area-mode=material]').click();
  await page.getByRole('button',{name:'方向标记',exact:true}).click();
  const panel=page.locator('details[data-property-section=uv]:visible').first();
  if(await panel.getAttribute('open')===null)await panel.locator('summary').click();
  const view=page.locator('.editor-viewport[data-state=ready]').first();
  async function sample(current,file,inspectMask){
    const response=await fetch(origin+paint+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:current.revision,resolution:256,format:'pbr8',inspectMask})});
    assert.equal(response.status,200);
    const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.length,256*256*15);
    if(file)await fs.writeFile(path.join(folder,file+'.raw'),bytes);
    return bytes;
  }
  async function edit(action){
    await panel.locator('xpath=ancestor::form[@aria-busy="false"]').waitFor();
    const saving=page.waitForResponse(r=>r.url().endsWith('/paint/commands'));
    await action();const response=await saving;assert.ok(response.ok(),await response.text());return response.json();
  }
  async function mode(name){
    return edit(async()=>{await panel.getByRole('button',{name:'投影方式',exact:true}).click();
      await page.getByRole('option',{name,exact:true}).click();});
  }
  async function number(label,value){
    return edit(async()=>{const input=panel.getByRole('spinbutton',{name:label,exact:true});await input.fill(String(value));await input.press('Tab');});
  }
  async function shown(current,name){
    await page.waitForFunction(rev=>document.querySelector('.editor-viewport[data-rendered-paint-revision="'+rev+'"][data-rendered-paint-draft=false]'),String(current.revision));
    await view.screenshot({path:path.join(folder,name+'.png')});
  }
  const uv=await sample(doc,'uv');await shown(doc,'uv-view');
  const tri=await mode('三平面');const defaultTri=await sample(tri,'tri');await shown(tri,'tri-view');
  assert.ok(!uv.equals(defaultTri));
  const hard=await number('轴向混合',0);const hardFrame=await sample(hard,'hard');assert.ok(!hardFrame.equals(defaultTri));
  const soft=await number('轴向混合',.8);
  const softFrame=await sample(soft);
  const scaled=await number('投影缩放',.57);const scaledFrame=await sample(scaled);assert.ok(!softFrame.equals(scaledFrame));
  const x=await number('旋转 X (°)',22);
  const xFrame=await sample(x);assert.ok(!xFrame.equals(scaledFrame));
  const y=await number('旋转 Y (°)',-16);const yFrame=await sample(y);assert.ok(!xFrame.equals(yFrame));
  const rotated=await number('旋转 Z (°)',35);
  const final=await sample(rotated,'final');assert.ok(!yFrame.equals(final));
  const oldUV=await mode('UV');assert.ok((await sample(oldUV)).equals(uv));
  const undo=await api(paint+'/undo',{revision:oldUV.revision});assert.ok((await sample(undo)).equals(final));
  const redo=await api(paint+'/redo',{revision:undo.revision});assert.ok((await sample(redo)).equals(uv));
  doc=await api(paint+'/undo',{revision:redo.revision});await page.goto(origin);
  await page.goto(origin+'/paint.html?project='+doc.id);await page.getByRole('button',{name:'方向标记',exact:true}).click();
  assert.equal(await panel.getByRole('button',{name:'投影方式'}).innerText(),'三平面');
  assert.deepEqual((await api(url)).paint.layers.at(-1).fillProjection,{mode:'triplanar',scale:.57,rotation:[22,-16,35],blend:.8});
  assert.ok((await sample(doc)).equals(final));await shown(doc,'rotated-view');
  // The same PNGs assigned directly to channels use the same plane coordinates as the library graph.
  const direct=await api(paint+'/commands',{revision:doc.revision,operations:[
    {op:'update',id,patch:{materialId:null,maps}}
  ]});
  const bytes=await sample(direct);
  const maxima=Array(15).fill(0);
  for(let i=0;i<bytes.length;i++)maxima[i%15]=Math.max(maxima[i%15],Math.abs(bytes[i]-final[i]));
  assert.deepEqual(maxima,Array(15).fill(0),'direct maps versus library: '+maxima);
  async function bake(current,requestId){
    const job=await api(paint+'/preview',{revision:current.revision,requestId});
    let result;
    for(let n=0;n<900;n++){
      result=await api(url+'/jobs/'+job.id);
      if(result.status==='failed')throw Error(result.error);
      if(result.status==='completed')break;
      await delay(200);
    }
    assert.equal(result.status,'completed');
    assert.equal(result.paintReport.uv_unchanged,true);
    return result;
  }
  async function compareFrozenBake(document,requestId){
    const result=await bake(document,requestId);
    const jobFolder=path.join(folder,'store','projects',document.id,'jobs',result.id);
    const frozen=JSON.parse(await fs.readFile(path.join(jobFolder,'paint-input.json'),'utf8'));
    const referenceInput=path.join(jobFolder,'python-reference.json'),referenceOut=path.join(jobFolder,'python-reference');
    await fs.writeFile(referenceInput,JSON.stringify({...frozen,out:referenceOut}));
    execFileSync(python,[path.join(import.meta.dirname,'../paint_worker.py'),referenceInput],{windowsHide:true,timeout:90000});
    assert.deepEqual(result.paintReport,JSON.parse(await fs.readFile(path.join(referenceOut,'report.json'),'utf8')));
    assert.deepEqual(await fs.readFile(path.join(jobFolder,'paint','coverage.png')),
      await fs.readFile(path.join(referenceOut,'coverage.png')));
    return result;
  }
  await compareFrozenBake(direct,'triplanar-direct');
  doc=await api(paint+'/undo',{revision:direct.revision});
  const result=await compareFrozenBake(doc,'triplanar-fold');
  assert.equal(result.paintReport.protectedTexelsWritten,0);
  const jobFolder=path.join(folder,'store','projects',doc.id,'jobs',result.id);
  const frozenPreview=JSON.parse(await fs.readFile(path.join(jobFolder,'paint-input.json'),'utf8'));
  const response=await fetch(origin+paint+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,resolution:4096,format:'pbr8'})});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-paint-revision'),String(doc.revision));
  async function pixelDigest(stream){
    const hash=createHash('sha256');let length=0;
    for await(const chunk of stream){hash.update(chunk);length+=chunk.length;}
    return {length,sha256:hash.digest('hex')};
  }
  const nativePreview=await pixelDigest(response.body);
  const reference=spawn(python,['-X','utf8',path.join(import.meta.dirname,'../paint_worker.py'),'--live-detail'],
    {stdio:['pipe','pipe','inherit'],windowsHide:true});
  const exited=once(reference,'close');
  reference.stdin.end(JSON.stringify({...frozenPreview,liveFormat:'pbr8',liveResolution:4096}));
  const referencePreview=await pixelDigest(reference.stdout);
  assert.deepEqual(await exited,[0,null]);
  assert.equal(nativePreview.length,4096*4096*15);
  assert.deepEqual(nativePreview,referencePreview,'full-resolution live triplanar color and tangent-space normal data');
  for(const [name,location] of [['color',result.colorUrl],['normal',result.materialUrls.normal]]){
    const response=await fetch(origin+location);assert.ok(response.ok,location);
    await fs.writeFile(path.join(folder,'baked-'+name+'.png'),Buffer.from(await response.arrayBuffer()));
  }
  console.log(execFileSync(python,[pixels,'check',folder],{encoding:'utf8'}).trim());
  const vector='projected-vector',group='vector-group',shape='vector-outline',drawing='projected-drawing',pixelsLayer='drawn-stripes';
  const colorCopy='vector-color-copy',vectorOutput='vector-output',instance='vector-instance',second='vector-instance-2';
  const paintedCopy='drawn-copy';
  const corners={mode:'perspective',points:[[.04,.01],[.93,.045],[1.05,.91],[-.04,1.03]]};
  const smooth={mode:'smooth',u:[0,.46,1],v:[0,.58,1],
    points:[[.01,-.03],[.43,.02],[.96,.06],[-.03,.55],[.52,.52],[1.03,.6],[.02,.97],[.45,1.02],[1.03,.94]]};
  const created=await api(paint+'/commands',{revision:doc.revision,operations:[
    {op:'image',action:'create',documentId:vector,patch:{name:'方向纹理矢量稿',width:320,height:96,colorSpace:'display-p3'}}
  ]});
  const polygon=[[.465,.49],[.528,.492],[.51,.511],[.48,.508]];
  const selected=await api(paint+'/image-select',{revision:created.revision,documentId:vector,
    source:'refine',operation:'smooth',pixels:3,
    previous:{rect:[.465,.49,.528,.511],polygon,feather:5}});
  const {rect,coverage}=selected.selection;
  assert.match(coverage,/^[a-f\d]{64}$/);
  const pathStroke={uv:true,clip:rect,coverage,radius:9/4096,hardness:.45,opacity:.64,flow:.23,spacing:.18,
    pressureMode:'both',stamps:[[.466,.503],[.488,.502,.75],[.499,.51,.5],[.523,.502,1]],breaks:[2],
    tip:{angle:27,roundness:.78,scatter:.18,grain:.33,seed:158}};
  // The saved mask mixes compacted pressure dabs with newer clipped strokes.
  const compactMask=Array.from({length:65},(_,i)=>({op:'image',action:'stroke',documentId:vector,
    layerId:shape,target:'mask',stroke:{uv:true,radius:.0013,hardness:.62,opacity:.52,value:i%2?.22:.61,
      stamps:[[.473+i*.00056,.501+Math.sin(i)*.002,.6]]}}));
  const initialMasks=await api(paint+'/commands',{revision:created.revision,operations:[
    {op:'image',action:'addLayer',documentId:vector,layerId:'vector-ramp',kind:'gradient',patch:{
      gradient:{kind:'linear',start:[.46,.49],end:[.54,.53],colors:['#e0241e','#184fe0'],alpha:[.17,.64],clip:rect,coverage}
    }},
    {op:'image',action:'addLayer',documentId:vector,layerId:group,kind:'group',patch:{
      blend:'overlay',opacity:.62,maskEnabled:true,maskBase:.23,maskDensity:.78,maskFeather:3.5,
      maskGradient:{kind:'radial',start:[.492,.499],end:[.52,.507],colors:['#eeeeee','#272727'],
        alpha:[.81,.73],clip:rect,coverage},
      styles:{shadow:{enabled:true,color:'#1c2c43',opacity:59,x:7,y:-4,blur:3}}
    }},
    {op:'image',action:'addLayer',documentId:vector,layerId:shape,kind:'shape',parentId:group,patch:{
      x:.497,y:.501,scale:.06,rotation:16,opacity:.78,maskEnabled:true,maskBase:.32,maskDensity:.86,maskFeather:5,
      shape:{kind:'rectangle',width:230,height:65,fill:'#ffc050',stroke:'#151814',strokeWidth:2,cornerRadius:9},
      styles:{outline:{enabled:true,color:'#121823',width:3,position:'outside'}},
      maskGradient:{kind:'linear',start:[.475,.48],end:[.52,.524],colors:['#ababab','#d4d4d4'],alpha:[.33,.85]},
      edgeDecontaminate:{color:'#fafafa',amount:.4}
    }},
    ...[
      {rect:[.466,.486,.516,.514],opacity:.81,value:.95},
      {rect:[.498,.497,.532,.512],opacity:.57,value:.09}
    ].map(stroke=>({op:'image',action:'stroke',documentId:vector,layerId:shape,target:'mask',
      stroke:{uv:true,...stroke}})),
    ...compactMask
  ]});
  const vectorBound=await api(paint+'/commands',{revision:initialMasks.revision,operations:[
    {op:'image',action:'invertMask',documentId:vector,layerId:shape},
    {op:'image',action:'updateLayer',documentId:vector,layerId:shape,patch:{warp:corners}},
    {op:'image',action:'stroke',documentId:vector,layerId:shape,target:'mask',
      stroke:{...pathStroke,tip:{...pathStroke.tip,tipAsset:maps.color,textureAsset:maps.normal},value:.92}},
    {op:'image',action:'stroke',documentId:vector,layerId:group,target:'mask',
      stroke:{uv:true,rect:[.465,.49,.528,.511],polygon,feather:7,opacity:.54,value:.89}},
    {op:'image',action:'stroke',documentId:vector,layerId:shape,target:'mask',
      stroke:{uv:true,rect:[.48,.49,.522,.52],opacity:.63,value:.29}},
    {op:'image',action:'updateLayer',documentId:vector,layerId:shape,patch:{warp:smooth,x:.501,rotation:18}},
    {op:'image',action:'stroke',documentId:vector,layerId:shape,target:'mask',
      stroke:{uv:true,rect:[.496,.493,.519,.522],opacity:.55,value:.77}},
    {op:'image',action:'addLayer',documentId:vector,layerId:'vector-image',kind:'image',parentId:group,patch:{
      asset:maps.color,scale:.052,x:.511,y:.5,rotation:21,stretch:[-.8,.56],blend:'screen',opacity:.51,clipped:true,
      warp:{mode:'mesh',points:[[0,0],[.49,-.02],[.98,.032],[.04,.51],[.55,.46],[1.06,.49],[-.022,.96],[.48,.95],[.99,.98]]},
      styles:{overlay:{enabled:true,color:'#adddee'},gradient:{enabled:false,start:'#442288',end:'#18bb91',angle:25}}
    }},
    {op:'image',action:'addLayer',documentId:vector,layerId:'vector-blur',kind:'adjustment',parentId:group,patch:{
      clipped:true,opacity:.67,blend:'screen',maskEnabled:true,maskBase:.31,
      adjustment:{type:'gaussianBlur',radius:7.4}
    }},
    {op:'image',action:'addLayer',documentId:vector,layerId:'vector-exposure',kind:'adjustment',patch:{
      opacity:.72,maskEnabled:true,maskDensity:.8,maskBase:.4,
      adjustment:{type:'exposure',exposure:.7,offset:.03,gamma:1.12}
    }},
    {op:'image',action:'addLayer',documentId:vector,layerId:'vector-sharpen',kind:'adjustment',patch:{
      opacity:.78,maskEnabled:false,adjustment:{type:'unsharpMask',radius:4.7,amount:134,threshold:17}
    }},
    {op:'image',action:'linkedColorCopy',documentId:vector,newDocumentId:colorCopy,newLayerId:'original-vector',
      patch:{colorSpace:'rec2020'}},
    {op:'image',action:'linkedColorCopy',documentId:colorCopy,newDocumentId:vectorOutput,newLayerId:instance,
      patch:{colorSpace:'linear-srgb'}},
    {op:'image',action:'duplicateLayer',documentId:vectorOutput,layerId:instance,patch:{id:second}},
    {op:'image',action:'updateLayer',documentId:vectorOutput,layerId:instance,
      patch:{x:.49,scale:.056,rotation:5,warp:{mode:'skew',points:[[0,.01],[1.07,.01],[1,.98],[-.07,.98]]}}},
    {op:'image',action:'updateLayer',documentId:vectorOutput,layerId:second,
      patch:{x:.518,scale:.041,opacity:.64,blend:'overlay',warp:{...corners,mode:'distort'}}},
    {op:'image',action:'resizeImage',documentId:vector,patch:{width:272,height:112}},
    {op:'update',id,patch:{materialId:null,maps:{},channels:{color:true,metallic:false,roughness:true,normal:true}}},
    ...['color','roughness','normal'].map(channel=>({op:'image',action:'bind',documentId:vectorOutput,channel,materialLayerId:id}))
  ]});
  assert.deepEqual(vectorBound.paint.imageDocuments[vectorOutput].layers.map(layer=>layer.embedded),
    Array(2).fill({documentId:colorCopy,width:320,height:96}));
  assert.equal(vectorBound.paint.imageDocuments[colorCopy].layers[0].embedded.width,320);
  assert.equal(vectorBound.paint.imageDocuments[vector].width,272);
  const warpedShape=vectorBound.paint.imageDocuments[vector].layers.find(layer=>layer.id===shape);
  assert.deepEqual(warpedShape.maskWarpSteps.map(step=>step.to.mode),['perspective','smooth']);
  assert.ok(warpedShape.maskStrokes.some(stroke=>stroke.strokeBlock&&stroke.inverted));
  assert.deepEqual([...new Set(warpedShape.maskStrokes.filter(stroke=>!stroke.strokeBlock)
    .map(stroke=>stroke.maskWarpIndex??0))],[0,1,2]);
  const drawOp=(action,options)=>({op:'image',action,documentId:drawing,layerId:pixelsLayer,...options});
  const pixelEdit=(stroke)=>drawOp('stroke',{target:'pixels',stroke:{uv:true,erase:false,...stroke}});
  const seeded=await api(paint+'/commands',{revision:vectorBound.revision,operations:[
    {op:'image',action:'create',documentId:drawing,patch:{name:'非方形投影画稿',width:320,height:96,colorSpace:'display-p3'}},
    drawOp('addLayer',{kind:'shape',patch:{
      x:.496,y:.499,scale:.056,rotation:3,
      shape:{kind:'rectangle',width:214,height:68,fill:'#ed441f',stroke:'#cc8830',strokeWidth:2,cornerRadius:7},
      opacity:.84
    }})
  ]});
  const checkpoint=await api(paint+'/image-layer-bake',{revision:seeded.revision,documentId:drawing,
    action:'rasterize',layerIds:[pixelsLayer]});
  assert.match(checkpoint.paint.imageDocuments[drawing].layers[0].raster,/^[a-f\d]{64}$/);
  const capture=mode=>api(paint+'/image-clone-source',{
    revision:checkpoint.revision,documentId:drawing,layerId:pixelsLayer,mode
  });
  const {asset:cloneSource}=await capture('current');
  const {asset:healBackdrop}=await capture('visible');
  const retouch=(clone,stamps,selection={})=>pixelEdit({
    clone,stamps,radius:11/4096,hardness:.57,flow:.36,spacing:.19,opacity:.74,
    color:'#000000',...selection
  });
  const bound=await api(paint+'/commands',{revision:checkpoint.revision,operations:[
    pixelEdit({rect:[.487,.493,.532,.509],color:'#24baec',opacity:.72}),
    drawOp('updateLayer',{patch:{alphaLocked:true}}),
    pixelEdit({...pathStroke,color:'#f5dd11',tip:{...pathStroke.tip,tipAsset:maps.color}}),
    drawOp('updateLayer',{patch:{alphaLocked:false}}),
    pixelEdit({rect:[.490,.495,.506,.507],color:'#cc338a',opacity:.31,coverage}),
    pixelEdit({clip:[.47,.49,.53,.509],flood:{point:[.474,.502],tolerance:5,contiguous:true},
      color:'#2347a3',opacity:.51}),
    pixelEdit({radius:4/4096,hardness:.66,color:'#000000',opacity:.83,erase:true,
      stamps:[[.497,.497,.6],[.502,.502,.85],[.507,.505,1]]}),
    drawOp('clear',{rect:[.488,.49,.515,.51],coverage,feather:3}),
    retouch({offset:[-.012,.004]},[[.511,.50],[.516,.503],[.522,.505]]),
    drawOp('updateLayer',{patch:{alphaLocked:true}}),
    retouch({offset:[-.016,.002],asset:cloneSource},[[.504,.496],[.510,.498],[.516,.499]]),
    drawOp('updateLayer',{patch:{alphaLocked:false}}),
    retouch({kind:'heal',offset:[-.011,-.001],asset:cloneSource,backdrop:healBackdrop},
      [[.495,.502],[.501,.504],[.506,.505]],{clip:rect,coverage}),
    retouch({kind:'spot',offset:[0,0],asset:cloneSource},
      [[.482,.498],[.487,.499],[.490,.501]],{clip:rect,coverage}),
    drawOp('transform',{transform:{rect:[.465,.49,.529,.511],coverage,angle:8.6,
      offset:[.003,-.002],scale:[.91,1.07],interpolation:'linear'}}),
    drawOp('transform',{transform:{rect:[.465,.49,.523,.511],angle:0,offset:[.009,-.001],
      scale:[-.87,1],copy:true,interpolation:'nearest'}}),
    {op:'image',action:'linkedColorCopy',documentId:drawing,newDocumentId:paintedCopy,newLayerId:'original-pixels',
      patch:{colorSpace:'srgb'}},
    {op:'image',action:'bind',documentId:paintedCopy,channel:'normal',materialLayerId:id}
  ]});
  assert.deepEqual(bound.paint.layers.at(-1).documentMaps,{color:vectorOutput,roughness:vectorOutput,normal:paintedCopy});
  const boundBake=await compareFrozenBake(bound,'triplanar-document');
  for(const ending of ['color.png','roughness.png','normal.png']){
    const file=Object.keys(boundBake.paintReport.files).find(name=>name.toLowerCase().endsWith(ending));
    assert.ok(file);
    assert.notEqual(boundBake.paintReport.files[file],result.paintReport.files[file]);
  }
  const boundJob=path.join(folder,'store','projects',bound.id,'jobs',boundBake.id);
  assert.ok(!(await fs.readdir(boundJob)).some(name=>name.startsWith('document-pixels-')));
  const frozen=JSON.parse(await fs.readFile(path.join(boundJob,'paint-input.json'),'utf8'));
  const nativeDraft=path.join(folder,'vector-native-draft'),referenceDraft=path.join(folder,'vector-reference-draft');
  const draft={...frozen,draft:true,out:nativeDraft};
  const commands=[];
  await bakeMaterialStack(draft,path.join(folder,'vector-native-input.json'),async(exe,args)=>{
    commands.push(args[0]);
    assert.ok(['stage-material-documents','bake-material-fills'].includes(args[0]));
    execFileSync(exe,args,{windowsHide:true,timeout:90000});
    if(args[0]!=='stage-material-documents')return;
    const config=JSON.parse(await fs.readFile(args[1],'utf8'));
    const native=JSON.parse(await fs.readFile(config.documentSources,'utf8'));
    const docFile=native.rasters[paintedCopy];
    const reference=path.join(folder,'pixel-reference.rgba');
    execFileSync(python,['-c',[
      'import json,sys',
      'from paint_worker import material_document_pixels',
      'from pathlib import Path',
      'cfg=json.loads(Path(sys.argv[1]).read_bytes())',
      'Path(sys.argv[3]).write_bytes(material_document_pixels(cfg,sys.argv[2],1024).tobytes())'
    ].join('\n'),args[1],paintedCopy,reference],{cwd:path.join(import.meta.dirname,'..'),windowsHide:true,timeout:90000});
    assert.equal((await fs.stat(reference)).size,docFile.width*docFile.height*4);
    assert.deepEqual(await fs.readFile(path.join(path.dirname(config.documentSources),docFile.file)),
      await fs.readFile(reference));
  });
  assert.deepEqual(commands,['stage-material-documents','bake-material-fills']);
  const legacyDraft=path.join(folder,'vector-legacy-input.json');
  await fs.writeFile(legacyDraft,JSON.stringify({...draft,out:referenceDraft}));
  execFileSync(python,[path.join(import.meta.dirname,'../paint_worker.py'),legacyDraft],{windowsHide:true,timeout:90000});
  const draftReport=JSON.parse(await fs.readFile(path.join(nativeDraft,'report.json'),'utf8'));
  assert.deepEqual(draftReport.resolution,[1024,1024]);
  assert.deepEqual(draftReport,JSON.parse(await fs.readFile(path.join(referenceDraft,'report.json'),'utf8')));
  assert.deepEqual(await fs.readFile(path.join(nativeDraft,'coverage.png')),
    await fs.readFile(path.join(referenceDraft,'coverage.png')));
  const painted=await sample(bound);
  const undone=await api(paint+'/undo',{revision:bound.revision});
  assert.ok(!(await sample(undone)).equals(painted));
  const redone=await api(paint+'/redo',{revision:undone.revision});
  assert.ok((await sample(redone)).equals(painted));
  await page.reload();
  const reopened=await api(url);
  assert.deepEqual(reopened.paint.imageDocuments[drawing],bound.paint.imageDocuments[drawing]);
  assert.ok((await sample(reopened)).equals(painted));
  const backToCheckpoint=await api(paint+'/undo',{revision:reopened.revision});
  const backToSeed=await api(paint+'/undo',{revision:backToCheckpoint.revision});
  const backToVector=await api(paint+'/undo',{revision:backToSeed.revision});
  const beforeInversion=await api(paint+'/undo',{revision:backToVector.revision});
  const emptyVector=await api(paint+'/undo',{revision:beforeInversion.revision});
  doc=await api(paint+'/undo',{revision:emptyVector.revision});
  assert.ok((await sample(doc)).equals(final));
  console.log('Nested instances, five warp modes, weighted selections and inverted brush blocks match the 1K and 4K reference bytes.');
  console.log('Pixel checkpoint, retouch, locked alpha, erasure, bucket, clear and transforms match the RGBA reference and reopen.');
  const decalName='画布贴花样张.png';
  const translucent=path.join(folder,'translucent.png');
  execFileSync(python,['-c',[
    'from PIL import Image','from sys import argv','image=Image.open(argv[1]).convert("RGBA")',
    'image.putalpha(Image.linear_gradient("L").resize(image.size))','image.save(argv[2])'
  ].join('\n'),path.join(folder,'color.png'),translucent]);
  const placed=(await api(paint+'/assets',{revision:doc.revision,name:decalName,
    data:(await fs.readFile(translucent)).toString('base64'),placement:{x:.37,y:.40}})).document;
  const decal=placed.paint.layers.find(layer=>layer.name===decalName);
  assert.equal(decal.space,'uv');
  const placedPixels=await sample(placed);
  assert.ok(!placedPixels.equals(final));
  await page.reload();
  await page.getByRole('button',{name:decalName,exact:true}).click();
  const projection=page.locator('details[data-property-section=projection]:visible').first();
  if(await projection.getAttribute('open')===null)await projection.locator('summary').click();
  const rotation=projection.getByRole('spinbutton',{name:'旋转角度',exact:true});
  const savingDecal=page.waitForResponse(response=>response.url().endsWith('/paint/commands'));
  await rotation.fill('37.25');await rotation.press('Tab');
  const decalResponse=await savingDecal;
  assert.ok(decalResponse.ok(),await decalResponse.text());
  const turnedDecal=await decalResponse.json();
  assert.equal(turnedDecal.paint.layers.find(layer=>layer.id===decal.id).rotation,37.25);
  const turnedPixels=await sample(turnedDecal,'canvas-decal');
  assert.ok(!turnedPixels.equals(placedPixels));
  const decalUndo=await api(paint+'/undo',{revision:turnedDecal.revision});
  assert.ok((await sample(decalUndo)).equals(placedPixels));
  const decalRedo=await api(paint+'/redo',{revision:decalUndo.revision});
  await page.goto(origin);await page.goto(origin+'/paint.html?project='+decalRedo.id);
  assert.ok((await sample(decalRedo)).equals(turnedPixels));
  await shown(decalRedo,'canvas-decal-view');
  const decalBake=await compareFrozenBake(decalRedo,'canvas-decal');
  assert.equal(decalBake.paintReport.protectedTexelsWritten,0);
  const canvasColor=await fetch(origin+decalBake.colorUrl);
  assert.ok(canvasColor.ok);
  await fs.writeFile(path.join(folder,'canvas-decal-color.png'),Buffer.from(await canvasColor.arrayBuffer()));
  console.log('Canvas decal placement, UI rotation, exact undo/redo, reopen and 4K bake passed.');
  const spatialName='三维投影样张';
  const spatial=await api(paint+'/commands',{revision:decalRedo.revision,operations:[
    {op:'add',kind:'decal',patch:{name:spatialName,image:maps.color,
      projector:{center:[-.65,0,0],normal:[.11,.07,1],up:[0,1,0],size:.85,depth:.20,rotation:0}}}
  ]});
  const projectedDecal=spatial.paint.layers.find(layer=>layer.name===spatialName);
  const spatialPixels=await sample(spatial);
  assert.ok(!spatialPixels.equals(turnedPixels));
  const underRivet=(128*256+61)*15;
  assert.deepEqual(spatialPixels.subarray(underRivet,underRivet+3),turnedPixels.subarray(underRivet,underRivet+3));
  await page.reload();
  await page.getByRole('button',{name:spatialName,exact:true}).click();
  if(await projection.getAttribute('open')===null)await projection.locator('summary').click();
  const savingProjection=page.waitForResponse(response=>response.url().endsWith('/paint/commands'));
  await rotation.fill('26.25');await rotation.press('Tab');
  const projectedResponse=await savingProjection;
  assert.ok(projectedResponse.ok(),await projectedResponse.text());
  const rotatedSpatial=await projectedResponse.json();
  assert.equal(rotatedSpatial.paint.layers.find(layer=>layer.id===projectedDecal.id).projector.rotation,26.25);
  const rotatedPixels=await sample(rotatedSpatial,'spatial-decal');
  assert.ok(!rotatedPixels.equals(spatialPixels));
  const spatialUndo=await api(paint+'/undo',{revision:rotatedSpatial.revision});
  assert.ok((await sample(spatialUndo)).equals(spatialPixels));
  const spatialRedo=await api(paint+'/redo',{revision:spatialUndo.revision});
  await page.reload();
  assert.ok((await sample(spatialRedo)).equals(rotatedPixels));
  await shown(spatialRedo,'spatial-decal-view');
  const spatialBake=await compareFrozenBake(spatialRedo,'spatial-decal');
  assert.equal(spatialBake.paintReport.protectedTexelsWritten,0);
  const spatialColor=await fetch(origin+spatialBake.colorUrl);
  assert.ok(spatialColor.ok);
  await fs.writeFile(path.join(folder,'spatial-decal-color.png'),Buffer.from(await spatialColor.arrayBuffer()));
  console.log('Spatial decal occlusion, UI rotation, exact undo/redo, reopen and 4K bake passed.');
  const legacy=await api(paint+'/commands',{revision:spatialRedo.revision,operations:[
    {op:'add',kind:'decal',patch:{name:'旧顶视贴花',image:maps.color,x:.48,y:.5,scale:.4,rotation:18}}
  ]});
  await compareFrozenBake(legacy,'legacy-top-decal');
  console.log('Canvas, spatial and legacy top-view decals match the Python 4K bytes and coverage.');
  const regionLayer=await api(paint+'/commands',{revision:legacy.revision,operations:[
    {op:'add',kind:'fill',patch:{name:'原表面三角面蒙版',maskEnabled:true,maskBase:0,
      values:{color:'#e6a031',metallic:0,roughness:.5}}}
  ]});
  const regionId=regionLayer.paint.layers.at(-1).id;
  // This point leaves the panel entirely after it moves +.075 on X.
  const trianglePaint=await api(paint+'/commands',{revision:regionLayer.revision,operations:[
    {op:'stroke',target:'mask',id:regionId,stroke:{region:'triangle',hit:[-.99,-.53,0,0,0,1],value:1,opacity:1}}
  ]});
  const triangleMask=await sample(trianglePaint,undefined,regionId);
  const regionPaint=await api(paint+'/commands',{revision:trianglePaint.revision,operations:[
    {op:'stroke',target:'mask',id:regionId,stroke:{radius:.11,hardness:.42,opacity:.74,mirrorX:true,value:.32,
      stamps:[[-.985,-.53,0,0,0,1,.21],[-.967,-.483,0,0,0,1,.7],[-.95,-.438,0,0,0,1],
        [-.62,.8,0,0,0,1,0]]}}
  ]});
  const originalMask=await sample(regionPaint,undefined,regionId);
  const regionPixels=Array.from({length:256*256},(_,i)=>originalMask[i*15]);
  assert.ok(regionPixels.filter(value=>value===255).length>100);
  assert.ok(regionPixels.some((value,i)=>i%256>185&&triangleMask[i*15]===0&&value>8&&value<255),
    'mirror must paint the opposite side at partial pressure');
  const viewport=await api(url+'/viewport');
  const topology=await api((await api(url+'/viewport/topology',{})).url);
  const glb=await fs.readFile(legacy.source.reviewSource);
  const model=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
  const steps=[{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,.075,0,0,1],targets:[{id:0}]}];
  const modeled=await api(paint+'/model',{revision:regionPaint.revision,modeling:{
    version:2,binding:viewport.key,modelSha256:viewport.modelSha256,
    steps,nativeSteps:nativeModelSteps(model,steps,topology)
  }});
  assert.equal(modeled.paint.layers.find(layer=>layer.id===projectedDecal.id).surfaceBinding,'original');
  assert.deepEqual(modeled.paint.layers.find(layer=>layer.id===regionId).maskStrokes.map(stroke=>stroke.surfaceBinding),
    ['original','original']);
  const movedMask=await sample(modeled,undefined,regionId);
  assert.deepEqual(Array.from({length:256*256},(_,i)=>movedMask[i*15]),regionPixels);
  const modeledBake=await compareFrozenBake(modeled,'decal-on-frozen-surface');
  console.log('Spatial decals, a triangle mask and a mirrored pressure stroke preserve their authored surface after a model edit.');
  const maskedFolder=await api(paint+'/commands',{revision:modeled.revision,operations:[
    {op:'add',kind:'group',patch:{name:'带噪声的磨损蒙版',mask:maps.color,maskEnabled:true,opacity:.73,maskEffects:[
      {...newMaskEffect('edgeWear'),edge:'both',width:8,blend:'add'},
      {...newMaskEffect('surfaceNoise'),scale:17.2,seed:129,opacity:.61,blend:'subtract'},
      {...newMaskEffect('levels'),black:.03,white:.91,gamma:1.23}
    ]}}
  ]});
  const folderId=maskedFolder.paint.layers.at(-1).id;
  const masked=await api(paint+'/commands',{revision:maskedFolder.revision,operations:[
    {op:'add',kind:'fill',parentId:folderId,patch:{name:'折角磨损底材',
      values:{color:'#35c187',roughness:.23,metallic:.62},maskEnabled:true,maskBase:.36,maskEffects:[
        {...newMaskEffect('height'),axis:'-x',blend:'max'},
        {...newMaskEffect('facing'),axis:'z',blend:'min',opacity:.87}
      ]}},
    {op:'update',id:projectedDecal.id,patch:{maskEnabled:true,maskBase:.78,maskEffects:[
      {...newMaskEffect('invert'),opacity:.54},
      {...newMaskEffect('levels'),gamma:.88}
    ]}}
  ]});
  assert.deepEqual(masked.paint.layers.find(layer=>layer.id===folderId).maskEffects.map(effect=>effect.kind),
    ['edgeWear','surfaceNoise','levels']);
  assert.deepEqual(masked.paint.layers.find(layer=>layer.name==='折角磨损底材').maskEffects.map(effect=>effect.kind),
    ['height','facing']);
  assert.deepEqual(masked.paint.layers.find(layer=>layer.id===projectedDecal.id).maskEffects.map(effect=>effect.kind),
    ['invert','levels']);
  const maskedBake=await compareFrozenBake(masked,'composed-generator-masks');
  assert.notDeepEqual(maskedBake.paintReport.files,modeledBake.paintReport.files);
  assert.ok(maskedBake.paintReport.writtenTexels>0);
  assert.equal(maskedBake.paintReport.protectedTexelsWritten,0);
  assert.equal(maskedBake.paintReport.conflictTexelsWritten,0);
  console.log('Folded-panel folder, fill and decal mask effects match all eight reference 4K texture hashes and coverage.');
  const fillId=masked.paint.layers.find(layer=>layer.name==='折角磨损底材').id;
  const brushed=await api(paint+'/commands',{revision:masked.revision,operations:[
    {op:'update',id:folderId,patch:{maskStrokeOrder:'after'}},
    {op:'stroke',target:'mask',id:folderId,stroke:{uv:true,rect:[.1,.15,.82,.88],
      regions:[[[[.1,.15],[.82,.15],[.82,.88],[.1,.88]],[[.3,.3],[.55,.3],[.55,.65],[.3,.65]]]],
      feather:17,value:.8,opacity:.48}},
    {op:'stroke',target:'mask',id:projectedDecal.id,stroke:{uv:true,radius:.085,hardness:.46,
      opacity:.79,clip:[.015,.09,.65,.88],polygon:[[.015,.09],[.65,.14],[.47,.88]],
      stamps:[[.09,.21,.27],[.17,.35],[.26,.48,.73],[.35,.67,1]],value:.25}},
    {op:'stroke',target:'mask',id:fillId,stroke:{region:'mesh',hit:[.625,-.333,0,0,0,1],value:.75,opacity:.55}},
    {op:'stroke',target:'mask',id:fillId,stroke:{region:'polygon',hit:[.475,.333,0,0,0,1],value:.19,opacity:.68}},
    {op:'stroke',target:'mask',id:fillId,stroke:{region:'island',hit:[.8,.333,0,0,0,1],value:1,opacity:.37}},
    {op:'stroke',target:'mask',id:fillId,stroke:{radius:.14,hardness:.37,opacity:.78,value:.07,
      stamps:[[-.075,-.16,-.1,1,.03,1,.3],[-.028,-.12,-.147,1,.01,1,.74],
        [-.005,-.055,-.17,1,.02,1,.86]]}},
    ...Array.from({length:65},(_,i)=>({op:'stroke',target:'mask',id:fillId,stroke:{
      uv:true,radius:.009,hardness:.35,opacity:.52,stamps:[[.1+i*.012,.45,i%2?.75:1]],
      value:i%3?.97:.02
    }}))
  ]});
  assert.ok(brushed.paint.layers.find(layer=>layer.id===fillId).maskStrokes.some(stroke=>stroke.strokeBlock&&stroke.bindings?.length));
  const brushedBake=await compareFrozenBake(brushed,'uv-hand-painted-masks');
  assert.notDeepEqual(brushedBake.paintReport.files,maskedBake.paintReport.files);
  assert.equal(brushedBake.paintReport.protectedTexelsWritten,0);
  assert.equal(brushedBake.paintReport.conflictTexelsWritten,0);
  console.log('UV and spatial pressure strokes, feathered regions and compacted fills match the 4K texture and coverage bytes.');
  if(process.env.ARACHNE_PROJECTION_EVIDENCE){
    const evidence=process.env.ARACHNE_PROJECTION_EVIDENCE;
    await fs.mkdir(evidence,{recursive:true});
    const files=['uv-view.png','tri-view.png','rotated-view.png','final.raw','baked-color.png','baked-normal.png',
      'canvas-decal.raw','canvas-decal-view.png','canvas-decal-color.png',
      'spatial-decal.raw','spatial-decal-view.png','spatial-decal-color.png'];
    for(const name of files)await fs.copyFile(path.join(folder,name),path.join(evidence,name));
  }
}
