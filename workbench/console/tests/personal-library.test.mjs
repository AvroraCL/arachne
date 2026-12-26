import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createPersonalLibrary} from '../personal-library-store.mjs';
import {defaultLibraryMaterial,defaultBrushGraph,evaluateBrushGraph,validateLibraries} from '../public/paint-library.mjs';
import {makeGraphNode} from '../public/material-graph.mjs';
import {newMaskEffect} from '../public/paint-mask-effects.mjs';
import {validateProjectPaint} from '../paint.mjs';
import {applySmartMaterial,captureSmartMaterial} from '../smart-material.mjs';
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-personal-unit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const docs=new Map(['a','b'].map(id=>[id,{id,revision:0,workflowType:'pbr_paint',paint:{base:{color:'#888888',metallic:0,roughness:.5},layers:[],assets:{},materials:{},brushes:{}}}]));
  const args={root:path.join(root,'personal-library'),validatePaint:validateProjectPaint,readProject:id=>{if(!docs.has(id))throw Error('missing project');return structuredClone(docs.get(id));},projectFolder:id=>path.join(root,'projects',id),commitProject:(id,revision,fn)=>{const doc=docs.get(id);if(doc.revision!==revision)throw Error('stale');const next=fn(structuredClone(doc));validateLibraries(next.paint);next.revision++;docs.set(id,next);return structuredClone(next);}};
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ioAAAAASUVORK5CYII=','base64'),id=crypto.createHash('sha256').update(bytes).digest('hex'),asset={id,sha256:id,name:'蒙版.png',width:1,height:1,file:'paint-'+id+'.png'};
  docs.get('a').paint.assets[id]=asset;fs.mkdirSync(path.join(args.projectFolder('a'),'assets'),{recursive:true});fs.writeFileSync(path.join(args.projectFolder('a'),'assets',asset.file),bytes);
  const graph=defaultLibraryMaterial();const image=makeGraphNode(graph,'image',0,0,'image');image.params.asset=id;graph.nodes.push(image);graph.links.push({from:{node:'image',port:'color'},to:{node:'pbr',port:'color'}});docs.get('a').paint.materials.coat={name:'通用涂料',graph};docs.get('a').paint.brushes.round={name:'通用笔刷',graph:defaultBrushGraph()};
  return {root,args,docs,asset,bytes,library:createPersonalLibrary(args)};
}
test('personal material includes images, survives project deletion/restart, and imports an editable independent copy',t=>{
  const {args,docs,asset,bytes,library}=fixture(t),before=structuredClone(docs.get('a'));
  const saved=library.save({projectId:'a',projectRevision:0,revision:0,kind:'materials',resourceId:'coat'});assert.deepEqual(docs.get('a'),before);assert.equal(saved.state.revision,1);assert.equal(Object.keys(saved.item.assets).length,1);
  docs.delete('a');fs.rmSync(args.projectFolder('a'),{recursive:true});const reopened=createPersonalLibrary(args);assert.deepEqual(fs.readFileSync(reopened.assetFile(saved.item.id,asset.id)),bytes);
  const imported=reopened.importResource({projectId:'b',projectRevision:0,revision:1,id:saved.item.id});assert.equal(imported.document.revision,1);assert.notEqual(imported.resource.id,'coat');assert.deepEqual(imported.document.paint.materials[imported.resource.id].graph,saved.item.graph);assert.deepEqual(fs.readFileSync(path.join(args.projectFolder('b'),'assets',asset.file)),bytes);
  reopened.rename({revision:1,id:saved.item.id,name:'新版个人涂料'});assert.equal(docs.get('b').paint.materials[imported.resource.id].name,'通用涂料');reopened.remove({revision:2,id:saved.item.id});assert.equal(Object.keys(reopened.read().items).length,0);assert.ok(fs.existsSync(path.join(args.projectFolder('b'),'assets',asset.file)));
});
test('brushes and grayscale/transparent PNGs can be reused across projects without sharing graph objects',t=>{
  const {library,docs,asset}=fixture(t);let saved=library.save({projectId:'a',projectRevision:0,revision:0,kind:'brushes',resourceId:'round'});const brush=library.importResource({projectId:'b',projectRevision:0,revision:1,id:saved.item.id});docs.get('b').paint.brushes[brush.resource.id].graph.nodes[0].params.uvRadius=99;assert.notEqual(library.read().items[saved.item.id].graph.nodes[0].params.uvRadius,99);
  const originalName='旧名称\ud83d';
  docs.get('a').paint.assets[asset.id].name=originalName;
  saved=library.save({projectId:'a',projectRevision:0,revision:1,kind:'images',resourceId:asset.id});
  assert.equal(saved.item.name,originalName);
  assert.equal(saved.item.assets[asset.id].name,originalName);
  const renamed='新版蒙版\udc00.png';
  library.rename({revision:2,id:saved.item.id,name:renamed});
  const image=library.importResource({projectId:'b',projectRevision:1,revision:3,id:saved.item.id});
  assert.equal(image.resource.id,asset.id);
  assert.equal(image.document.paint.assets[asset.id].sha256,asset.sha256);
  assert.equal(image.document.paint.assets[asset.id].name,renamed);
});

