import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {arachneCliPath} from '../paint-tools.mjs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {unpack,writer} from '../mesh-glb.mjs';
await using tmp=await createTestRun('m01links-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel}=await import('../store.mjs');
const {importModelProject,updateProjectGlb}=await import('../model-registration.mjs');
const {restorePaint,savePaintCopy,runPaintCommands}=await import('../paint.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const d=read(id);
const {projectLinks}=await import('../project-links.mjs');
let target=await savePaintCopy(d,{revision:d.revision,name:'测试'});
const link=async request=>{
 const start=performance.now();
 const next=await projectLinks(target,{revision:target.revision,source:id,sourceRevision:read(id).revision,...request});
 console.log(request.action,request.kind,performance.now()-start,next.paint?.assetLinks?.length);
 target=read(next.id);
};
// A linked secondary stack must bring along new images and the font backing
// editable text. A rejected transfer must leave its target at the old revision.
{
 const {savePaintText,importPaintFont,paintFontFile}=await import('../paint.mjs');
 const {projectDir}=await import('../store.mjs');
 const origin=await savePaintCopy(d,{revision:d.revision,name:'带字体的源工程'});
 const copy=await savePaintCopy(d,{revision:d.revision,name:'引用字体与贴图'});
 const name='IBMPlexMono-Bold.ttf';
 const bytes=await fs.readFile(new URL('../public/fonts/ibm-plex-mono/'+name,import.meta.url));
 const font=await importPaintFont(origin,{revision:origin.revision,name,data:bytes.toString('base64')});
 const style={content:'M01071',font:font.id,fontSize:144,weight:700,align:'left',color:'#ffffff',tracking:8,leading:175};
 const {document,layerId}=await savePaintText(font.document,{textureSet:'Signal',revision:font.document.revision,
  text:style,placement:{x:.38,y:.32}});
 const request=()=>projectLinks(copy,{action:'link',kind:'material',key:'Signal',target:'Alloy',
  revision:copy.revision,source:origin.id,sourceRevision:document.revision});
 const fontPath=await paintFontFile(document,font.id);
 const {image}=document.paint.textureSets.Signal.layers.find(l=>l.id===layerId);
 const png=doc=>path.join(projectDir(doc.id),'assets',document.paint.assets[image].file);
 await fs.appendFile(fontPath,'bad');
 await assert.rejects(request(),/字体文件指纹/);
 assert.equal(read(copy.id).revision,copy.revision);
 await assert.rejects(fs.stat(png(copy)),{code:'ENOENT'});
 await fs.writeFile(fontPath,bytes);
 const linked=await request();
 assert.deepEqual(await fs.readFile(png(linked)),await fs.readFile(png(document)));
 const localFont=await paintFontFile(linked,font.id);
 assert.deepEqual(await fs.readFile(localFont),bytes);
 // An explicit refresh must repair damaged files even when the source revision
 // is unchanged. Verified files are reused and a repair is not an edit.
 const refresh=()=>projectLinks(linked,{action:'refresh',id:linked.paint.assetLinks[0].id,
  revision:linked.revision,sourceRevision:document.revision});
 const stamp=await fs.stat(png(linked));
 await fs.unlink(localFont);
 assert.equal((await refresh()).revision,linked.revision);
 assert.deepEqual(await fs.readFile(localFont),bytes);
 assert.equal((await fs.stat(png(linked))).ino,stamp.ino);
 await fs.appendFile(png(linked),'damaged');
 await fs.appendFile(fontPath,'missing at source');
 assert.equal((await refresh()).revision,linked.revision);
 assert.deepEqual(await fs.readFile(png(linked)),await fs.readFile(png(document)));
 assert.deepEqual(await fs.readFile(localFont),bytes);
 assert.equal(read(linked.id).revision,linked.revision);
 await fs.writeFile(fontPath,bytes);
 const changed=await savePaintText(linked,{textureSet:'Alloy',revision:linked.revision,layerId,
  text:{...style,content:'M01072'}});
 assert.equal(changed.document.paint.textureSets.Alloy.layers.find(l=>l.id===layerId).text.content,'M01072');
 assert.equal(read(origin.id).paint.textureSets.Signal.layers.find(l=>l.id===layerId).text.content,style.content);

 // Reopen a portable project containing font metadata but no font binaries.
 // Only an exact local file may be reacquired. A damaged copy must be ignored.
 const archive=path.join(tmp.path,'font.arcd');
 execFileSync(arachneCliPath(),['project','save','--project',origin.id,'--data-dir',tmp.path,'--json','--output',archive]);
 const reopen=async()=>restorePaint(archive,await fs.mkdtemp(path.join(tmp.path,'open-')));
 const linkedPath=await paintFontFile(linked,font.id);
 await fs.appendFile(fontPath,'changed');
 await fs.appendFile(linkedPath,'changed');
 const raster=await reopen();
 await assert.rejects(paintFontFile(raster,font.id),/缺少字体/);
 assert.deepEqual(await fs.readFile(png(raster)),await fs.readFile(png(document)));
 await fs.writeFile(linkedPath,bytes);
 const restored=await reopen();
 assert.deepEqual(await fs.readFile(await paintFontFile(restored,font.id)),bytes);
 const fork=await savePaintCopy(restored,{revision:restored.revision,name:'保留工程字体'});
 assert.deepEqual(await fs.readFile(await paintFontFile(fork,font.id)),bytes);
 assert.equal((await fs.stat(fontPath)).size,bytes.length+7);
}
// The same file-local index is a different part in the second registration.
{
 const base=await savePaintCopy(d,{revision:d.revision,name:'几何蒙版源'});
 const {doc:model,bin}=unpack(await fs.readFile(base.source.reviewSource));
 const node=model.nodes.findIndex(n=>n.name==='Dorsal'),layer=base.paint.layers[0];
 const geometryMask={enabled:true,exclude:false,objects:[node]};
 const origin=await runPaintCommands(base,{revision:base.revision,
  operations:[{op:'update',id:layer.id,patch:{geometryMask}}]});
 const key=base.source.material;
 const request={action:'link',kind:'material',key,source:origin.id,sourceRevision:origin.revision};
 await assert.rejects(projectLinks(target,{...request,revision:target.revision,target:'Signal'}),/几何蒙版/);
 assert.equal(read(target.id).revision,target.revision);
 model.nodes.unshift({name:'Unused'});
 for(const scene of model.scenes)scene.nodes=scene.nodes.map(i=>i+1);
 for(const n of model.nodes)if(n.children)n.children=n.children.map(i=>i+1);
 const dir=await fs.mkdtemp(path.join(tmp.path,'reindexed-')),file=path.join(dir,'target.glb');
 await fs.writeFile(file,writer(model,bin).finish());
 const fresh=await importModelProject(file,dir,'glb',{name:'部件顺序不同',workingColorSpace:origin.paint.workingColorSpace});
 const prepared=await runPaintCommands(fresh,{revision:fresh.revision,
  operations:[{op:'textureSet',name:key,edit:{op:'base',patch:{roughness:.52}}}]});
 const linked=await projectLinks(prepared,{...request,revision:prepared.revision,target:key});
 const maskOf=project=>project.paint.textureSets[key].layers.find(l=>l.id===layer.id).geometryMask;
 assert.deepEqual(maskOf(read(linked.id)),{...geometryMask,objects:[node+1]});
 assert.deepEqual(read(origin.id).paint.layers[0].geometryMask,geometryMask);
 const unchanged=await projectLinks(linked,{action:'refresh',id:linked.paint.assetLinks[0].id,
  revision:linked.revision,sourceRevision:origin.revision});
 assert.equal(unchanged.revision,linked.revision);
 travel(linked.id,linked.revision,'undo');
 assert.deepEqual(read(linked.id).paint.textureSets[key],prepared.paint.textureSets[key]);
}
await link({action:'link',kind:'collection',key:'head'});
const mesh=async()=>unpack(await fs.readFile(target.source.reviewSource)).doc;
assert.equal((await mesh()).nodes.length,92);
const length=(await fs.stat(target.source.reviewSource)).size;
const ref=target.paint.assetLinks[0];
for(let i=0;i<3;i++)await link({action:'refresh',id:ref.id});
assert.equal(length,(await fs.stat(target.source.reviewSource)).size);
await link({action:'link',kind:'material',key:'Signal',target:'Alloy'});
const mat=target.paint.assetLinks.at(-1);
const options=await projectLinks(target,{action:'options',id:ref.id,revision:target.revision});
const slot=options.materials[0].index;
const linkedName='L'+ref.id.slice(0,8)+'_Marker_R';
const clip={start:1,end:7,fps:10,bones:[{id:'head',name:'Head',object:linkedName,
  head:[0,0,0],tail:[0,1,0],weight:1}],tracks:[{kind:'bone',target:'head',keys:[1,7].map(frame=>({
    frame,values:[0,0,0,0,0,frame],interpolation:'linear'}))}]};
await runPaintCommands(target,{revision:target.revision,operations:[{op:'animation',clip}]});
target=read(target.id);
const animation=target.paint.animation;
await link({action:'override',id:ref.id,overrides:{[slot]:'Signal'}});
const firstMaterial=doc=>{
  const n=doc.nodes.find(n=>n.name==='L'+ref.id.slice(0,8)+'_'+ref.names.find(name=>
    doc.nodes.some(n=>n.name===name&&doc.meshes[n.mesh]?.primitives.some(p=>p.material===slot))));
  return doc.meshes[n.mesh].primitives.map(p=>doc.materials[p.material]?.name);
};
assert.ok(firstMaterial(await mesh()).includes('Signal'));
const src=unpack(await fs.readFile(d.source.reviewSource));
const last=src.doc.nodes.find(n=>n.name==='Marker_R');
last.translation[0]=.22;
// Other scenes may reuse mesh resources but are not part of the active model.
const unused=src.doc.nodes.push({name:'UnusedMesh',mesh:last.mesh})-1;
src.doc.scenes.unshift({nodes:[src.doc.nodes.push({children:[unused]})-1]});
src.doc.scene=(src.doc.scene??0)+1;
const dir=await fs.mkdtemp(path.join(tmp.path,'test-'));
const file=path.join(dir,'edit.glb');
await fs.writeFile(file,writer(src.doc,src.bin).finish());
await updateProjectGlb(read(id),d.revision,file,dir);
const {renderSceneObjects}=await import('../render-scene-objects.mjs');
const scene=await renderSceneObjects(read(id));
assert.ok(!scene.objectSlots.some(o=>o.name==='UnusedMesh'));
assert.ok(!Object.hasOwn(scene.visibility,'UnusedMesh'));
assert.ok(scene.objectSlots.some(o=>o.name==='Marker_R'));
await link({action:'refresh',id:ref.id});
const refreshed=await mesh();
assert.deepEqual(target.paint.animation,animation);
assert.ok(firstMaterial(refreshed).includes('Signal'));
await link({action:'override',id:ref.id,overrides:{}});
assert.ok(firstMaterial(await mesh()).includes('L'+ref.id.slice(0,8)+'_M'+slot));
assert.ok(Math.abs(refreshed.nodes.find(n=>n.name?.endsWith('_Marker_R')).matrix[12]-.22)<.0001);

// A source undo and redo must reuse the exact published vertex streams. Check
// bytes through the selected mesh, not only the buffer size or the source ID.
{
 const position=(doc,node)=>{
  const attr=doc.meshes[node.mesh].primitives[0].attributes.POSITION,accessor=doc.accessors[attr];
  const view=doc.bufferViews[accessor.bufferView];
  return (view.byteOffset??0)+(accessor.byteOffset??0);
 };
 const at=position(src.doc,last),original=src.bin.readFloatLE(at);
 const lengths=[];
 for(const change of [0,.0001,0,.0001]){
  if(lengths.length){
   src.bin.writeFloatLE(original+change,at);
   const scratch=await fs.mkdtemp(path.join(tmp.path,'move-'));
   const edit=path.join(scratch,'edit.glb'),current=read(id);
   await fs.writeFile(edit,writer(src.doc,src.bin).finish());
   await updateProjectGlb(current,current.revision,edit,scratch);
   await link({action:'refresh',id:ref.id});
  }
  const {doc,bin}=unpack(await fs.readFile(target.source.reviewSource));
  const linked=doc.nodes.find(n=>n.name===linkedName);
  assert.equal(bin.readFloatLE(position(doc,linked)),Math.fround(original+change));
  assert.equal(bin.readFloatLE(position(doc,doc.nodes.find(n=>n.name==='Marker_R'))),original);
  assert.deepEqual(target.paint.animation,animation);
  lengths.push([bin.length,doc.accessors.length,doc.bufferViews.length]);
 }
 assert.deepEqual(lengths[2],lengths[1]);
 assert.deepEqual(lengths[3],lengths[1]);
}

const update=async(doc,value)=>runPaintCommands(doc,{revision:doc.revision,operations:[{op:'textureSet',name:'Signal',edit:{op:'base',patch:{roughness:value}}}]});
for(let i=0;i<5;i++){
 await update(read(id),.23+i*.1);
 await link({action:'refresh',id:mat.id});
 assert.equal(target.paint.textureSets.Alloy.base.roughness,read(id).paint.textureSets.Signal.base.roughness);
}
await assert.rejects(projectLinks(target,{action:'refresh',id:mat.id,sourceRevision:0,revision:target.revision}),/修订/);
await link({action:'detach',id:mat.id});
travel(target.id,target.revision,'undo');
target=read(target.id);
assert.equal(target.paint.assetLinks.length,2);
await link({action:'link',kind:'model'});
const linkedModel=await mesh();
assert.ok(!linkedModel.nodes.some(n=>n.name?.endsWith('_UnusedMesh')));
assert.equal(linkedModel.nodes.length,172);
const local={revision:target.revision,operations:[{op:'textureSet',name:'Alloy',edit:{op:'base',patch:{roughness:.12}}}]};
target=await runPaintCommands(target,local);
await update(read(id),.83);
await assert.rejects(link({action:'refresh',id:mat.id}),/本地材质已修改/);
assert.equal(read(target.id).paint.textureSets.Alloy.base.roughness,.12);

await link({action:'override',id:mat.id,keep:['base']});
await update(read(id),.77);
await link({action:'refresh',id:mat.id});
assert.equal(target.paint.textureSets.Alloy.base.roughness,.12);
await link({action:'override',id:mat.id,keep:[]});
assert.equal(target.paint.textureSets.Alloy.base.roughness,.77);

// A linked group has one editable definition and one undo entry, including
// when the edit starts in a secondary texture set.
const {makeNode,defaultPaintStackGraph}=await import('../public/material-graph.mjs');
const {editAppearance}=await import('../public/shader-workflow.mjs');
const shader=(name,edit)=>({op:'textureSet',name,edit:{op:'shader',...edit}});
const graph=structuredClone(d.paint.materialGraph??defaultPaintStackGraph(d.paint));
graph.nodes.push(makeNode('checker',0,0,'pattern'),makeNode('mapRange',240,0,'map'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'map',port:'value'}});
const group=editAppearance(graph,new Set(['pattern','map']),'group','漆面');
const run=async(...operations)=>{
 const doc=read(id);
 return runPaintCommands(doc,{revision:doc.revision,operations});
};
const primary=d.source.material;
let saved=await run(shader(primary,{graph:group}));
for(const name of ['Signal','Alloy','Graphite']){
 const key=saved.paint.materialGraph.nodes.find(n=>n.id==='pattern').ui.group;
 saved=await run(shader(name,{linkFrom:primary,group:key}));
}
const edited=structuredClone(saved.paint.textureSets.Signal.materialGraph);
edited.nodes.find(n=>n.id==='pattern').params.scale=17;
const before=saved.paint.materialGraph;
saved=await run(shader('Signal',{graph:edited}));
for(const set of [saved.paint,...['Signal','Alloy','Graphite'].map(n=>saved.paint.textureSets[n])])
 assert.equal(set.materialGraph.nodes.find(n=>n.id==='pattern').params.scale,17);
travel(id,saved.revision,'undo');
assert.deepEqual(read(id).paint.materialGraph,before);

// Material overrides include the editable tile stack and keep local changes.
{
 const {commit}=await import('../store.mjs');
 const src=await savePaintCopy(read(id),{revision:read(id).revision,name:'瓦片来源'});
 const dst=await savePaintCopy(read(id),{revision:read(id).revision,name:'瓦片目标'});
 const layout=color=>({size:512,tiles:[{number:1012,color}]});
 const set=(doc,color)=>commit(doc.id,doc.revision,n=>{
   n.paint.textureLayout={Signal:layout(color)};return n;
 },'瓦片');
 const origin=set(src,'#123456');
 const copy=await projectLinks(dst,{revision:dst.revision,source:origin.id,sourceRevision:origin.revision,
   action:'link',kind:'material',key:'Signal',target:'Signal'});
 assert.deepEqual(copy.paint.textureLayout.Signal,layout('#123456'));
 const local=set(copy,'#654321'),updated=set(origin,'#112233');
 const request={revision:local.revision,id:copy.paint.assetLinks.at(-1).id,sourceRevision:updated.revision};
 await assert.rejects(projectLinks(local,{...request,action:'refresh'}),/本地瓦片/);
 const kept=await projectLinks(local,{...request,action:'override',keep:['textureLayout']});
 assert.deepEqual(kept.paint.textureLayout.Signal,layout('#654321'));
 const back=await projectLinks(kept,{...request,revision:kept.revision,action:'override',keep:[]});
 assert.deepEqual(back.paint.textureLayout.Signal,layout('#112233'));
 console.log('PASS M-01 linked UDIM refresh and override');
}
{
 const doc=read(id);
 const src=await savePaintCopy(doc,{revision:doc.revision,name:'附带骨骼动画'});
 const dst=await savePaintCopy(doc,{revision:doc.revision,name:'本地时间轴'});
 const update=async (v,weight)=>runPaintCommands(v,{revision:v.revision,operations:[{op:'animation',
   clip:{...clip,bones:[{...clip.bones[0],object:'Marker_R',weight}]}}]});
 const origin=await update(src,.5);
 const copy=await projectLinks(dst,{revision:dst.revision,source:origin.id,sourceRevision:origin.revision,
   action:'link',kind:'model'});
 const record=copy.paint.assetLinks.at(-1),name='L'+record.id.slice(0,8)+'_Marker_R';
 const bone=doc=>doc.paint.animation.bones.find(b=>b.object===name);
 assert.equal(bone(copy).weight,.5);
 assert.ok(copy.paint.animation.tracks.some(t=>t.target===bone(copy).id));
 const changed=await update(origin,.7);
 const synced=await projectLinks(copy,{revision:copy.revision,id:record.id,sourceRevision:changed.revision,action:'refresh'});
 assert.equal(bone(synced).weight,.7);
 const changedAgain=await update(changed,.6);
 const local=await projectLinks(synced,{revision:synced.revision,id:record.id,sourceRevision:changedAgain.revision,action:'override',overrides:{},keepMotion:true});
 assert.equal(bone(local).weight,.7);
 console.log('PASS M-01 project rig and keyed animation refresh, local override');
}
