import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {paintToolsPath} from '../paint-tools.mjs';
import {renderPngBytes,writeRenderPng} from '../render-png-bytes.mjs';
import {paintBakeFiles,preparePathTraceInput,publishPathTraceOutput} from '../file-fingerprint.mjs';
import {normalizeDeliveryOptions,deliveryEditorValues,updateDeliveryOptions,captureDeliverySettings,captureRenderPreset,checkRenderPreset,renderPresetPreferences,createRenderPreferences,sameDeliveryCamera,activeRenderBookmark,renderBookmarkCommands,editRenderBookmarks,checkedRenderBookmarks,renderBookmarkLimit} from '../public/paint-delivery-options.mjs';
import {pathTraceOptions,resolvePaintRenderSettings} from '../render-options.mjs';
import {pendingRenderFor} from '../public/paint-render-results.mjs';
import {OrthographicCamera,PerspectiveCamera,Vector3} from 'three';
import {applyProjectLens,projectFrame} from '../public/path-trace-camera.mjs';
import {validCameraSize} from '../public/camera-hud.mjs';
import {checkRenderOptics,matchesRenderOptics,renderOpticsDefaults} from '../public/render-optics.mjs';
import {checkRenderAppearance,displayParameters,matchesRenderAppearance,renderAppearanceDefaults} from '../public/render-appearance.mjs';
import {planRenderTextures,processMaterialDelivery,processPathTraceDelivery} from '../public/uv-selection-geometry.mjs';