test('a damaged image link cannot import a different PNG or commit an empty resource',t=>{
  const {library,args,docs,asset}=fixture(t);
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'images',resourceId:asset.id});
  const index=path.join(args.root,'index.json'),state=library.read();
  const before=structuredClone(docs.get('b')),other='b'.repeat(64);
  for(const fields of [{assets:{}},{image:other},{image:other,assets:{[other]:asset}}]){
    state.items[item.id]={...item,...fields};
    fs.writeFileSync(index,JSON.stringify(state));
    assert.throws(()=>library.importResource({projectId:'b',projectRevision:0,revision:1,id:item.id}),/图片素材记录无效/);
    if(fields.assets?.[other])assert.throws(()=>library.assetFile(item.id,other),/图片素材记录无效/);
    assert.deepEqual(docs.get('b'),before);
    assert.equal(fs.existsSync(args.projectFolder('b')),false);
  }
});

test('a custom brush copies tip and texture bytes out of the source project',t=>{
  const {library,args,docs,asset,bytes}=fixture(t);
  const graph=defaultBrushGraph({tipAsset:asset.id,textureAsset:asset.id,grain:35});
  docs.get('a').paint.brushes.round.graph=graph;
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'brushes',resourceId:'round'});
  assert.deepEqual(Object.keys(item.assets),[asset.id]);
  docs.delete('a');
  fs.rmSync(args.projectFolder('a'),{recursive:true});
  const reopened=createPersonalLibrary(args);
  const {document,resource}=reopened.importResource({projectId:'b',projectRevision:0,revision:1,id:item.id});
  assert.deepEqual(document.paint.brushes[resource.id].graph,graph);
  assert.deepEqual(document.paint.assets[asset.id],asset);
  assert.deepEqual(fs.readFileSync(path.join(args.projectFolder('b'),'assets',asset.file)),bytes);
});
test('stale clients, broken dependencies, corruption and unsafe paths never change either index or project revision',t=>{
  const {library,docs,args,asset}=fixture(t);const before=structuredClone(docs.get('b'));
  assert.throws(()=>library.save({projectId:'a',projectRevision:3,revision:0,kind:'materials',resourceId:'coat'}),e=>e.status===409);assert.equal(library.read().revision,0);
  const saved=library.save({projectId:'a',projectRevision:0,revision:0,kind:'materials',resourceId:'coat'});
  assert.throws(()=>library.remove({revision:0,id:saved.item.id}),e=>e.status===409);assert.throws(()=>library.importResource({projectId:'b',projectRevision:9,revision:1,id:saved.item.id}),e=>e.status===409);assert.throws(()=>library.assetFile('../bad',asset.id));assert.throws(()=>library.rename({revision:1,id:saved.item.id,name:''}));
  fs.writeFileSync(library.assetFile(saved.item.id,asset.id),'corrupt');assert.throws(()=>library.importResource({projectId:'b',projectRevision:0,revision:1,id:saved.item.id}),/指纹/);assert.deepEqual(docs.get('b'),before);assert.equal(library.read().revision,1);
  docs.get('a').paint.materials.coat.graph.nodes.find(n=>n.type==='image').params.asset='missing';assert.throws(()=>library.save({projectId:'a',projectRevision:0,revision:1,kind:'materials',resourceId:'coat'}));assert.equal(library.read().revision,1);assert.equal(fs.existsSync(args.projectFolder('b')),false);
});

