import {groupMaterialMaps,mappedLibraryMaterial,planMaterialMapSelection} from '../public/paint-library-maps.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {pythonExecutable} from './python-runtime.mjs';
import {defaultLibraryMaterial,defaultBrushGraph,compileLibraryMaterial,evaluateBrushGraph,validateLibraries,libraryOperation,libraryDependencies} from '../public/paint-library.mjs';
import {makeGraphNode,compileMaterialGraph} from '../public/material-graph.mjs';
import {connectMaterialPorts,duplicateMaterialNodes,pasteMaterialNodes,copyMaterialNodes} from '../public/material-graph-edit.mjs';

test('library material is independent from paint and accepts real PBR image graphs',()=>{
  const graph=defaultLibraryMaterial({color:'#2488bb',metallic:.7,roughness:.2});
  const plan=compileLibraryMaterial(graph,{});assert.deepEqual(plan.nodes.map(n=>n.type),['pbr','output']);
  graph.nodes.push(makeGraphNode(graph,'paint'));assert.throws(()=>compileLibraryMaterial(graph,{}),/涂装结果/);
});
test('brush scalar graph evaluates settings and rejects cycles, wrong sockets and out-of-range results',()=>{
  const graph=defaultBrushGraph();graph.nodes.push(makeGraphNode(graph,'value',0,0,'size'),makeGraphNode(graph,'math',0,0,'half'));
  graph.nodes.find(n=>n.id==='size').params.value=96;graph.nodes.find(n=>n.id==='half').params={operation:'multiply',a:1,b:.5};
  const connected=connectMaterialPorts(connectMaterialPorts(graph,{node:'size',port:'value'},{node:'half',port:'a'}),{node:'half',port:'value'},{node:'brush',port:'uvRadius'});
  assert.equal(evaluateBrushGraph(connected).uvRadius,48);assert.equal(evaluateBrushGraph(connected).pressure,true);
  const legacy=structuredClone(connected);
  for(const key of ['flow','spacing','smoothing','pressureSize'])delete legacy.nodes[0].params[key];
  assert.deepEqual(evaluateBrushGraph(legacy),evaluateBrushGraph(connected));
  const soft=defaultBrushGraph({pressureSize:true,smoothing:68,flow:.45,spacing:.25});
  assert.deepEqual(evaluateBrushGraph(soft),{...evaluateBrushGraph(defaultBrushGraph()),pressureSize:true,smoothing:68,flow:.45,spacing:.25});
  assert.throws(()=>compileMaterialGraph(connected));
  // Validate the computed radius after the graph halves the input.
  const scaled=structuredClone(connected),size=scaled.nodes.find(n=>n.id==='size');
  const radiusFrom=value=>{
    size.params.value=value;
    return evaluateBrushGraph(scaled).uvRadius;
  };
  assert.equal(radiusFrom(1),0.5);
  assert.equal(radiusFrom(900),450);
  assert.equal(radiusFrom(4096),2048);
  assert.throws(()=>radiusFrom(0.5),/范围/);
  assert.throws(()=>radiusFrom(4097),/范围/);
  assert.throws(()=>connectMaterialPorts(graph,{node:'brush',port:'brush'},{node:'half',port:'a'}));
  assert.throws(()=>connectMaterialPorts(connected,{node:'half',port:'value'},{node:'half',port:'b'}),/循环/);
  const duplicate=duplicateMaterialNodes(connected,['size','half'],{},()=>crypto.randomUUID());assert.equal(duplicate.graph.nodes.length,6);
  assert.throws(()=>pasteMaterialNodes(defaultLibraryMaterial(),copyMaterialNodes(graph,['brush'])));
});
test('resources validate missing graphs, protect referenced deletion and avoid inherited IDs',()=>{
  const paint={assets:{},layers:[]};validateLibraries(paint);
  libraryOperation(paint,{op:'library',library:'materials',id:'metal',action:'create',patch:{name:'Metal',graph:defaultLibraryMaterial()}});
  paint.layers.push({materialId:'metal'});assert.throws(()=>libraryOperation(paint,{op:'library',library:'materials',id:'metal',action:'remove'}),/引用/);
  paint.layers=[];libraryOperation(paint,{op:'library',library:'materials',id:'metal',action:'remove'});assert.equal(Object.keys(paint.materials).length,0);
  assert.throws(()=>libraryOperation(paint,{op:'library',library:'brushes',id:'constructor',action:'update',patch:{name:'x'}}));
  assert.throws(()=>libraryOperation(paint,{op:'library',library:'brushes',id:'bad',action:'create',patch:{name:'Invalid'}}));
  assert.throws(()=>validateLibraries({materials:[],assets:{}}));
});