const camera={projection:'perspective',eye:[12,6,12],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:20};
const advancedDefaults={device:'auto',maxBounces:12,transparent:false};
test('OIDN stays opt-in across presets, renders and pending job matching',()=>{
  const enabled=updateDeliveryOptions({framing:'auto'},{oidn:true});
  const saved=checkRenderPreset(captureRenderPreset(enabled));
  const restored=renderPresetPreferences(saved);
  const settings=pathTraceOptions(captureDeliverySettings(restored));
  assert.equal(settings.oidn,true);
  const raw=pathTraceOptions(captureDeliverySettings(updateDeliveryOptions(restored,{oidn:false})));
  assert.equal(Object.hasOwn(raw,'oidn'),false);
  const job={type:'paint-render',status:'running',revision:3,paintSettings:settings};
  const external={...job,extensionRenderer:{id:'clay'}};
  assert.equal(pendingRenderFor([external],3,settings),undefined);
  assert.equal(pendingRenderFor([external,job],3,settings),job);
  assert.equal(pendingRenderFor([job],3,settings),job);
  assert.equal(pendingRenderFor([job],3,raw),undefined);
  assert.throws(()=>pathTraceOptions({oidn:1}),/OIDN/);
  assert.throws(()=>updateDeliveryOptions(enabled,{oidn:'true'}));
});
test('render project edits preserve related settings across undo, redo and reopening',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const data=await mkdtemp(path.join(os.tmpdir(),'arachne-render-project-'));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const program=`
    import assert from 'node:assert/strict';
    import path from 'node:path';
    import {editPaint,validateProjectPaint} from './paint.mjs';
    import {atomic,projectDir,read,travel} from './store.mjs';
    import {nativeDemoTemplate} from './scripts/seed-native-demo.mjs';
    import {captureRenderPreset,normalizeProjectRender} from './public/paint-delivery-options.mjs';
    import {translateViewportCamera} from './public/uv-selection-geometry.mjs';
    import {renderAppearanceDefaults} from './public/render-appearance.mjs';
    import {renderLightingDefaults} from './public/render-lighting.mjs';
    import {renderOpticsDefaults} from './public/render-optics.mjs';
    const camera=${JSON.stringify(camera)};
    const region={enabled:true,crop:true,x0:.1,y0:.2,x1:.9,y1:.8};
    const preset=captureRenderPreset({width:1200,height:800,framing:'saved'});
    let doc=await nativeDemoTemplate();
    atomic(path.join(projectDir(doc.id),'project.json'),doc);
    const edit=(...operations)=>doc=editPaint(doc,{revision:doc.revision,operations},{visibility:{面框:true,镜片:true}});
    assert.throws(()=>edit({op:'renderPreset',preset}),/需要已保存的相机/);
    edit({op:'renderPreset',preset},{op:'renderCamera',camera},
      {op:'sceneCursor',position:[1,-.5,.25]},
      {op:'renderBookmark',action:'add',id:'detail',patch:{name:'  面框 🔍  ',camera}},
      {op:'renderRegion',region},{op:'renderOptics',optics:renderOpticsDefaults},
      {op:'renderAppearance',appearance:{...renderAppearanceDefaults,exposure:1}},
      {op:'renderLighting',lighting:{...renderLightingDefaults,preset:'studio'}},
      {op:'renderVisibility',visibility:{面框:true,镜片:false}});
    const settings=normalizeProjectRender(doc.paint,true);
    assert.equal(Object.keys(settings).length,9);
    assert.deepEqual(settings.renderVisibility,{镜片:false});
    assert.deepEqual(settings.renderRegion,region);
    assert.deepEqual(settings.sceneCursor,[1,-.5,.25]);
    assert.equal(settings.renderBookmarks[0].name,'面框 🔍');
    assert.equal(settings.renderPreset.framing,'saved');
    assert.throws(()=>edit({op:'renderRegion',region:{...region,y1:.201}}),/渲染区域无效/);
    assert.throws(()=>edit({op:'renderRegion'}),/渲染区域无效/);
    assert.throws(()=>edit({op:'renderCamera',camera:null,extra:undefined}),/不支持的属性/);
    assert.throws(()=>edit({op:'renderVisibility',visibility:{未知:false}}),/找不到渲染物体：未知/);
    assert.equal(read(doc.id).revision,doc.revision);
    const translated=translateViewportCamera(camera,[13,6,12]);
    assert.deepEqual(translated,{...camera,eye:[13,6,12],target:[1,0,0]});
    edit({op:'renderBookmark',action:'update',id:'detail',patch:{camera:translated}},
      {op:'renderCamera',camera:translated});
    assert.deepEqual(read(doc.id).paint.renderBookmarks[0].camera,translated);
    assert.deepEqual(read(doc.id).paint.renderCamera,translated);
    doc=travel(doc.id,doc.revision,'undo');
    assert.deepEqual(normalizeProjectRender(read(doc.id).paint,true),settings);
    edit({op:'renderCamera',camera:null},{op:'renderVisibility',visibility:{镜片:true}});
    assert.equal(doc.paint.renderCamera,undefined);
    assert.equal(doc.paint.renderVisibility,undefined);
    assert.equal(doc.paint.renderPreset.framing,'auto');
    doc=travel(doc.id,doc.revision,'undo');
    assert.deepEqual(normalizeProjectRender(read(doc.id).paint,true),settings);
    doc=travel(doc.id,doc.revision,'redo');
    const reopened=read(doc.id);
    assert.equal(reopened.paint.renderCamera,undefined);
    assert.equal(reopened.paint.renderPreset.framing,'auto');
    assert.equal(reopened.paint.renderBookmarks[0].name,'面框 🔍');
    assert.deepEqual(reopened.paint.renderRegion,region);
    validateProjectPaint(reopened);
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',program],{
    cwd:new URL('..',import.meta.url),encoding:'utf8',
    env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
  });
  assert.equal(result.status,0,result.error?.message??result.stderr);
});

test('baked channel delivery keeps slot paths, hashes and destination-specific channel rules aligned',()=>{
  const names={color:'f_16xl_BaseColor.png',metallic:'f_16xl_metallic.png',roughness:'f_16xl_roughness.png',
    alpha:'f_16xl_alpha.png',height:'f_16xl_height.png',ao:'f_16xl_ao.png'};
  const report={files:Object.fromEntries(Object.entries(names).map(([k,file])=>[file,createHash('sha256').update(k).digest('hex')]))};
  const slot='闩锁/A',directory='sets/'+createHash('sha256').update(slot).digest('hex');
  assert.equal(processMaterialDelivery({action:'directory',name:slot}),directory);
  const secondary={files:{...report.files,[names.alpha]:report.files[names.color]},
    activeChannels:['height','color','alpha','ao']};
  const plan=processMaterialDelivery({action:'render',report,sets:{[slot]:secondary}});
  assert.deepEqual(Object.keys(plan.maps),['color','metallic','roughness']);
  const shared=report.files[names.color];
  assert.deepEqual(plan.textureSets[slot],{color:'/input/texture-srgb-'+shared+'.png',alpha:'/input/texture-linear-'+shared+'.png',
    ao:'/input/texture-linear-'+report.files[names.ao]+'.png'});
  assert.equal(plan.files[plan.textureSets[slot].ao],directory+'/'+names.ao);
  assert.equal(plan.textureSetHashes[slot].ao,report.files[names.ao]);
  assert.deepEqual(processMaterialDelivery({action:'render',report:secondary,sets:{}}).maps,plan.textureSets[slot]);
  assert.equal(plan.textureSets[slot].color,plan.maps.color);
  assert.equal(plan.files[plan.maps.color],names.color);
  assert.equal(plan.files[plan.textureSets[slot].alpha],directory+'/'+names.alpha);
  assert.equal(Object.keys(plan.files).length,5);
  assert.equal(plan.textureSetHashes[slot].color,report.files[names.color]);
  assert.equal(Object.hasOwn(plan.textureSetHashes[slot],'height'),false);
  const {maps,activeChannels}=processMaterialDelivery({action:'maps',report:secondary});
  assert.deepEqual(activeChannels,secondary.activeChannels);
  assert.deepEqual(maps.ao,{file:names.ao,sha256:report.files[names.ao]});
  const manifest=processMaterialDelivery({action:'manifest',report:secondary,prefix:'slot/',active:activeChannels});
  assert.deepEqual(manifest.height,{file:'slot/textures/'+names.height,sha256:report.files[names.height],
    colorSpace:'linear',active:true,embedded:false});
  assert.equal(manifest.color.colorSpace,'sRGB');
  assert.equal(manifest.roughness.active,false);
  assert.throws(()=>processMaterialDelivery({action:'render',report:{files:{},activeChannels:['color']},sets:{}}),
    /烘焙贴图报告无效/);
});
test('native render input preserves slot channel bindings and registered surface marks',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const coverage='a'.repeat(64),asset='标记覆盖.png',textureRoot=path.resolve('baked maps');
  const assetRoot=path.resolve('workbench assets'),model={file:path.resolve('panel.glb'),sha256:'b'.repeat(64),uvSha256:'c'.repeat(64)};
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const bake={files:{'f_16xl_BaseColor.png':digest('paint'),'f_16xl_roughness.png':digest('rough'),'f_16xl_alpha.png':digest('alpha')},
    activeChannels:['color','roughness'],materialFingerprint:'paint-fingerprint'};
  const sets={'闩锁/A':{...bake,activeChannels:['alpha']},'A 壳':{...bake,activeChannels:['color']}};
  const request={settings:{width:128,height:96,samples:2,camera,fileFormat:'PNG',bitDepth:8,transparent:true},
    bookmark:{id:'close'},options:{visibility:{Hidden:false},lighting:{strength:1},
      bookmarks:[{id:'close',lighting:{strength:2}}],
      region:{enabled:true,crop:true,x0:.25,y0:.125,x1:.75,y1:.625}},
    material:'Shell',sourceMaterials:{Latch:{mark:{coverage}}},model,textureRoot,assetRoot,
    assets:{[coverage]:{file:asset}},defaultVisibility:{Original:false},
    bake,textureSetBakes:Object.fromEntries(Object.entries(sets).map(([name,report])=>[name,{report}]))};
  const {renderer,files,scene,proof}=await preparePathTraceInput(request);
  const expected=processMaterialDelivery({action:'render',report:bake,sets});
  assert.deepEqual(renderer.maps,expected.maps);
  assert.deepEqual(Object.keys(renderer.textureSets),Object.keys(sets));
  assert.deepEqual(renderer.textureSets,expected.textureSets);
  assert.deepEqual(proof.textureSets,expected.textureSetHashes);
  assert.deepEqual(files,{...Object.fromEntries(Object.entries(expected.files).map(([url,file])=>[url,path.join(textureRoot,file)])),
    ['/input/mark-'+coverage+'.png']:path.join(assetRoot,asset),'/input/model.glb':model.file});
  assert.deepEqual(renderer.lighting,{strength:2});
  const lighting={preset:'custom',lights:[]};
  const layered=await preparePathTraceInput({...request,settings:{...request.settings,viewLayer:'无灯'},
    options:{...request.options,lighting,layerLightingOverride:true}});
  assert.deepEqual(layered.renderer.lighting,lighting);
  assert.deepEqual(layered.scene.lighting,lighting);
  assert.deepEqual(renderer.defaultVisibility,{Original:false});
  assert.deepEqual(renderer.visibility,{Hidden:false});
  assert.deepEqual(scene.region.output,[64,48]);
  await assert.rejects(()=>preparePathTraceInput({...request,assets:{}}),/缺少投影标记素材/);
});
test('material archive plans keep numbered Unicode directories and reject incomplete packed inputs',()=>{
  const files={'f_16xl_BaseColor.png':'color-hash'},report={files,resolution:[4096,4096]};
  const name='Cafe\u0301///壳',directory='sets/'+createHash('sha256').update(name).digest('hex');
  const args={action:'archive',previewId:'preview',report,sets:{[name]:report,'Café-壳':report}};
  const plan=processMaterialDelivery(args);
  assert.equal(plan.preset,'separate');
  assert.equal(plan.sets[name].directory,'texture-sets/01-Café-壳');
  assert.equal(plan.sets['Café-壳'].directory,'texture-sets/02-Café-壳');
  const prefix=plan.sets[name].prefix;
  assert.equal(plan.files[prefix+'projection-report.json'],directory+'/report.json');
  assert.equal(plan.files[prefix+'textures/f_16xl_BaseColor.png'],directory+'/f_16xl_BaseColor.png');
  assert.equal(plan.sets[name].bake.files[prefix+'textures/f_16xl_BaseColor.png'],'color-hash');
  assert.throws(()=>processMaterialDelivery({...args,preset:'unreal-orm'}),/需要八通道/);
  assert.throws(()=>processMaterialDelivery({...args,preset:null}),/输出预设无效/);
});
test('render delivery checks the actual cropped PNG header and takes EXR metadata from the frozen scene',()=>{
  const settings={width:128,height:96,samples:6,camera,fileFormat:'OPEN_EXR',bitDepth:16,
    transparent:true,exrSpace:'lin_ap1_scene'};
  const bookmark={id:'closeup',name:'面板'};
  const scene=processPathTraceDelivery({action:'scene',settings,bookmark,options:{
    lighting:{strength:1},optics:{shiftX:.4},visibility:{},bookmarks:[{id:'closeup',lighting:{strength:2},optics:'source'}],
    region:{enabled:true,crop:true,x0:.25,y0:.125,x1:.75,y1:.625}
  }});
  assert.deepEqual(scene.region,{frame:[128,96],pixels:[32,12,96,60],crop:true,output:[64,48]});
  assert.deepEqual(scene.lighting,{strength:2});
  assert.equal(scene.optics,null);
  const header=Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000300806','hex');
  const worker={samples:6,camera,pngSha256:'a'.repeat(64),exrSha256:'b'.repeat(64)};
  const request={action:'finish',revision:3,settings,scene,bookmark,worker,
    proof:{modelSha256:'c'.repeat(64),uvSha256:'d'.repeat(64),textures:{color:'digest'},textureSets:{}}};
  const result=processPathTraceDelivery(request,header);
  assert.equal(result.colorSpace,'ACEScg（AP1）');
  assert.equal(result.colorInteropID,'lin_ap1_scene');
  assert.equal(result.alphaMode,'premultiplied');
  assert.equal(result.sha256,worker.exrSha256);
  assert.deepEqual(result.cameraBookmark,bookmark);
  assert.throws(()=>processPathTraceDelivery({...request,worker:{...worker,exrSha256:undefined}},header),/未返回 OpenEXR/);
  assert.throws(()=>processPathTraceDelivery({...request,worker:{...worker,samples:4}},header),/冻结的出图设置/);
  header[24]=16;
  assert.throws(()=>processPathTraceDelivery(request,header),/冻结的出图设置/);
  header[24]=8;
  header.writeUInt32BE(63,16);
  assert.throws(()=>processPathTraceDelivery(request,header),/冻结的出图设置/);
  assert.throws(()=>processPathTraceDelivery(request,header.subarray(0,25)),/冻结的出图设置/);
});
test('reused bake is published only after every staged file passes verification',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const root=await mkdtemp(path.join(os.tmpdir(),'arachne-reuse-bake-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const jobsRoot=path.join(root,'jobs'),source=path.join(jobsRoot,'first','paint');
  const destination=path.join(root,'next','paint','sets','材质'),staging=path.join(path.dirname(destination),'paint-reuse-fixture');
  await mkdir(source,{recursive:true});
  const map=Buffer.from('89504e470d0a1a0a0000000d4948445200001000000010000806','hex');
  const sha256=createHash('sha256').update(map).digest('hex');
  const maps=['f_16xl_BaseColor.png','f_16xl_metallic.png','f_16xl_roughness.png'];
  const sidecars=['base-metallic.png','base-roughness.png','base.png','coverage.png'];
  const expected={draft:false,revision:5,assetFingerprints:[],bindingFingerprint:'frozen',
    bakeFingerprint:'shared',allowLegacyFiles:true};
  const report={revision:4,resolution:[4096,4096],uv_unchanged:true,protectedTexelsWritten:0,
    conflictTexelsWritten:0,assetFingerprints:[],bindingFingerprint:'frozen',bakeFingerprint:'shared',
    files:Object.fromEntries(maps.map(name=>[name,sha256]))};
  await writeFile(path.join(source,'report.json'),JSON.stringify(report));
  await writeFile(path.join(jobsRoot,'first','job.json'),JSON.stringify({id:'first',revision:4,
    status:'completed',type:'paint-preview',paintReport:report}));
  await Promise.all([...maps,...sidecars.slice(0,-1)].map(name=>writeFile(path.join(source,name),map)));
  const request={action:'reuse',jobsRoot,jobIds:['first'],graph:false,publication:{staging,destination},...expected};
  assert.equal(await paintBakeFiles(request),null);
  assert.equal(existsSync(destination),false);
  assert.equal(existsSync(staging),false);
  await writeFile(path.join(source,'coverage.png'),map);
  const result=await paintBakeFiles(request);
  assert.deepEqual(result,{id:'first',revision:4,report:{...report,revision:5}});
  assert.deepEqual(JSON.parse(await readFile(path.join(destination,'report.json'),'utf8')),result.report);
  assert.equal(JSON.parse(await readFile(path.join(source,'report.json'),'utf8')).revision,4);
  for(const name of [...maps,...sidecars])assert.deepEqual(await readFile(path.join(destination,name)),map);
  assert.equal(existsSync(staging),false);
  assert.equal(await paintBakeFiles(request),null);
  assert.equal(existsSync(staging),false);
  assert.deepEqual(JSON.parse(await readFile(path.join(destination,'report.json'),'utf8')),result.report);

  const graphFiles=['color','metallic','roughness'].map(channel=>'node-paint-'+channel+'.png');
  const graphSourceFiles=Object.fromEntries(graphFiles.map(name=>[name,sha256]));
  const newer=path.join(jobsRoot,'newer','paint');
  await mkdir(newer,{recursive:true});
  for(const [id,folder,revision] of [['first',source,4],['newer',newer,5]]){
    const paintReport={...report,revision,graphSourceFiles};
    await Promise.all([...maps,...sidecars,...graphFiles].map(name=>writeFile(path.join(folder,name),map)));
    await writeFile(path.join(folder,'report.json'),JSON.stringify(paintReport));
    await writeFile(path.join(jobsRoot,id,'job.json'),JSON.stringify({id,revision,
      status:'completed',type:'paint-preview',paintReport}));
  }
  const recovered=path.join(path.dirname(destination),'recovered');
  const attempt=jobIds=>paintBakeFiles({...request,graph:true,jobIds,publication:{staging,destination:recovered}});
  for(const name of [maps[0],graphFiles[0]]){
    const damaged=Buffer.concat([map,Buffer.from([77])]);
    await writeFile(path.join(newer,name),damaged);
    assert.equal(await attempt(['newer']),null);
    assert.equal(existsSync(staging),false);
    assert.equal(existsSync(recovered),false);
    const fallback=await attempt(['newer','first']);
    assert.deepEqual(fallback,{id:'first',revision:4,report:{...report,revision:5,graphSourceFiles}});
    assert.deepEqual(await readFile(path.join(newer,name)),damaged);
    for(const file of [...maps,...graphFiles])assert.deepEqual(await readFile(path.join(recovered,file)),map);
    await rm(recovered,{recursive:true});
    await writeFile(path.join(newer,name),map);
  }
});

test('secondary cache batches keep slot order and isolate stale, missing and corrupt maps',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const root=await mkdtemp(path.join(os.tmpdir(),'arachne-reuse-slots-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const jobsRoot=path.join(root,'jobs'),staging=path.join(root,'pending');
  const map=Buffer.from('89504e470d0a1a0a0000000d4948445200001000000010000806','hex');
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const maps=['f_16xl_BaseColor.png','f_16xl_metallic.png','f_16xl_roughness.png'];
  const report={revision:4,resolution:[4096,4096],uv_unchanged:true,protectedTexelsWritten:0,
    conflictTexelsWritten:0,assetFingerprints:[],bindingFingerprint:'frozen',bakeFingerprint:'shared',
    files:Object.fromEntries(maps.map(name=>[name,digest(map)]))};
  const slots=['失效','甲','损坏','空','乙'];
  const job={id:'source',revision:4,type:'paint-preview',status:'completed',textureSetBakes:{}};
  for(const name of slots.filter(name=>name!=='空')){
    const folder=path.join(jobsRoot,job.id,'paint','sets',digest(name));
    await mkdir(folder,{recursive:true});
    for(const file of [...maps,'base-metallic.png','base-roughness.png','base.png','coverage.png'])
      await writeFile(path.join(folder,file),file===maps[2]&&name==='损坏'?Buffer.concat([map,map]):map);
    const saved={...report,bakeFingerprint:name==='失效'?'old':'shared'};
    await writeFile(path.join(folder,'report.json'),JSON.stringify(saved));
    job.textureSetBakes[name]={report:saved};
  }
  await writeFile(path.join(jobsRoot,job.id,'job.json'),JSON.stringify(job));
  const sets=slots.map(name=>({name,graph:false,draft:false,revision:5,assetFingerprints:[],
    bindingFingerprint:'frozen',bakeFingerprint:'shared',allowLegacyFiles:true}));
  const result=await paintBakeFiles({action:'reuseSets',jobsRoot,jobIds:[job.id],sets,staging});
  assert.deepEqual(result.map(slot=>slot?.report.revision??null),[null,5,null,null,5]);
  for(const [i,name] of slots.entries()){
    assert.equal(existsSync(path.join(staging,'.pending-'+i)),false);
    const target=path.join(staging,digest(name));
    if(!result[i])assert.equal(existsSync(target),false);
    else assert.deepEqual(await readFile(path.join(target,maps[0])),map);
  }
});

test('render publication verifies staged output as well as the model and texture files',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const root=await mkdtemp(path.join(os.tmpdir(),'arachne-render-publish-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const [pending,destination,primary,secondary]=['pending','out','primary','secondary'].map(name=>path.join(root,name));
  await Promise.all([pending,primary,secondary].map(folder=>mkdir(folder)));
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const preview=Buffer.from('89504e470d0a1a0a0000000d4948445200000080000000600806','hex');
  const map=Buffer.from(preview);
  map.writeUInt32BE(4096,16);map.writeUInt32BE(4096,20);
  const model=Buffer.from('frozen model bytes'),modelFile=path.join(root,'model.glb');
  const maps=['f_16xl_BaseColor.png','f_16xl_metallic.png','f_16xl_roughness.png'];
  const report={revision:7,resolution:[4096,4096],uv_unchanged:true,protectedTexelsWritten:0,
    conflictTexelsWritten:0,assetFingerprints:[],bindingFingerprint:'frozen',
    files:Object.fromEntries(maps.map(name=>[name,digest(map)]))};
  for(const folder of [primary,secondary]){
    await Promise.all(maps.map(name=>writeFile(path.join(folder,name),map)));
    await writeFile(path.join(folder,'report.json'),JSON.stringify(report));
  }
  await writeFile(path.join(pending,'render.png'),preview);
  const request={pending,destination,render:{action:'finish',revision:7,
    settings:{width:128,height:96,samples:1,camera,fileFormat:'PNG',bitDepth:8,transparent:true},
    scene:{lighting:null,appearance:null,optics:null},worker:{camera,samples:1,pngSha256:digest(preview)},
    proof:{modelSha256:digest(model),uvSha256:digest(model),textures:{},textureSets:{}}},
    bakes:[primary,secondary].map(folder=>({folder,report,expected:{revision:7,draft:false,
      assetFingerprints:[],bindingFingerprint:'frozen',allowLegacyFiles:true}})),
    inputs:[{file:modelFile,sha256:digest(model),changed:'登记模型在出图过程中变化'}]};
  const secondaryMap=path.join(secondary,maps[2]);
  await writeFile(modelFile,model);
  await writeFile(secondaryMap,Buffer.concat([map,Buffer.from('changed')]));
  await assert.rejects(()=>publishPathTraceOutput(request),/预览贴图尺寸或指纹变化/);
  await assert.rejects(readFile(path.join(destination,'render.png')),{code:'ENOENT'});
  await writeFile(secondaryMap,map);
  await writeFile(modelFile,'changed');
  await assert.rejects(()=>publishPathTraceOutput(request),/登记模型在出图过程中变化/);
  await assert.rejects(readFile(path.join(pending,'validation.json')),{code:'ENOENT'});
  await writeFile(modelFile,model);
  const pngPath=path.join(pending,'render.png'),exrPath=path.join(pending,'render.exr');
  await writeFile(pngPath,Buffer.concat([preview,Buffer.from('changed after encoding')]));
  await assert.rejects(()=>publishPathTraceOutput(request),/出图 PNG 在发布前发生变化/);
  await writeFile(pngPath,preview);
  const exrRequest={...request,render:{...request.render,
    settings:{...request.render.settings,fileFormat:'OPEN_EXR',bitDepth:16},
    worker:{...request.render.worker,exrSha256:digest(Buffer.from('sealed OpenEXR'))}}};
  await assert.rejects(()=>publishPathTraceOutput(exrRequest),/缺少核验文件：render\.exr/);
  await writeFile(exrPath,'changed OpenEXR');
  await assert.rejects(()=>publishPathTraceOutput(exrRequest),/出图 OpenEXR 在发布前发生变化/);
  await assert.rejects(readFile(path.join(destination,'render.png')),{code:'ENOENT'});
  await assert.rejects(readFile(path.join(pending,'validation.json')),{code:'ENOENT'});
  await rm(exrPath);
  const validation=await publishPathTraceOutput(request);
  assert.deepEqual(JSON.parse(await readFile(path.join(destination,'validation.json'),'utf8')),validation);
  assert.equal(digest(await readFile(path.join(destination,'render.png'))),validation.pngSha256);
  await assert.rejects(readFile(path.join(pending,'render.png')),{code:'ENOENT'});
});
test('an obsolete 1K bake directs the user to regenerate the workbench preview',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-1k-bake-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const bytes=Buffer.from('89504e470d0a1a0a0000000d4948445200000400000004000806','hex');
  const hash=createHash('sha256').update(bytes).digest('hex');
  const maps=['f_16xl_BaseColor.png','f_16xl_metallic.png','f_16xl_roughness.png'];
  const report={revision:7,draft:true,resolution:[1024,1024],uv_unchanged:true,protectedTexelsWritten:0,
    conflictTexelsWritten:0,assetFingerprints:[],bindingFingerprint:'frozen',
    files:Object.fromEntries(maps.map(name=>[name,hash]))};
  await Promise.all(maps.map(name=>writeFile(path.join(folder,name),bytes)));
  await writeFile(path.join(folder,'report.json'),JSON.stringify(report));
  const request={action:'verify',folder,report,revision:7,draft:true,
    assetFingerprints:[],bindingFingerprint:'frozen',allowLegacyFiles:true};
  assert.equal(await paintBakeFiles(request),null);
  await assert.rejects(()=>paintBakeFiles({...request,revision:8}),
    {message:'1K 烘焙预览已失效，请重新生成当前工程修订的预览'});
});
test('render texture budgets keep source extents and reduce only oversized uploads',()=>{
  const limits={width:384,height:384,maxEdge:8192,maxLayers:32,software:false};
  assert.deepEqual(planRenderTextures([[4096,64],[64,64]],limits),
    {atlas:[4096,64],layers:[[4096,64],[64,64]],reduced:false});
  assert.deepEqual(planRenderTextures([[4096,2048],[63,32]],{...limits,maxEdge:1024}),
    {atlas:[1024,512],layers:[[1024,512],[63,32]],reduced:true});
  const large=[[4096,4096],[4096,4096]];
  const budget=planRenderTextures(large,{...limits,software:true,width:2304,height:1536});
  assert.deepEqual(budget,{atlas:[3899,3899],layers:[[3899,3899],[3899,3899]],reduced:true});
  const small=planRenderTextures(large,{...limits,software:true,width:2304,height:1536,memoryMiB:4096});
  const roomy=planRenderTextures(large,{...limits,software:true,width:2304,height:1536,memoryMiB:24576});
  assert.ok(small.atlas[0]<roomy.atlas[0]);
  assert.throws(()=>planRenderTextures([[0,64]],limits),/源贴图尺寸/);
  assert.throws(()=>planRenderTextures(large,{...limits,maxLayers:1}),/纹理层数/);
  assert.throws(()=>planRenderTextures(large,{...limits,software:true,width:4096,height:4096}),/内存预算/);
});

test('display transforms share exposure, gamma and contrast with frozen Cycles comparisons',()=>{
  const requested={...renderAppearanceDefaults,look:'AgX - Medium Low Contrast',exposure:-2.5,gamma:1.8};
  assert.deepEqual(checkRenderAppearance(requested),requested);
  assert.deepEqual([...displayParameters(requested)],[2**-2.5,1/1.8,.8]);
  assert.deepEqual([...displayParameters({...requested,look:'AgX - Medium High Contrast'})],[2**-2.5,1/1.8,1.2]);
  assert.throws(()=>checkRenderAppearance({...requested,viewTransform:'Raw'}),/变换或对比度/);
  assert.throws(()=>checkRenderAppearance({...requested,unexpected:undefined}),/色彩设置/);
  assert.equal(matchesRenderAppearance(requested,{...requested,gamma:Math.fround(requested.gamma)}),true);
  assert.equal(matchesRenderAppearance(requested,{...requested,gamma:1.9}),false);
});

test('portrait framing and saved cameras retain their clipping and lens rules',()=>{
  const center=[2,-3,5],radius=1.25;
  const portrait=projectFrame({width:149,height:301},center,radius);
  const expected=new Vector3(1,.75,1).normalize().multiplyScalar(
    radius/Math.sin(19*149/301*Math.PI/180)*1.12).add(new Vector3(...center));
  assert.ok(expected.distanceTo(new Vector3(...portrait.view.eye))<1e-12);
  assert.deepEqual(portrait.view.target,center);
  assert.equal(portrait.near,.00001);
  assert.ok(Math.abs(portrait.far-(expected.distanceTo(new Vector3(...center))+radius*4))<1e-12);
  const saved={...camera,projection:'orthographic',orthoHeight:8};
  const landscape=projectFrame({width:512,height:256,camera:saved},center,radius);
  assert.deepEqual(landscape.view,saved);
  assert.deepEqual([landscape.halfX,landscape.halfY],[8,4]);
});

test('camera lens applies target or manual focus and compares the observed Cycles report',()=>{
  const optics=checkRenderOptics({...renderOpticsDefaults,blades:5,rotation:-37});
  assert.throws(()=>checkRenderOptics({...optics,blades:2}),/景深数值/);
  assert.throws(()=>checkRenderOptics({...optics,fStop:0}),/景深数值/);
  assert.throws(()=>checkRenderOptics({...optics,fStop:undefined}),/景深数值/);
  assert.throws(()=>checkRenderOptics({...optics,unexpected:undefined}),/景深设置/);
  const camera=new PerspectiveCamera(),target=[.1,-1,3.5];
  camera.position.set(2,3,4);
  applyProjectLens(camera,optics,target);
  const distance=camera.position.distanceTo(new Vector3(...target));
  assert.ok(Math.abs(camera.focusDistance-distance)<1e-12);
  assert.equal(camera.apertureBlades,5);
  assert.ok(Math.abs(camera.apertureRotation+37*Math.PI/180)<1e-12);
  assert.equal(matchesRenderOptics(optics,{...optics,targetDistance:distance,focusDistance:Math.fround(distance)}),true);
  assert.equal(matchesRenderOptics(optics,{...optics,targetDistance:distance,focusDistance:distance+.01}),false);
  applyProjectLens(camera,{...optics,focusMode:'distance',focusDistance:5});
  assert.equal(camera.focusDistance,5);
  applyProjectLens(camera,{...optics,enabled:false});
  assert.equal(camera.bokehSize,0);
  const ortho=new OrthographicCamera();
  applyProjectLens(ortho,optics,target);
  assert.equal(ortho.focusDistance,undefined);
});

test('a pending shot only covers the same revision, viewpoint and output settings',()=>{
  const settings={width:1024,height:768,samples:96,maxBounces:8,transparent:false,device:'cpu',fileFormat:'PNG',bitDepth:8,camera};
  const job={type:'paint-render',revision:8,status:'running',paintSettings:settings};
  assert.equal(pendingRenderFor([job],8,structuredClone(settings)),job);
  assert.equal(pendingRenderFor([job],9,settings),undefined);
  const layered={...job,paintSettings:{...settings,viewLayer:'机身'}};
  assert.equal(pendingRenderFor([layered],8,settings),undefined);
  assert.equal(pendingRenderFor([layered],8,{...settings,viewLayer:'镜头'}),undefined);
  assert.equal(pendingRenderFor([job,layered],8,layered.paintSettings),layered);
  assert.equal(pendingRenderFor([{...job,renderBookmark:{id:'rear',name:'Rear'}}],8,settings),undefined);
  for(const patch of [{camera:{...camera,eye:[12,4,12]}},{device:'auto'},{samples:32},{fileFormat:'OPEN_EXR',bitDepth:16}]){
    assert.equal(pendingRenderFor([job],8,{...settings,...patch}),undefined);
  }
  assert.equal(pendingRenderFor([{...job,status:'completed'}],8,settings),undefined);
  const queued={...job,status:'queued'};
  assert.equal(pendingRenderFor([{...job,renderBookmark:{id:'front'}},queued,job],8,settings),queued);
  const auto={...job,paintSettings:{...settings,camera:null}};
  assert.equal(pendingRenderFor([auto],8,{...settings,camera:undefined}),undefined);
  assert.equal(pendingRenderFor([auto],8,auto.paintSettings),auto);
});
test('invalid persisted render preferences use supported defaults',()=>{
  assert.deepEqual(normalizeDeliveryOptions(null),{framing:'auto',size:'960x720',quality:'standard'});
  assert.deepEqual(normalizeDeliveryOptions({framing:'source',size:'4096x4096',quality:999}),normalizeDeliveryOptions({}));
  assert.deepEqual(captureDeliverySettings({framing:'auto',size:'1080x1440',quality:'fast'},camera),
    {width:1080,height:1440,samples:16,...advancedDefaults,camera:null});
});
test('approved viewport camera is copied and never selects an old texture job',()=>{
  const view=structuredClone(camera),settings=captureDeliverySettings({framing:'viewport',quality:'high'},view);
  view.eye[0]=99;
  assert.equal(settings.camera.eye[0],12);assert.equal(settings.samples,128);assert.equal(settings.textureJobId,undefined);
  assert.throws(()=>captureDeliverySettings({framing:'viewport'}),/三维视口/);
});
test('camera size limits agree with render settings and preserve non-size options',()=>{
  const source=updateDeliveryOptions({},{width:2400,height:1800,samples:128,framing:'viewport'});
  for(const [width,height] of [[128,8192],[8192,128],[7680,4320],[1920,1080],[1201,901],[1800,2400]]){
    assert.equal(validCameraSize(width,height),true);
    const next=deliveryEditorValues(updateDeliveryOptions(source,{width,height}));
    assert.deepEqual(next,{...deliveryEditorValues(source),width,height});
  }
  for(const [width,height] of [[127,720],[960,8193],[NaN,1080],[1920,0],[128.5,256]]){
    assert.equal(validCameraSize(width,height),false);
    assert.throws(()=>updateDeliveryOptions(source,{width,height}));
  }
});
test('render editor custom values round-trip into the frozen delivery settings',()=>{
  const changed=updateDeliveryOptions({},{width:1024,height:800,samples:24,framing:'viewport'});
  assert.deepEqual(deliveryEditorValues(changed),{framing:'viewport',width:1024,height:800,samples:24,fileFormat:'PNG',bitDepth:null,...advancedDefaults});
  assert.deepEqual(normalizeDeliveryOptions(JSON.parse(JSON.stringify(changed))),changed);
  assert.deepEqual(captureDeliverySettings(changed,camera),{width:1024,height:800,samples:24,...advancedDefaults,camera});
  const preset=updateDeliveryOptions(changed,{width:1920,height:1080,samples:64});
  assert.equal(preset.size,'1920x1080');assert.equal(preset.quality,'standard');
  for(const patch of [{width:127},{height:8193},{samples:1.5},{bitDepth:'16'},{framing:'other'}])assert.throws(()=>updateDeliveryOptions(changed,patch));
  assert.equal(normalizeDeliveryOptions({size:'custom',width:0,height:100}).size,'960x720');
});
test('4K output and 16-bit PNG are frozen with high sample counts without affecting UV resolution',()=>{
  const preferences=updateDeliveryOptions({},{width:3840,height:2160,samples:2048,bitDepth:16});
  assert.equal(preferences.size,'3840x2160');
  const output=captureDeliverySettings(preferences);
  assert.deepEqual([output.width,output.height,output.samples,output.bitDepth],[3840,2160,2048,16]);
  assert.equal(captureDeliverySettings(updateDeliveryOptions(preferences,{bitDepth:null})).bitDepth,undefined);
});
test('Native output settings persist and are frozen together; invalid values are rejected',()=>{
  const patch={device:'cpu',maxBounces:5,transparent:true};
  const stored=updateDeliveryOptions({},patch);
  assert.deepEqual(normalizeDeliveryOptions(JSON.parse(JSON.stringify(stored))),stored);
  const output=captureDeliverySettings(stored,null);
  for(const [key,value] of Object.entries(patch))assert.equal(output[key],value);
  const reset=updateDeliveryOptions(stored,advancedDefaults);
  for(const key of Object.keys(advancedDefaults))assert.equal(reset[key],undefined);
  for(const bad of [{device:'metal'},{maxBounces:65},{maxBounces:1.2},{transparent:'true'}])assert.throws(()=>updateDeliveryOptions(stored,bad));
});
test('OpenEXR precision defaults and invalid format/depth combinations agree across clients',()=>{
  const half=updateDeliveryOptions({bitDepth:8},{fileFormat:'OPEN_EXR'});
  assert.equal(captureDeliverySettings(half).bitDepth,16);
  assert.equal(pathTraceOptions({fileFormat:'OPEN_EXR'}).bitDepth,16);
  const full=updateDeliveryOptions(half,{bitDepth:32});
  assert.deepEqual(pathTraceOptions(captureDeliverySettings(full)),captureDeliverySettings(full));
  assert.equal(captureDeliverySettings(updateDeliveryOptions(full,{fileFormat:'PNG'})).bitDepth,undefined);
  for(const patch of [{fileFormat:'JPEG'},{fileFormat:'PNG',bitDepth:32},{fileFormat:'OPEN_EXR',bitDepth:8}]){
    assert.throws(()=>pathTraceOptions(patch));
    assert.throws(()=>updateDeliveryOptions({},patch));
  }
});
test('saved output settings keep local devices and unsaved edits independent per project',t=>{
  const preset=captureRenderPreset(updateDeliveryOptions({},{width:1920,height:1080,framing:'saved',fileFormat:'OPEN_EXR',bitDepth:32,device:'gpu'}));
  const a={id:'a',paint:{renderPreset:preset,renderCamera:camera}},b={id:'b',paint:{}};
  const state=createRenderPreferences({device:'cpu',size:'960x720'});
  t.after(state.close);
  assert.equal(checkRenderPreset(preset).bitDepth,32);
  assert.equal(Object.hasOwn(preset,'device'),false);
  assert.deepEqual([deliveryEditorValues(state.read(a)).width,deliveryEditorValues(state.read(a)).device],[1920,'cpu']);
  const withoutCamera={...a,paint:{renderPreset:preset}};
  assert.equal(state.read(withoutCamera).framing,'saved');
  assert.equal(state.effective(withoutCamera).framing,'auto');
  assert.equal(state.effective(a).framing,'saved');
  state.set(a,updateDeliveryOptions(state.read(a),{width:2048,device:'gpu'}));
  assert.equal(deliveryEditorValues(state.read(a)).width,2048);
  state.setLocal({size:'960x720'});
  assert.equal(deliveryEditorValues(state.read(a)).device,'auto');
  state.setLocal({device:'gpu',size:'960x720'});
  assert.deepEqual([deliveryEditorValues(state.read(b)).width,deliveryEditorValues(state.read(b)).device],[960,'gpu']);
  const changed={...a,paint:{...a.paint,renderPreset:{...preset,width:2560}}};
  assert.equal(deliveryEditorValues(state.read(changed)).width,2560);
  assert.equal(deliveryEditorValues(state.read(a)).width,1920);
  state.set(a,updateDeliveryOptions(state.read(a),{width:2360}));
  state.reset(a);
  assert.equal(deliveryEditorValues(state.read(a)).width,1920);
  assert.deepEqual(resolvePaintRenderSettings(a.paint,{useProjectPreset:true,settings:{device:'cpu'}}),
    pathTraceOptions({...captureDeliverySettings(state.read(a),null,camera),device:'cpu'}));
  assert.throws(()=>resolvePaintRenderSettings(a.paint,{useProjectPreset:true,settings:{width:200}}),/本机渲染设备/);
  assert.throws(()=>checkRenderPreset({...preset,device:'gpu'}));
  assert.throws(()=>captureRenderPreset({framing:'viewport'}),/工程相机/);
});
test('old presets retain applicable settings and reopen with the native output contract',()=>{
  const local=updateDeliveryOptions({},{
    width:1536,height:768,samples:32,fileFormat:'OPEN_EXR',bitDepth:32,
    exrSpace:'lin_ap1_scene',pngSpace:'display-p3',device:'gpu'
  });
  const preset=JSON.parse(JSON.stringify(captureRenderPreset(local)));
  const obsolete={denoise:false,adaptive:true,noiseThreshold:.03,lightPaths:{},renderPasses:['normal','depth']};
  const legacy={...preset,...obsolete,version:1};
  assert.equal(preset.version,2);
  assert.deepEqual(checkRenderPreset(legacy),preset);
  assert.equal(legacy.renderPasses.length,2);
  assert.equal(preset.pngSpace,undefined);
  const restored=renderPresetPreferences(legacy,'cpu');
  const settings=resolvePaintRenderSettings({renderPreset:legacy},{useProjectPreset:true,settings:{device:'cpu'}});
  assert.deepEqual(settings,pathTraceOptions(captureDeliverySettings(restored)));
  assert.deepEqual([settings.width,settings.samples,settings.bitDepth,settings.exrSpace,settings.device],
    [1536,32,32,'lin_ap1_scene','cpu']);
  for(const key of Object.keys(obsolete))assert.equal(Object.hasOwn(settings,key),false);
  const png=updateDeliveryOptions(local,{fileFormat:'PNG'});
  assert.equal(captureDeliverySettings(png).pngSpace,'display-p3');
  assert.equal(captureDeliverySettings(png).bitDepth,undefined);
  assert.throws(()=>updateDeliveryOptions(png,{bitDepth:NaN}),/有效的渲染设置/);
  assert.throws(()=>checkRenderPreset({...preset,unknown:undefined}),/预设无效/);
});

test('camera changes invalidate a reviewed view while numerical jitter does not',()=>{
  const same=structuredClone(camera);same.eye[0]+=1e-8;
  assert.equal(sameDeliveryCamera(camera,same),true);
  same.eye[0]+=.1;assert.equal(sameDeliveryCamera(camera,same),false);
  assert.equal(sameDeliveryCamera(camera,{...camera,projection:'orthographic'}),false);
  assert.equal(sameDeliveryCamera(null,null),true);
});
test('bookmarks with the same pose respect independent pins, inherited fields and source optics',()=>{
  const base={id:'base',camera},pinned={id:'focus',camera,optics:renderOpticsDefaults};
  const clear={id:'source',camera,optics:'source'};
  const paint={renderCamera:camera,renderBookmarks:[base,pinned,clear]};
  assert.equal(activeRenderBookmark(paint),clear);
  assert.deepEqual(renderBookmarkCommands(pinned,paint),[{op:'renderOptics',optics:renderOpticsDefaults}]);
  paint.renderOptics=renderOpticsDefaults;
  assert.equal(activeRenderBookmark(paint),pinned);
  assert.deepEqual(renderBookmarkCommands(clear,paint),[{op:'renderOptics',optics:null}]);
  assert.deepEqual(renderBookmarkCommands(base,paint),[]);
  paint.renderOptics={...renderOpticsDefaults,fStop:16};
  assert.equal(activeRenderBookmark(paint),base);
  paint.renderBookmarks=[pinned,clear];
  assert.equal(activeRenderBookmark(paint),undefined);
});

test('camera bookmark edits preserve UTF-16 names, reject invalid replacements and clear the last bookmark',()=>{
  const add={op:'renderBookmark',action:'add',id:'side',patch:{name:'\ufeff  侧面🧵  ',camera,optics:'source'}};
  const entries=editRenderBookmarks(undefined,add);
  assert.equal(entries[0].name,'侧面🧵');
  assert.equal(entries[0].optics,'source');
  assert.throws(()=>editRenderBookmarks(entries,add),/书签编号无效/);
  assert.throws(()=>editRenderBookmarks(entries,{...add,action:'update',patch:{name:'一\n二'}}),/镜头名称/);
  assert.throws(()=>checkedRenderBookmarks(Array(renderBookmarkLimit+1).fill(entries[0])),/最多保存 24 个/);
  assert.equal(editRenderBookmarks(entries,{op:'renderBookmark',action:'remove',id:'side'}),undefined);
});

test('EXR primaries survive project presets and distinguish otherwise identical queued renders',()=>{
  const options=updateDeliveryOptions({},{fileFormat:'OPEN_EXR',bitDepth:32,exrSpace:'lin_ap1_scene'});
  const captured=captureRenderPreset(options);
  assert.deepEqual(checkRenderPreset(captured),captured);
  const rendered=resolvePaintRenderSettings({renderPreset:captured},{useProjectPreset:true});
  assert.equal(rendered.exrSpace,'lin_ap1_scene');
  const pending={type:'paint-render',status:'queued',revision:2,paintSettings:rendered};
  assert.equal(pendingRenderFor([pending],2,{...rendered,exrSpace:'lin_ap0_scene'}),undefined);
  assert.equal(pendingRenderFor([pending],2,rendered),pending);
  assert.equal(captureDeliverySettings(updateDeliveryOptions(options,{fileFormat:'PNG'}),null,null).exrSpace,undefined);
  assert.throws(()=>pathTraceOptions({fileFormat:'PNG',exrSpace:'lin_ap1_scene'}),/颜色空间/);
  assert.throws(()=>updateDeliveryOptions(options,{exrSpace:'unknown'}),/颜色空间/);
});

test('P3 PNG settings survive presets and distinguish queued renders from sRGB and linear EXR',()=>{
  const p3=updateDeliveryOptions({},{fileFormat:'PNG',pngSpace:'display-p3',bitDepth:8});
  const preset=captureRenderPreset(p3);
  const settings=captureDeliverySettings(renderPresetPreferences(preset),null);
  assert.equal(settings.pngSpace,'display-p3');
  assert.equal(pathTraceOptions(settings).pngSpace,'display-p3');
  const job={id:'p3',type:'paint-render',status:'queued',revision:5,paintSettings:settings};
  assert.equal(pendingRenderFor([job],5,settings),job);
  assert.equal(pendingRenderFor([job],5,{...settings,pngSpace:undefined}),undefined);
  assert.equal(captureDeliverySettings(updateDeliveryOptions(p3,{fileFormat:'OPEN_EXR'}),null).pngSpace,undefined);
  assert.throws(()=>pathTraceOptions({fileFormat:'OPEN_EXR',pngSpace:'display-p3'}),/PNG 输出颜色空间/);
});

test('16-bit PNG keeps its precision and target primaries across project preferences',async()=>{
  for(const pngSpace of ['display-p3','rec2020','adobe-rgb','prophoto-rgb','rec709','rec709-g24']){
    const options=updateDeliveryOptions({},{fileFormat:'PNG',bitDepth:16,pngSpace});
    const saved=captureRenderPreset(options);
    const render=pathTraceOptions(captureDeliverySettings(renderPresetPreferences(saved),null));
    assert.equal(render.bitDepth,16);assert.equal(render.pngSpace,pngSpace);
  }
});

test('render PNG preserves the browser scanlines byte for byte across flushes and embeds its output profile',async t=>{
  if(!existsSync(paintToolsPath()))return t.skip('请先构建 Rust 工作台工具');
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-render-png-测试-'));
  const width=257,height=97;
  try{
    const rowBytes=1+width*8,raw=Buffer.alloc(rowBytes*height);
    for(let row=0;row<height;row++)for(let i=1;i<rowBytes;i++)raw[row*rowBytes+i]=(i*17+row*47)&255;
    const compressed=deflateSync(raw,{level:0}),file=path.join(folder,'扫描线.zlib');
    assert.ok(compressed.length>2*65536);
    await writeFile(file,compressed);
    const bytes=await renderPngBytes(file,[width,height],16,'display-p3');
    assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    const chunks=new Map();
    for(let offset=8;offset<bytes.length;){
      const size=bytes.readUInt32BE(offset),kind=bytes.toString('ascii',offset+4,offset+8),end=offset+8+size;
      assert.equal(crc32(bytes.subarray(offset+4,end)),bytes.readUInt32BE(end));
      chunks.set(kind,bytes.subarray(offset+8,end));offset=end+4;
    }
    assert.deepEqual([...chunks.keys()],['IHDR','cHRM','cICP','iCCP','IDAT','IEND']);
    const header=chunks.get('IHDR'),profile=chunks.get('iCCP');
    assert.deepEqual([header.readUInt32BE(0),header.readUInt32BE(4),header[8],header[9]],[width,height,16,6]);
    assert.deepEqual([...chunks.get('cICP')],[12,13,0,1]);
    const start=profile.indexOf(0);
    assert.equal(profile.toString('ascii',0,start),'display-p3');
    assert.deepEqual(inflateSync(profile.subarray(start+2)),await readFile(new URL('../public/color-profiles/DisplayP3-v4.icc',import.meta.url)));
    assert.deepEqual(chunks.get('IDAT'),compressed);
    assert.deepEqual(inflateSync(chunks.get('IDAT')),raw);
    const output=path.join(folder,'出图.png'),options=[[width,height],16,'display-p3'];
    assert.equal(await writeRenderPng(file,output,...options),createHash('sha256').update(bytes).digest('hex'));
    await assert.rejects(()=>writeRenderPng(file,output,...options));
    assert.deepEqual(await readFile(output),bytes);
    const cancelled=path.join(folder,'已取消.png'),signal=AbortSignal.abort();
    await assert.rejects(()=>writeRenderPng(file,cancelled,...options,{signal}),{name:'AbortError'});
    assert.equal(existsSync(cancelled),false);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('packed map pages honour device limits and never overlap smaller neighbours',()=>{
  const limits={width:1920,height:1080,maxEdge:4096,maxLayers:5,maxTiles:64,pack:true,software:false,memoryMiB:24576};
  const sizes=[[4096,4096],[4096,3072],...[256,1024,32,1024,512,64,128,1024,1024,256,512,256].map(w=>[w,w])];
  const plan=planRenderTextures(sizes,limits);
  assert.deepEqual(plan.layers,sizes);
  assert.deepEqual(plan,planRenderTextures(sizes,limits));
  assert.ok(Math.max(...plan.offsets.map(v=>v[2]))<3);
  for(const [i,[x,y,page]] of plan.offsets.entries()){
    const [w,h]=sizes[i];
    assert.ok(x+w<=plan.atlas[0]&&y+h<=plan.atlas[1]);
    for(const [j,[x2,y2,page2]] of plan.offsets.slice(0,i).entries()){
      if(page===page2)assert.ok(x+w<=x2||y+h<=y2||x2+sizes[j][0]<=x||y2+sizes[j][1]<=y);
    }
  }
  assert.throws(()=>planRenderTextures(sizes,{...limits,maxLayers:1}),/纹理层数/);
  assert.throws(()=>planRenderTextures(sizes,{...limits,maxTiles:10}),/纹理层数/);
  const low=planRenderTextures(sizes,{...limits,software:true,memoryMiB:4096,width:1920,height:1440});
  assert.equal(low.reduced,true);
  assert.deepEqual(low.layers[4],[32,32]);
});

test('multilayer EXR survives preset and job capture, never merges with an ordinary pending job',()=>{
  const prefs=updateDeliveryOptions({fileFormat:'OPEN_EXR',bitDepth:32},{multilayer:true});
  const preset=checkRenderPreset(captureRenderPreset(prefs));
  assert.equal(preset.multilayer,true);
  const request=captureDeliverySettings(renderPresetPreferences(preset));
  const settings=pathTraceOptions(request);
  assert.equal(settings.multilayer,true);
  const job={type:'paint-render',revision:8,status:'running',paintSettings:settings};
  assert.equal(pendingRenderFor([job],8,settings),job);
  const {multilayer,...single}=settings;
  assert.equal(pendingRenderFor([job],8,single),undefined);
  assert.ok(!updateDeliveryOptions(prefs,{fileFormat:'PNG'}).multilayer);
  assert.throws(()=>pathTraceOptions({...request,fileFormat:'PNG',bitDepth:8}),/OpenEXR/);
});