test('personal library validates every streamed asset before publishing a batch',t=>{
  const {library,docs,args,asset,bytes}=fixture(t);
  const otherBytes=Buffer.concat([bytes,Buffer.from('second PNG')]);
  const otherId=crypto.createHash('sha256').update(otherBytes).digest('hex');
  const other={...asset,id:otherId,sha256:otherId,file:'paint-'+otherId+'.png',name:'另一张.png'};
  const source=docs.get('a').paint;
  source.assets[otherId]=other;
  const graph=source.materials.coat.graph,alternate=makeGraphNode(graph,'image',40,80,'alternate');
  alternate.params.asset=otherId;graph.nodes.push(alternate);
  const bad=path.join(args.projectFolder('a'),'assets',other.file);
  fs.writeFileSync(bad,'truncated');
  const save=()=>library.save({projectId:'a',projectRevision:0,revision:0,kind:'materials',resourceId:'coat'});
  assert.throws(save,/图片素材指纹或尺寸已改变/);
  assert.equal(library.read().revision,0);
  assert.equal(fs.existsSync(args.root),false);

  fs.writeFileSync(bad,otherBytes);
  const {item}=save();
  const destination=path.join(args.projectFolder('b'),'assets');
  fs.mkdirSync(destination,{recursive:true});
  fs.writeFileSync(path.join(destination,other.file),'wrong bytes');
  const before=structuredClone(docs.get('b'));
  const insert=()=>library.importResource({projectId:'b',projectRevision:0,revision:1,id:item.id});
  assert.throws(insert,/资源文件指纹变化/);
  assert.deepEqual(docs.get('b'),before);
  assert.deepEqual(fs.readdirSync(destination),[other.file]);
  assert.equal(fs.readFileSync(path.join(destination,other.file),'utf8'),'wrong bytes');

  fs.writeFileSync(path.join(destination,other.file),otherBytes);
  const imported=insert();
  assert.equal(imported.document.revision,1);
  assert.deepEqual(fs.readFileSync(path.join(destination,asset.file)),bytes);
  assert.deepEqual(fs.readFileSync(path.join(destination,other.file)),otherBytes);
});

test('personal resource metadata is versioned, normalized and separate from the saved graph',t=>{
  const {library,args}=fixture(t);
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'materials',resourceId:'coat'});
  const updated=library.update({revision:1,id:item.id,patch:{favorite:true,tags:[' Metal ','ＭＥＴＡＬ','涂层']}});
  assert.deepEqual(updated.items[item.id].tags,['Metal','涂层']);
  assert.equal(updated.items[item.id].favorite,true);
  assert.deepEqual(updated.items[item.id].graph,item.graph);
  assert.deepEqual(updated.items[item.id].assets,item.assets);
  assert.deepEqual(createPersonalLibrary(args).read(),updated);
  assert.throws(()=>library.update({revision:1,id:item.id,patch:{favorite:false}}),failure=>failure.status===409);
  assert.throws(()=>library.update({revision:2,id:item.id,patch:{graph:{}}}),/属性无效/);
  assert.throws(()=>library.update({revision:2,id:item.id,patch:{tags:['无效,标签']}}),/标签须/);
  assert.equal(library.update({revision:2,id:item.id,patch:{favorite:true}}).revision,2);
  const cleared=library.update({revision:2,id:item.id,patch:{favorite:false,tags:[]}});
  assert.equal(cleared.items[item.id].favorite,undefined);
  assert.equal(cleared.items[item.id].tags,undefined);
});

test('legacy index fields and UTF-16 labels survive metadata edits and no-op updates',t=>{
  const {library,args}=fixture(t);
  const index=path.join(args.root,'index.json');
  fs.mkdirSync(args.root,{recursive:true});
  const item={id:'legacy',kind:'images',name:'旧名称\ud83d',assets:{},extra:'旧扩展\udc00'};
  const original={schemaVersion:1,revision:7,items:{legacy:item},oldOption:'保留'};
  fs.writeFileSync(index,JSON.stringify(original));
  assert.deepEqual(library.read(),original);
  const updated=library.update({revision:7,id:'legacy',patch:{favorite:true,tags:[
    '  Ｍｅｔａｌ\ufeff','metal','金属','　金属　','a\ud800','a\ufffd'
  ]}});
  assert.equal(updated.revision,8);
  assert.equal(updated.oldOption,'保留');
  assert.equal(updated.items.legacy.name,item.name);
  assert.equal(updated.items.legacy.extra,item.extra);
  assert.deepEqual(updated.items.legacy.tags,['Ｍｅｔａｌ','金属','a\ud800','a\ufffd']);
  assert.throws(()=>library.rename({revision:7,id:'legacy',name:'被拒绝'}),{status:409,currentRevision:8});
  const content=fs.readFileSync(index);
  assert.match(content.toString('utf8'),/"revision": 8,/);
  assert.deepEqual(library.rename({revision:8,id:'legacy',name:' '+item.name+' '}),updated);
  assert.deepEqual(fs.readFileSync(index),content);
  assert.throws(()=>library.rename({revision:8,id:'legacy',name:'😃'.repeat(51)}),/100 个字符/);
});