test('library edits preserve UTF-16 names and leave the original entry on validation failure',()=>{
  const paint={assets:{},layers:[]};
  const graph=defaultLibraryMaterial(),name=' 边缘 '+String.fromCharCode(0xd83d);
  const command={library:'materials',id:'__proto__'};
  libraryOperation(paint,{...command,action:'create',patch:{name,graph}});
  assert.equal(Object.getPrototypeOf(paint.materials),Object.prototype);
  assert.deepEqual(paint.materials.__proto__,{name,graph});
  const before=structuredClone(paint);
  assert.throws(()=>libraryOperation(paint,{...command,action:'update',patch:{name:'\u3000\ufeff'}}),/名称无效/);
  assert.throws(()=>libraryOperation(paint,{...command,action:'update',patch:{name:'🛠'.repeat(51)}}),/名称无效/);
  assert.throws(()=>libraryOperation(paint,{...command,action:'update',patch:{name:[65]}}),/名称无效/);
  assert.deepEqual(paint,before);
  validateLibraries(paint);
  libraryOperation(paint,{...command,action:'remove'});
  assert.deepEqual(paint.materials,{});
});

test('personal graph dependencies keep disconnected assets and check brush image limits',()=>{
  const tip='a'.repeat(64),texture='b'.repeat(64);
  const assets={[tip]:{width:32,height:32},[texture]:{width:1024,height:64}};
  const material=defaultLibraryMaterial();
  for(const [id,asset] of [['draft',tip],['other',texture],['duplicate',tip]]){
    const node=makeGraphNode(material,'image',0,0,id);
    material.nodes.push({...node,params:{...node.params,asset}});
  }
  assert.deepEqual(libraryDependencies('materials',material,assets),[tip,texture]);
  assert.deepEqual(compileLibraryMaterial(material,assets),compileMaterialGraph(material,assets));

  const brush=defaultBrushGraph({tipAsset:tip});
  const spare=makeGraphNode(brush,'brush',0,0,'alternative');
  brush.nodes.push({...spare,params:{...spare.params,tipAsset:tip,textureAsset:texture}});
  const paint={assets,layers:[]};
  assert.deepEqual(libraryDependencies('brushes',brush,assets),[tip,texture]);
  libraryOperation(paint,{library:'brushes',id:'dry',action:'create',patch:{name:'Dry brush',graph:brush}});
  validateLibraries(paint);
  assets[texture].purpose='selection';
  assert.throws(()=>validateLibraries(paint),/笔刷图片缺失/);
  delete assets[texture].purpose;
  assets[texture].width=1025;
  assert.throws(()=>libraryDependencies('brushes',brush,assets),/大于 1024/);
  delete assets[texture];
  assert.throws(()=>validateLibraries(paint),/笔刷图片缺失/);
});