test('truncated or structurally damaged personal library indexes are preserved and reported',t=>{
  const {library,args}=fixture(t);
  const index=path.join(args.root,'index.json');
  fs.mkdirSync(args.root,{recursive:true});
  for(const text of ['{"schemaVersion":1,', '{"schemaVersion":1,"revision":5,"items":[]}',
    '{"schemaVersion":1,"revision":5.1,"items":{}}']){
    fs.writeFileSync(index,text);
    assert.throws(()=>library.read(),{status:500,message:'个人库索引损坏'});
    assert.throws(()=>library.remove({revision:5,id:'anything'}),{status:500,message:'个人库索引损坏'});
    assert.equal(fs.readFileSync(index,'utf8'),text);
  }
});

test('smart material restores nested layers, maps and editable resources independently of the source project',t=>{
  const {args,docs,asset,bytes,library}=fixture(t);
  const paint=docs.get('a').paint;
  const layer={kind:'fill',visible:true,opacity:1,x:.5,y:.5,scale:1,rotation:0,
    channels:{color:true,metallic:true,roughness:true},values:{color:'#697080',metallic:.5,roughness:.3},mask:null};
  paint.layers.push(
    {id:'root',kind:'group',name:'磨损钢',visible:true},
    {...layer,id:'coat',parentId:'root',name:'钢底',materialId:'coat',documentMaps:{color:'drawing'}},
    {id:'details',kind:'group',parentId:'root',name:'表面细节',visible:true},
    {...layer,id:'wear',parentId:'details',name:'磨边',mask:asset.id,maskEffects:[newMaskEffect('edgeWear')]}
  );
  paint.imageDocuments={drawing:{name:'图案',width:4096,height:4096,colorSpace:'srgb',layers:[]}};
  const before=structuredClone(paint);
  const saved=library.save({projectId:'a',projectRevision:0,revision:0,kind:'smartMaterials',resourceId:'root'});
  assert.equal(saved.item.layerCount,3);
  assert.deepEqual(paint,before);
  assert.deepEqual(Object.keys(saved.item.assets),[asset.id]);
  assert.equal(saved.item.graph,undefined);
  assert.match(saved.item.presetSha256,/^[a-f0-9]{64}$/);
  const presetFile=path.join(args.root,'presets',saved.item.id+'.json');
  const originalPreset=fs.readFileSync(presetFile);
  assert.equal(crypto.createHash('sha256').update(originalPreset).digest('hex'),saved.item.presetSha256);
  fs.appendFileSync(presetFile,' ');
  assert.throws(()=>library.importResource({projectId:'b',projectRevision:0,revision:1,id:saved.item.id}),/图层数据指纹变化/);
  assert.equal(docs.get('b').revision,0);
  fs.writeFileSync(presetFile,originalPreset);
  paint.layers[3].maskStrokes=[{uv:false}];
  assert.throws(()=>library.save({projectId:'a',projectRevision:0,revision:1,kind:'smartMaterials',resourceId:'root'}),/磨边.*绑定原模型/);
  docs.delete('a');fs.rmSync(args.projectFolder('a'),{recursive:true});
  const reopened=createPersonalLibrary(args);
  const imported=reopened.importResource({projectId:'b',projectRevision:0,revision:1,id:saved.item.id});
  const [group,coat,details,wear]=imported.document.paint.layers;
  assert.equal(imported.resource.id,group.id);
  assert.notEqual(group.id,'root');
  assert.equal(coat.parentId,group.id);
  assert.equal(details.parentId,group.id);
  assert.equal(wear.parentId,details.id);
  assert.equal(wear.mask,asset.id);
  assert.equal(wear.maskEffects[0].kind,'edgeWear');
  assert.notEqual(coat.materialId,'coat');
  assert.notEqual(coat.documentMaps.color,'drawing');
  assert.deepEqual(imported.document.paint.imageDocuments[coat.documentMaps.color],before.imageDocuments.drawing);
  assert.deepEqual(fs.readFileSync(path.join(args.projectFolder('b'),'assets',asset.file)),bytes);
  const target=docs.get('b');
  target.paint.layers[3].maskEffects[0].width=7;
  const again=reopened.importResource({projectId:'b',projectRevision:1,revision:1,id:saved.item.id});
  assert.equal(again.document.paint.layers[3].maskEffects[0].width,7);
  assert.equal(again.document.paint.layers[7].maskEffects[0].width,newMaskEffect('edgeWear').width);
  assert.equal(new Set(Object.values(again.document.paint.imageDocuments).map(doc=>doc.name)).size,2);
});