test('PBR map grouping keeps distinct names and asks for ambiguous channels',()=>{
  const assets={
    a:{name:'Panel_BaseColor.png'},b:{name:'Panel Roughness 4K.png'},c:{name:'Panel_NormalGL.png'},
    d:{name:'Panel_8K_Roughness.png'},e:{name:'Other_AO.png'},f:{name:'Panel_NormalDX.png'},
    g:{name:'Stone_1024_ORM.tga'},h:{name:'Stone_ORM_2K.tga'}
  };
  const panel=groupMaterialMaps(assets).find(group=>group.name==='Panel');
  assert.deepEqual(panel.maps,{color:'a',roughness:null,normal:null});
  assert.deepEqual(panel.candidates.roughness.map(item=>item.id).sort(),['b','d']);
  assert.deepEqual(Object.fromEntries(panel.candidates.normal.map(item=>[item.id,item.normalFormat])),
    {c:'opengl',f:'directx'});
  assert.deepEqual(groupMaterialMaps(assets).find(group=>group.name==='Other').maps,{ao:'e'});
  const packedOnly=groupMaterialMaps(assets).find(group=>group.name==='Stone');
  assert.equal(packedOnly.packed.unreal,null);
  assert.deepEqual(packedOnly.packedCandidates.unreal.map(item=>item.id).sort(),['g','h']);
  assert.equal(groupMaterialMaps(assets,[{id:'b',name:'Panel_Roughness.png'}]).find(item=>item.name==='Panel').candidates.roughness.length,2);
  const stored=Object.fromEntries(Object.entries(assets).map(([id,asset])=>[id.repeat(64),asset]));
  const graph=mappedLibraryMaterial({color:'a'.repeat(64),roughness:'b'.repeat(64),normal:'c'.repeat(64),alpha:'e'.repeat(64)},stored,{alphaOutput:'alpha'});
  assert.deepEqual(graph.nodes.filter(node=>node.type==='image').map(({id,params})=>[id,params.colorSpace]),[
    ['map-color','auto'],['map-roughness','linear'],['map-normal','linear'],['map-alpha','linear']
  ]);
  assert.equal(graph.links.find(link=>link.to.port==='alpha').from.port,'alpha');
  assert.equal(graph.links.find(link=>link.to.port==='roughness').from.port,'value');
  assert.throws(()=>mappedLibraryMaterial({},assets),/至少选择/);
  assert.throws(()=>mappedLibraryMaterial({color:'missing'},assets),/不存在/);
});

test('map aliases preserve candidate dimensions and normal hints after Unicode filename normalization',()=>{
  const assets={
    a:{name:'Ｐａｎｅｌ　２－１６bit＿４Ｋ＿ＮｏｒｍａｌＤＸ．png',width:4096,height:4096},
    b:{name:'Panel_2_normal_GL_2024x1536_8bit.png',width:2024,height:1536},
    c:{name:'Panel_10_环境遮蔽.png',width:2048,height:1024}
  };
  const groups=groupMaterialMaps(assets,[{id:'a',name:'Panel_2_Normal.PNG'}]);
  assert.deepEqual(groups.map(group=>group.name),['Panel 2','Panel 10']);
  const normal=groups[0].candidates.normal;
  assert.equal(groups[0].maps.normal,null);
  assert.deepEqual(normal.find(candidate=>candidate.id==='a'),
    {id:'a',name:'Panel_2_Normal.PNG',width:4096,height:4096,normalFormat:'directx'});
  assert.equal(normal.find(candidate=>candidate.id==='b').normalFormat,'opengl');
  assert.deepEqual(groups[1].maps,{ao:'c'});
});

test('material map selection keeps ambiguity until the user chooses or skips a channel',()=>{
  const assets=['color-a','color-b','normal','orm','hdrp'];
  const candidates={color:[{id:'color-a'},{id:'color-b'}],normal:[{id:'normal'}]};
  const packedCandidates={unreal:[{id:'orm'}],unity:[{id:'hdrp'}]};
  const defaults={phase:'defaults',assets,candidates,packedCandidates,manualMaps:{},manualPacks:{}};
  const initial=planMaterialMapSelection(defaults);
  assert.equal(initial.format,'@layout');
  assert.equal(initial.maps.normal,'normal');
  assert.equal(initial.maps.color,'');
  const status=(choice)=>planMaterialMapSelection({phase:'status',assets,candidates,values:choice.maps,
    packedFormat:choice.format,packedAsset:choice.packedAsset});
  assert.equal(status(initial).unresolved,2);
  const chosen=planMaterialMapSelection({...defaults,packedOverride:'unreal',manualMaps:{color:'@skip'}});
  assert.equal(chosen.packedAsset,'orm');
  const resolved=status(chosen);
  assert.equal(resolved.unresolved,0);
  assert.equal(resolved.assigned,2);
  assert.equal(resolved.maps.color,null);
  assert.deepEqual(resolved.packed,{format:'unreal',asset:'orm'});
  assert.deepEqual(resolved.rows.roughness,{hidden:true,waiting:false});
});