test('smart material object filters stay with the source project while reusable masks travel',t=>{
  const {docs,library,args}=fixture(t);
  const geometryMask={objects:[1],exclude:false,enabled:true};
  docs.get('a').paint.layers=[
    {id:'folder',kind:'group',name:'覆漆',visible:true,geometryMask},
    {id:'coat',kind:'fill',name:'面漆',parentId:'folder',visible:true,opacity:1,
      geometryMask,maskBase:.7,channels:{color:true,metallic:false,roughness:false},
      values:{color:'#ffffff',metallic:0,roughness:.5}}
  ];
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'smartMaterials',resourceId:'folder'});
  const file=path.join(args.root,'presets',item.id+'.json'),original=fs.readFileSync(file);
  const copy=library.importResource({projectId:'b',projectRevision:0,revision:1,id:item.id});
  assert.match(copy.notice,/几何蒙版.*重新选择零件/);
  assert.equal(copy.document.paint.layers.some(layer=>layer.geometryMask),false);
  assert.equal(copy.document.paint.layers.at(-1).maskBase,.7);
  const local=library.importResource({projectId:'a',projectRevision:0,revision:1,id:item.id});
  assert.equal(local.notice,undefined);
  for(const layer of local.document.paint.layers)assert.deepEqual(layer.geometryMask,geometryMask);
  assert.deepEqual(fs.readFileSync(file),original);
});

test('each smart material instance resolves mask anchors to its own paint layer',t=>{
  const {docs,library}=fixture(t);
  const properties={visible:true,opacity:1,channels:{color:true,metallic:false,roughness:false},
    values:{color:'#ffffff',metallic:0,roughness:.5}};
  docs.get('a').paint.layers=[
    {id:'folder',kind:'group',name:'覆漆',visible:true},
    {...properties,id:'marks',kind:'paint',name:'笔迹',parentId:'folder',anchorPoint:true,strokes:[]},
    {...properties,id:'coat',kind:'fill',name:'面漆',parentId:'folder',maskEffects:[
      {kind:'anchor',source:'marks',channel:'coverage',opacity:1,enabled:true,blend:'replace'}]}
  ];
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'smartMaterials',resourceId:'folder'});
  for(const projectRevision of [0,1]){
    const imported=library.importResource({projectId:'b',projectRevision,revision:1,id:item.id});
    const [,marks,coat]=imported.document.paint.layers.slice(-3);
    assert.equal(coat.maskEffects[0].source,marks.id);
    assert.notEqual(marks.id,'marks');
  }
  const layers=docs.get('b').paint.layers;
  assert.notEqual(layers[2].maskEffects[0].source,layers[5].maskEffects[0].source);
});

test('smart material reserves document names by UTF-16 length and resolves imported collisions together',()=>{
  const name='x'.repeat(95)+'🙂abc';
  assert.equal(name.length,100);
  const drawing={name,width:512,height:128,colorSpace:'srgb',layers:[]};
  const paint={assets:{},layers:[],imageDocuments:{existing:drawing}};
  const preset={version:1,layers:[
    {id:'group',kind:'group',name:'组'},
    {id:'coat',kind:'fill',parentId:'group',documentMaps:{color:'one',roughness:'two'}}
  ],materials:{},documents:{one:drawing,two:drawing}};
  let counter=0;
  applySmartMaterial(paint,preset,'副本',undefined,()=>`copy-${++counter}`);
  const maps=paint.layers[1].documentMaps;
  assert.equal(paint.imageDocuments[maps.color].name,name.slice(0,96)+' · 2');
  assert.equal(paint.imageDocuments[maps.roughness].name,name.slice(0,96)+' · 3');
  assert.equal(preset.documents.one.name,name);
});


test('smart material preserves nested drawings, stroke payloads and assets through capture and placement',()=>{
  const paint={
    layers:[
      {id:'outside',kind:'group',name:'外部'},
      {id:'group',kind:'group',parentId:'outside',name:'材质'},
      {id:'paint',kind:'paint',parentId:'group',name:'笔迹',mask:'shared',
        strokes:[{strokeBlock:'saved payload',count:2}],documentMaps:{color:'outer'}}
    ],
    textFonts:{referenced:{family:'Used'},unused:{family:'Unused'}},
    imageDocuments:{
      outer:{name:'文档\uD83D',layers:[{embedded:{documentId:'inner'}}],selections:[{coverage:'selection'}]},
      inner:{name:'源稿',layers:[{asset:'shared',text:{font:'referenced'}},{raster:'raster',cloneSources:['clone'],
        selectionSources:['selection'],brushSources:['brush']}]}
    }
  };
  const {preset,dependencies}=captureSmartMaterial(paint,'group');
  assert.equal(preset.layers[0].parentId,null);
  assert.deepEqual(preset.layers[1],paint.layers[2]);
  assert.deepEqual(Object.keys(preset.documents),['outer','inner']);
  assert.deepEqual(preset.documents,paint.imageDocuments);
  assert.deepEqual(preset.textFonts,{referenced:paint.textFonts.referenced});
  assert.deepEqual(dependencies,['shared','selection','raster','clone','brush']);
  assert.equal(paint.layers[1].parentId,'outside');
  const target={assets:{},layers:[{id:'target',kind:'group',name:'目标',locked:true}],imageDocuments:{}};
  const placement={targetId:'target',zone:'inside'};
  let counter=0;
  const copyId=()=>`copy-${++counter}`;
  assert.throws(()=>applySmartMaterial(target,preset,'副本',placement,copyId),/放置位置.*锁定/);
  assert.equal(target.layers.length,1);
  assert.deepEqual(target.imageDocuments,{});
  target.layers[0].locked=false;
  const name='已放置\uD83D';
  const id=applySmartMaterial(target,preset,name,placement,copyId);
  const [,group,layer]=target.layers;
  assert.deepEqual([group.id,group.parentId,group.name,layer.parentId],[id,'target',name,id]);
  assert.deepEqual(layer.strokes,preset.layers[1].strokes);
  const document=target.imageDocuments[layer.documentMaps.color];
  assert.equal(document.name,preset.documents.outer.name);
  assert.deepEqual(document.selections,preset.documents.outer.selections);
  const nested=document.layers[0].embedded.documentId;
  assert.notEqual(nested,'inner');
  assert.deepEqual(target.imageDocuments[nested],preset.documents.inner);
  assert.equal(preset.documents.outer.layers[0].embedded.documentId,'inner');
  paint.layers[2].strokes[0].bindings=['original'];
  assert.throws(()=>captureSmartMaterial(paint,'group'),/笔迹.*绑定原模型/);
});

test('brush color and blending opt in independently and travel in the personal library',t=>{
  const {library,docs}=fixture(t);
  assert.equal(evaluateBrushGraph(defaultBrushGraph()).inkColor,undefined);
  const ink={inkColor:'#66aa22',brushBlend:'overlay',uvRadius:1024};
  docs.get('a').paint.brushes.round.graph=defaultBrushGraph(ink);
  const {item}=library.save({projectId:'a',projectRevision:0,revision:0,kind:'brushes',resourceId:'round'});
  const {resource,document}=library.importResource({projectId:'b',projectRevision:0,revision:1,id:item.id});
  const settings=evaluateBrushGraph(document.paint.brushes[resource.id].graph);
  for(const [key,value] of Object.entries(ink))assert.equal(settings[key],value);
  assert.throws(()=>evaluateBrushGraph(defaultBrushGraph({brushBlend:'passThrough'})));
});