test('packed maps preserve a single linear texture, support 4K color and normals, and keep separate projects editable',()=>{
  const [packed,color,normal]=['a','b','c'].map(char=>char.repeat(64));
  const assets={
    [packed]:{name:'Panel_ORM.png',width:4096,height:4096},
    [color]:{name:'Panel_BaseColor.png',width:4096,height:4096},
    [normal]:{name:'Panel_Normal.png',width:4096,height:4096}
  };
  const group=groupMaterialMaps(assets)[0];
  assert.equal(group.packed.unreal,packed);
  const graph=mappedLibraryMaterial(group.maps,assets,{packed:{format:'unreal',asset:packed},normalFormat:'directx'});
  const plan=compileLibraryMaterial(graph,assets);
  const pbr=plan.nodes.find(node=>node.type==='pbr');
  assert.deepEqual(pbr.inputs.roughness,{node:'packed-separate',port:'green'});
  assert.deepEqual(pbr.inputs.metallic,{node:'packed-separate',port:'blue'});
  assert.deepEqual(pbr.inputs.ao,{node:'packed-separate',port:'red'});
  assert.deepEqual(pbr.inputs.normal,{node:'normal-combine',port:'color'});
  assert.equal(plan.nodes.filter(node=>node.params.asset===packed).length,1);
  const hdrp=mappedLibraryMaterial({},assets,{packed:{format:'unity',asset:packed}});
  assert.equal(hdrp.links.find(link=>link.to.node==='packed-smoothness-invert').from.port,'alpha');
  const run=spawnSync(pythonExecutable(),['-c',`
import json, sys, tempfile
from pathlib import Path
import numpy as np
from PIL import Image
from tests.python_reference.material_graph import MaterialGraph, MaterialImages
from tests.python_reference.paint_channels import CHANNELS
config=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as directory:
    asset=Path(directory)/'mask.png'
    Image.new('RGBA',(2,2),(51,102,204,153)).save(asset)
    assets={config['asset']: asset}
    cache=MaterialImages(assets)
    image_node=next(n['id'] for n in config['plan']['nodes'] if n['type']=='image')
    a=MaterialGraph(config['plan'],assets,cache)
    b=MaterialGraph(config['plan'],assets,cache)
    assert cache.stats()==(16,1) and np.shares_memory(a.images[image_node],b.images[image_node])
    assert cache.load(config['asset'],'L').shape==(2,2) and cache.stats()==(20,2)
    result=a.evaluate(np.zeros((4,14)),np.arange(4),2,2)
    for name,expected in [('metallic',.2),('ao',.4),('roughness',.4)]:
        assert np.allclose(result[:,CHANNELS[name]],expected),result
    with MaterialImages(assets,memory_limit=1) as spill:
        graph=MaterialGraph(config['plan'],assets,spill)
        assert spill.stats()==(0,1) and np.shares_memory(graph.images[image_node],spill.load(config['asset']))
        assert np.array_equal(graph.evaluate(np.zeros((4,14)),np.arange(4),2,2),result)
        retained=graph.images[image_node][::-1,:,1:]
    assert spill.stats()==(0,0)
    assert np.array_equal(graph.evaluate(np.zeros((4,14)),np.arange(4),2,2),result)
    del graph
    assert tuple(retained[1,1])==(102,204,153)
    try:
        retained.setflags(write=True)
    except ValueError:
        pass
    else:
        raise AssertionError('read-only material mapping accepted writes')
`],{input:JSON.stringify({asset:packed,plan:compileLibraryMaterial(hdrp,assets)}),
    cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.throws(()=>mappedLibraryMaterial({},assets,{packed:{format:'unity',asset:'missing'}}),/打包贴图/);
});
