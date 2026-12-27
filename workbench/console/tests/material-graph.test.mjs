import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {compileMaterialGraph,defaultMaterialGraph,defaultPaintStackGraph,importedMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {importedMaterialInputs,glassMaterial} from '../public/viewport-materials.mjs';
import {bindImportedGraph,compilePaintMaterials,glassSurfaces,compileLibraryMaterial,sourceNodeView,restoreSourceStack} from '../public/material-graph.mjs';
import {MeshStandardMaterial,Texture} from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {installGlassOptics} from '../public/path-trace-glass.mjs';
import {channelBlendChoices} from '../public/paint-channels.mjs';
import {textureColorSpaces} from '../public/image-color-spaces.mjs';
import {pythonExecutable} from './python-runtime.mjs';

test('path tracer keeps mapped optics isolated when material slots change',()=>{
  const shader=new PhysicalPathTracingMaterial();
  installGlassOptics(shader);
  const pbr=new MeshStandardMaterial(),map=new Texture();
  const glass=glassMaterial(pbr,{ior:1.45,anisotropy:-.5,anisotropyRotation:.125},undefined,map);
  const table=shader.materials,code=i=>table.image.data[i*47*4+47];
  table.updateFrom([pbr,glass],[map]);
  assert.equal(code(0),0);
  assert.equal(code(1),-(1+1536*2048+1024));
  glassMaterial(pbr,{ior:1.45},glass);
  table.updateFrom([glass,pbr],[]);
  assert.equal(code(0),1);
  assert.equal(code(1),0);
  shader.dispose();pbr.dispose();glass.dispose();map.dispose();
});

test('glass optics follow just the connected surface, including scalar math, reroutes and drafts',()=>{
  const graph=defaultMaterialGraph();
  const glass=makeNode('glass',0,0,'glass');
  const wire=(node,port,to,input)=>({from:{node,port},to:{node:to,port:input}});
  graph.nodes.push(glass);
  assert.equal(compileMaterialGraph(graph).glassIor,undefined);
  const doc={source:{material:'A'},paint:{materialGraph:graph,assets:{},textureSets:{B:{}}}};
  assert.equal(glassSurfaces(doc).size,0);
  const pbr=structuredClone(graph);
  graph.links.find(l=>l.to.node==='output').from.node='glass';
  assert.equal(compileMaterialGraph(graph).glassIor,1.5);
  const defaults={ior:1.5,iorMap:false,anisotropy:0,anisotropyRotation:0,filmThickness:0,filmIor:1.33};
  for(const key of ['anisotropy','anisotropyRotation','filmThickness','filmIor'])delete glass.params[key];
  assert.deepEqual([...glassSurfaces(doc)],[['A',defaults]]);
  glass.params.ior=.75;
  assert.equal(glassSurfaces(doc).get('A').ior,.75);
  for(const [key,value] of Object.entries({ior:-1,anisotropy:1.1,anisotropyRotation:-.1,filmThickness:100001,filmIor:.9})){
    glass.params[key]=value;
    assert.throws(()=>compileMaterialGraph(graph));
    glass.params[key]=defaults[key];
  }
  assert.equal(glassSurfaces(doc,{op:'shader',graph:pbr}).size,0);
  assert.deepEqual([...glassSurfaces(doc,{op:'textureSet',name:'B',edit:{op:'shader',graph}})],[['A',defaults],['B',defaults]]);
  const number=makeNode('value',0,0,'n'),math=makeNode('math',0,0,'m');
  number.params.value=3.4;
  graph.nodes.push(number,math,makeNode('reroute',0,0,'r'));
  graph.links.push(wire('n','value','m','a'),wire('m','value','r','input'),wire('r','output','glass','ior'));
  assert.equal(compileMaterialGraph(graph).glassIor,1.7);
  graph.links.at(-1).muted=true;
  assert.equal(compileMaterialGraph(graph).glassIor,1.5);
  delete graph.links.at(-1).muted;
  number.params.value=0;
  assert.equal(compileMaterialGraph(graph).glassIor,0);
  graph.links.find(l=>l.to.node==='m').from={node:'paint',port:'roughness'};
  assert.equal(glassSurfaces(doc).get('A').iorMap,true);
  assert.throws(()=>compileLibraryMaterial(pbr),/玻璃/);
});

test('surface mixes use each glass IOR and follow constant math through reroutes',()=>{
  const node=(type,id,patch={})=>{
    const n=makeNode(type,0,0,id);
    Object.assign(n.params,patch);
    return n;
  };
  const wire=(node,port,to,input)=>({from:{node,port},to:{node:to,port:input}});
  const graph={version:1,material:'f_16xl',nodes:[
    node('glass','a',{ior:1.1}),node('glass','b',{anisotropy:-.5,anisotropyRotation:.125,filmThickness:450,filmIor:1.45}),node('value','ior',{value:2.2}),
    node('math','sum',{operation:'add',a:.5,b:.5}),node('reroute','fan'),
    node('mixSurface','mix',{factor:.25}),node('output','out')
  ],links:[
    wire('a','surface','mix','first'),wire('b','surface','mix','second'),
    wire('ior','value','b','ior'),wire('mix','surface','out','surface'),
    wire('sum','value','fan','input'),wire('fan','output','mix','factor')
  ]};
  const doc={source:{material:'Main'},paint:{assets:{},textureSets:{Trim:{materialGraph:graph}}}};
  const optics=()=>glassSurfaces(doc).get('Trim');
  const original=structuredClone(graph);
  assert.deepEqual(optics(),{ior:2.2,iorMap:false,anisotropy:-.5,anisotropyRotation:.125,filmThickness:450,filmIor:1.45});
  assert.deepEqual(graph,original);
  graph.nodes.push(node('reroute','surfaceFan'));
  graph.links[3]=wire('mix','surface','surfaceFan','input');
  graph.links.unshift(wire('surfaceFan','output','out','surface'));
  assert.equal(optics().filmThickness,450);
  graph.nodes[0]=node('principled','a',{ior:1.2,coat:1});
  assert.equal(optics().coat??0,0);
  graph.links.at(-2).muted=true;
  assert.equal(optics().coat,1);
  assert.equal(optics().ior,1.2);
  graph.links.at(-1).muted=true;
  assert.equal(optics().coat,.75);
  assert.equal(optics().transmission,.25);
  graph.nodes.find(n=>n.id==='mix').params.factor=0;
  assert.equal(optics().ior,1.2);
});

test('uniform range, clamp and Fresnel factors use the same scalar operations as baking',()=>{
  const wire=(node,port,to,input)=>({from:{node,port},to:{node:to,port:input}});
  const [a,b,f,mix,out]=['principled','principled','mapRange','mixSurface','output'].map((t,i)=>makeNode(t,0,0,'n'+i));
  b.params.coat=1;
  const graph={version:1,material:'f_16xl',nodes:[a,b,f,mix,out],links:[
    wire(a.id,'surface',mix.id,'first'),wire(b.id,'surface',mix.id,'second'),
    wire(f.id,'value',mix.id,'factor'),wire(mix.id,'surface',out.id,'surface')
  ]};
  const doc={source:{material:'Main'},paint:{assets:{},materialGraph:graph}};
  const coat=()=>glassSurfaces(doc).get('Main').coat;
  Object.assign(f.params,{value:2,fromMax:4,toMax:.25});
  assert.equal(coat(),.125);
  graph.nodes[2]=makeNode('clamp',0,0,f.id);
  Object.assign(graph.nodes[2].params,{value:1,lower:.75,upper:.25});
  assert.equal(coat(),.75);
  graph.nodes[2]=makeNode('fresnel',0,0,f.id);
  assert.ok(Math.abs(coat()-.04)<1e-9);
  const paint=makeNode('paint',0,0,'p');
  graph.nodes.push(paint);
  graph.links.push(wire(paint.id,'roughness',f.id,'cosine'));
  assert.equal(coat(),mix.params.factor);
});

test('glass keeps tint, roughness and normal maps while leaving the imported material intact',()=>{
  const source=new MeshStandardMaterial({color:0xbbddff,opacity:.25,transparent:true,metalness:1,roughness:.23});
  source.map=new Texture();source.roughnessMap=new Texture();source.normalMap=new Texture();
  const glass=glassMaterial(source,{ior:1.63});
  assert.ok(glass.isMeshPhysicalMaterial&&glass.defines.PHYSICAL==='');
  assert.equal(glass.transmission,1);assert.equal(glass.ior,1.63);
  assert.equal(glass.opacity,1);assert.equal(glass.transparent,false);assert.equal(glass.metalness,0);
  for(const key of ['map','roughnessMap','normalMap','roughness'])assert.equal(glass[key],source[key]);
  assert.equal(glass.color.getHex(),source.color.getHex());
  const map=new Texture();
  assert.equal(glassMaterial(source,{ior:.7,anisotropy:-.5,anisotropyRotation:.25,filmThickness:420,filmIor:1.4},glass,map),glass);
  assert.equal(glass.ior,.7);assert.equal(glass.metalnessMap,map);
  assert.equal(glass.anisotropy,.5);assert.equal(glass.anisotropyRotation,Math.PI);
  assert.equal(glass.iridescenceIOR,1.4);assert.equal(glass.iridescence,1);
  assert.deepEqual(glass.iridescenceThicknessRange,[420,420]);
  glassMaterial(source,{ior:0},glass);
  assert.ok(glass.ior>0);assert.equal(glass.metalnessMap,null);
  assert.equal(glass.anisotropy,0);assert.equal(glass.iridescence,0);
  assert.equal(source.opacity,.25);assert.equal(source.metalness,1);
});

test('imported slots keep original factors and connect only maps extracted by the GLB seeder',()=>{
  const map={index:0},pbrMetallicRoughness={baseColorTexture:map,metallicRoughnessTexture:map};
  const materials=[{name:'No UV'},{name:'Glass'},{name:'Decal',pbrMetallicRoughness,alphaMode:'MASK',
    normalTexture:map,occlusionTexture:map,emissiveTexture:map},
    {name:'UV1',pbrMetallicRoughness:{baseColorTexture:{index:0,texCoord:1},
      metallicRoughnessTexture:{index:1,texCoord:1,extensions:{KHR_texture_transform:{texCoord:0}}}},
      alphaMode:'BLEND',occlusionTexture:{index:2,extensions:{KHR_texture_transform:{texCoord:1}}},normalTexture:map},
    {name:'HDR',pbrMetallicRoughness,emissiveTexture:map,emissiveFactor:[1,0,0],extensions:{KHR_materials_emissive_strength:{emissiveStrength:2}}}];
  const slots=importedMaterialInputs({materials,meshes:[{primitives:materials.map((_,material)=>({
    material,attributes:material?{TEXCOORD_0:0}:{}
  }))}]});
  assert.equal(slots.has('No UV'),false);
  assert.deepEqual(slots.get('Glass'),[]);
  assert.deepEqual(slots.get('UV1'),['metallic','roughness','normal']);
  assert.deepEqual(slots.get('HDR'),['color','metallic','roughness']);
  assert.deepEqual(slots.get('Decal'),['color','alpha','metallic','roughness','normal','ao','emission']);
  for(const [name,shaderInputs] of slots){
    const source={color:'#d3e7f9',metallic:.3,roughness:.15,shaderInputs};
    const graph=importedMaterialGraph(source,{metallic:0,transmission:.8});
    const surface=graph.nodes.find(n=>n.type==='principled');
    const {color,metallic,roughness}=surface.params;
    assert.deepEqual({color,metallic,roughness},{color:source.color,metallic:0,roughness:.15});
    assert.equal(graph.nodes.filter(n=>n.type==='image').length,shaderInputs.length);
    assert.deepEqual(graph.links.filter(l=>l.from.node==='paint').map(l=>l.to.port).sort(),[...shaderInputs].sort(),name);
    assert.ok(compileMaterialGraph(graph));
  }
});

test('a first shader edit preserves GLB base alpha and constant emission without a color texture',()=>{
  for(const shaderInputs of [[],['roughness','metallic']]){
    const source={color:'#868686',metallic:0,roughness:.65,alpha:.25,emission:'#bc5900',shaderInputs};
    const graph=importedMaterialGraph(source);
    const surface=graph.nodes.find(node=>node.type==='principled');
    assert.equal(surface.params.alpha,.25);
    assert.equal(surface.params.emission,'#bc5900');
    surface.params.coat=.3;
    assert.equal(compileMaterialGraph(graph).nodes.find(node=>node.type==='principled').params.alpha,.25);
  }
});

test('imported maps bind by slot, respect color space and shade before paint',()=>{
  const maps={color:'a'.repeat(64),roughness:'b'.repeat(64),normal:'c'.repeat(64)};
  const assets=Object.fromEntries(Object.values(maps).map(id=>[id,{width:16,height:16}]));
  const base={color:'#ffffff',metallic:0,roughness:1};
  const source={id:'slot',kind:'fill',name:'源材质贴图',opacity:1,blend:'normal',channels:{color:true,roughness:true,normal:true},maps,values:base};
  const paint={base,layers:[source,{kind:'paint',id:'strokes',channels:{color:true}}],assets};
  const lazy=importedMaterialGraph({...base,shaderInputs:Object.keys(maps)});
  const graph=bindImportedGraph(lazy,paint);
  assert.equal(lazy.nodes[0].params.asset,'');
  assert.deepEqual(graph.nodes,defaultPaintStackGraph(paint).nodes);
  const images=graph.nodes.filter(n=>n.type==='image');
  assert.deepEqual(images.map(n=>n.params.asset),Object.values(maps));
  assert.deepEqual(images.map(n=>n.params.colorSpace),['srgb','linear','linear']);
  assert.equal(graph.links.find(l=>l.to.node==='paint'&&l.to.port==='normal').from.node,'source-normal-map');
  const compile=()=>compilePaintMaterials({...paint,materialGraph:graph});
  const view=sourceNodeView(graph,paint);
  assert.equal(view.graph.nodes.some(n=>n.type==='sourceStack'),false);
  assert.equal(view.graph.links.filter(l=>l.from.node==='source-fan').length,3);
  assert.equal(view.graph.links.find(l=>l.to.node==='pbr'&&l.to.port==='normal').from.node,'source-normal-map');
  const restored=restoreSourceStack(view.graph,view);
  assert.deepEqual(compilePaintMaterials({...paint,materialGraph:restored}),compile());
  const noUv=structuredClone(view.graph);
  const incoming=noUv.links.find(link=>link.to.node==='source-fan');
  incoming.muted=true;
  for(const cut of [false,true]){
    if(cut)noUv.links=noUv.links.filter(link=>link!==incoming);
    const edited=compilePaintMaterials({...paint,materialGraph:restoreSourceStack(noUv,view)});
    const sourcePlan=edited.fillMaterialPlans['@source:slot'];
    assert.ok(sourcePlan,'an unconnected UV reroute supplies zero coordinates');
    assert.deepEqual(sourcePlan.nodes.find(node=>node.id==='source-fan').inputs,{});
  }
  assert.equal(sourceNodeView(graph,{...paint,layers:[source,{kind:'paint',strokes:[{}]}]}),null);
  view.graph.nodes.find(n=>n.type==='mapping').params.x=.25;
  const mapped=compilePaintMaterials({...paint,materialGraph:restoreSourceStack(view.graph,view)});
  assert.equal(mapped.fillMaterialPlans['@source:slot'].nodes.find(n=>n.type==='mapping').params.x,.25);
  assert.deepEqual(compile().activeChannels,compilePaintMaterials(paint).activeChannels);
  assert.deepEqual(compile().fillMaterialPlans,{});
  images[0].params.colorSpace='linear';
  const edited=compile();
  assert.deepEqual(edited.sourceLayer,{id:'slot',materialId:'@source:slot'});
  assert.deepEqual(edited.materialPlan.nodes.map(n=>n.type),['paint','principled','output']);
  const fill=edited.fillMaterialPlans['@source:slot'];
  assert.equal(fill.nodes.find(n=>n.id==='source-color').params.colorSpace,'linear');
  assert.equal(fill.nodes.at(-2).inputs.normal.node,'source-normal-map');
  graph.links=graph.links.filter(l=>l.from.node!=='source-color');
  assert.equal(compile().fillMaterialPlans['@source:slot'].nodes.at(-2).inputs.color,undefined);
  assert.equal(paint.layers[0].maps.color,'a'.repeat(64));
  assert.throws(()=>compileLibraryMaterial(graph,assets));
});

test('the automatic stack graph connects only channels from contributing layers',()=>{
  const paint={base:{color:'#2a4866',metallic:.18,roughness:.64},layers:[]};
  const empty=defaultPaintStackGraph(paint);
  assert.deepEqual(empty.nodes.map(node=>node.type),['pbr','output']);
  assert.equal(empty.nodes[0].params.color,'#2a4866');
  assert.equal(empty.nodes[0].params.roughness,.64);
  assert.equal(empty.links.length,1);
  assert.ok(compileMaterialGraph(empty));
  paint.layers=[
    {id:'folder',kind:'group',visible:true,opacity:0},
    {id:'nested',kind:'fill',visible:true,opacity:1,parentId:'folder',channels:{normal:true}},
    {id:'off',kind:'fill',visible:false,opacity:1,channels:{emission:true}},
    {id:'blank',kind:'paint',visible:true,opacity:1,channels:{color:true},strokes:[]},
    {id:'coating',kind:'fill',visible:true,opacity:1,channels:{roughness:true,metallic:true},channelOpacity:{metallic:0}}
  ];
  const layered=defaultPaintStackGraph(paint);
  assert.deepEqual(layered.links.filter(link=>link.from.node==='paint').map(link=>link.to.port),['roughness']);
  assert.ok(compileMaterialGraph(layered));
  paint.layers.at(-1).visible=false;
  assert.deepEqual(defaultPaintStackGraph(paint),empty);
});

test('Rust material bake writes packed channels and top-down UV diagnostics with verified hashes',()=>{
  const result=spawnSync(pythonExecutable(),['-B','-c',`
import hashlib,json,tempfile
from pathlib import Path
import numpy as np
from PIL import Image
from tests.python_reference.paint_channels import CHANNELS
from tests.python_reference.paint_kernel import material_bake_output_kernel

write=material_bake_output_kernel()
assert write is not None
with tempfile.TemporaryDirectory() as folder:
    root=Path(folder)
    pixels=(np.arange(3*5*14,dtype=np.uint8).reshape(3,5,14)*3).astype(np.uint8)
    graph=(255-pixels).reshape(15,14)
    masks=tuple(np.zeros(15,dtype=bool) for _ in range(4))
    protected,conflict,written,eligible=masks
    protected[[0,1,2]]=True
    conflict[[1,3,4]]=True
    written[[2,4,12]]=True
    eligible[[2,4,7,12]]=True
    base=list(range(51,65))
    for render in (False,True):
        target=root/('仅材质' if render else '浏览器贴图')
        config=dict(out=str(target),renderView=render,base=base,draft=not render,
            revision=17,bindingFingerprint='original-uv',materialFingerprint='material',
            bakeFingerprint='frozen-stack',modelFingerprint='model',
            activeChannels=['color','alpha'],assetFingerprints=['z','a'])
        write(pixels,graph,masks,config)
        report=json.loads((target/'report.json').read_text())
        assert report['uv_unchanged'] and report['draft'] is not render
        assert [report[k] for k in ('writtenTexels','eligibleTexels','protectedTexelsWritten','conflictTexelsWritten','conflictTexels')]==[3,4,1,1,3]
        assert report['assetFingerprints']==['z','a'] and report['activeChannels']==['color','alpha']
        assert report['bindingFingerprint']=='original-uv' and report['bakeFingerprint']=='frozen-stack'
        assert report['modelFingerprint']=='model' and report['materialFingerprint']=='material'
        for name,part in CHANNELS.items():
            baked='f_16xl_BaseColor.png' if name=='color' else f'f_16xl_{name}.png'
            source=f'node-paint-{name}.png'
            for f,texels,hashes in [(baked,pixels,report['files']),(source,graph.reshape(3,5,14),report['graphSourceFiles'])]:
                assert hashlib.sha256((target/f).read_bytes()).hexdigest()==hashes[f]
                with Image.open(target/f) as png:
                    # The archive packer takes PNG width, height, unlike NumPy's row-major shape.
                    assert tuple(report['resolution']) == png.size == (5, 3)
                    if name in ('color','emission'):
                        assert 'srgb' in png.info
                    else:
                        assert png.info.get('gamma') == 1
                    np.testing.assert_array_equal(np.asarray(png),texels[::-1,:,part])
            if not render:
                f='base.png' if name=='color' else f'base-{name}.png'
                with Image.open(target/f) as png:
                    np.testing.assert_array_equal(np.asarray(png),np.broadcast_to(np.array(base)[part],np.asarray(png).shape))
        if render:
            assert len(list(target.glob('*.png')))==16
        else:
            with Image.open(target/'coverage.png') as im:
                assert np.asarray(im)[::-1][0].tolist()==[[232,92,72],[235,169,60],[63,215,182],[235,169,60],[63,215,182]]
                assert im.getpixel((2,0))==(63,215,182)
        try: write(pixels,graph,masks,config)
        except ValueError: pass
        else: raise AssertionError('An existing bake result was replaced')
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

test('native PBR channel blending preserves material precision, weights and tangent normals',t=>{
  const choices=channel=>channelBlendChoices(channel).map(([mode])=>mode);
  const result=spawnSync(pythonExecutable(),['-B','-c',`
import json,sys
import numpy as np
from tests.python_reference.paint_kernel import material_layer_mix_kernel
sys.path.insert(0,'tests')
from material_kernel_reference import blend_channel

mix=material_layer_mix_kernel()
if mix is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(424)
target=rng.random((7800,14),dtype=np.float32)
target[:512,4]=np.linspace(0,1,512,dtype=np.float32)
target[3:12,5:8]=[[.5,.5,.5],[.5,.5,1],[128/255,128/255,1]]*3
ids=np.arange(3,7749,2,dtype=np.intp)
weights=rng.random(len(ids))
weights[::17]=0
weights[::11]=1
rgb_modes,normal_modes=json.load(sys.stdin)
for col,modes in [(4,rgb_modes),(0,rgb_modes),(5,normal_modes),(9,rgb_modes)]:
    component=col!=4
    part=slice(col,col+3) if component else col
    back=target[ids,part]
    alpha=weights[:,None] if component else weights
    inputs=[rng.random(back.shape,dtype=np.float32),rng.random(back.shape)]
    if component:
        inputs.extend([np.array([.51,.76,.9],dtype=dtype) for dtype in (np.float32,np.float64)])
        inputs.extend([np.array([128,128,255],dtype=np.float32)/255,
                       rng.random((len(ids)*2,3),dtype=np.float32)[::2]])
    else:
        inputs.extend([0,1,.4,.18,.8,.99999,np.float32(.4),np.float64(.4)])
    for mode in modes:
        for ink in inputs:
            actual,expected=target.copy(),target.copy()
            expected[ids,part]=back*(1-alpha)+blend_channel(back,ink,mode)*alpha
            written=np.zeros(len(actual),bool)
            assert mix(actual,written,ids,weights,1,None,False,
                       [(part,ink,mode,1,None,None,None,False,False)])=={}
            assert not written.any()
            np.testing.assert_array_equal(actual,expected,err_msg=(col,mode,type(ink),np.asarray(ink).dtype))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8',input:JSON.stringify([choices('color'),choices('normal')])});
  assert.equal(result.status,0,result.stderr);
  if(result.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for PBR blend parity checks');
  else assert.equal(result.stdout.trim(),'native');
});

test('batched material layers preserve decal coverage, document alpha and rotated normal overlays',t=>{
  const result=spawnSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import material_fill_uv_kernel,material_layer_mix_kernel
import sys
sys.path.insert(0,'tests')
from material_kernel_reference import rotated_normal

mix=material_layer_mix_kernel()
if mix is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(1021)
tile_size=11003
target=rng.random((tile_size,14),dtype=np.float32)
ids=np.arange(2,tile_size,2,dtype=np.intp)
count=len(ids)
coverage=rng.random(count*2,dtype=np.float32)[::2]
rgba=rng.random((count,4))
rgba[::31,3]=0
alpha=rgba[:,3]
rgba[:,:3]*=alpha[:,None]
color=np.divide(rgba[:,:3],alpha[:,None],out=np.zeros_like(rgba[:,:3]),where=alpha[:,None]>0)
document_alpha=rng.random(count,dtype=np.float32)
ink=rng.random((count,10),dtype=np.float64)[:,4:7]
overlay=rng.random((count,3),dtype=np.float32)
normal_alpha=rng.random(count*2,dtype=np.float32)[::2]
roughness=rng.random(count,dtype=np.float32)
angle=-37.25
drawn_normal=rotated_normal(ink,angle)*(1-normal_alpha[:,None])+overlay*normal_alpha[:,None]
layer_opacity=.47
inputs=[
    (slice(0,3),rgba[:,:3],'normal',.53,None,None,None,True,False),
    (4,roughness,'normal',.91,document_alpha,None,None,False,False),
    (slice(5,8),ink,'normal',.33,None,overlay,normal_alpha,False,True),
]
written=np.zeros(tile_size,bool)
written[::7]=True
base=np.full(count,layer_opacity,np.float64)
base*=alpha
base*=coverage
expected_flags=written.copy()
expected_flags[ids[base>0]]=True
expected=target.copy()
for (column,_,_,opacity,source_alpha,*_),value in zip(inputs,(color,roughness,drawn_normal)):
    weight=base*opacity
    if source_alpha is not None:
        weight*=source_alpha
    if isinstance(column,slice):
        weight=weight[:,None]
    expected[ids,column]=target[ids,column]*(1-weight)+value*weight
uv=material_fill_uv_kernel()(dict(repeat=1,offsetX=0,offsetY=0,rotation=angle))
assert mix(target,written,ids,coverage,layer_opacity,alpha,True,inputs,rotation=uv.rotation)=={}
np.testing.assert_array_equal(target,expected)
np.testing.assert_array_equal(written,expected_flags)

# Disabled channels can still mark visible decal cells for the UV guide.
written.fill(False)
mix(target,written,ids,coverage,layer_opacity,alpha,True,[])
np.testing.assert_array_equal(np.flatnonzero(written),ids[base>0])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  if(result.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material layer parity checks');
  else assert.equal(result.stdout.trim(),'native');
});

test('native PBR packing preserves byte boundaries and raw graph-input normals',t=>{
  const result=spawnSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_channels import write_material_pixels
from tests.material_kernel_reference import pack_material_reference
from tests.python_reference.paint_kernel import material_pixels_kernel
from tests.color_transfer_reference import srgb_quantization_reference

if material_pixels_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
_,edges=srgb_quantization_reference()
linear=(np.arange(255,dtype=np.float32)+.5)/255
def around(values):
    return np.concatenate([np.nextafter(values,-np.inf),values,np.nextafter(values,np.inf)])

target=np.random.default_rng(25).uniform(-.2,1.2,(1200,14)).astype(np.float32)
for channel in (0,1,2,9,10,11):
    target[:765,channel]=around(edges[:255])
for channel in (3,4,8,12,13):
    target[:765,channel]=around(linear)
target[-3:,5:8]=[[.5,.5,.5],[.5,.5,1],[.7,.5,.6]]
original=target.copy()
output=np.empty((len(target)+2,14),dtype=np.uint8)
for normalize in (False,True):
    output.fill(109)
    expected=np.empty_like(target,dtype=np.uint8)
    pack_material_reference(target,expected,normalize=normalize)
    write_material_pixels(target,output[1:-1],normalize=normalize)
    np.testing.assert_array_equal(output[1:-1],expected)
    np.testing.assert_array_equal(output[[0,-1]],np.full((2,14),109))
    np.testing.assert_array_equal(output[-4,5:8],[128,128,255 if normalize else 128])
np.testing.assert_array_equal(target,original)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  if(result.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for PBR byte packing checks');
  else assert.equal(result.stdout.trim(),'native');
});

test('live material packets preserve UV flags and row order in both wire formats',t=>{
  const result=spawnSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_channels import write_material_pixels
from tests.python_reference.paint_kernel import material_pixels_kernel,material_preview_kernel

finish=material_preview_kernel()
if finish is None or material_pixels_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(91)
for height,width in ((1,6),(3,7),(4,5)):
    count=height*width
    source=rng.random((count,14),dtype=np.float32)
    unframed=np.empty((count,14),np.uint8)
    write_material_pixels(source,unframed,normalize=True)
    references=unframed.reshape(height,width,14)[::-1]
    bits=np.arange(count)
    protected,conflict,written,eligible=(bits & n != 0 for n in (1,2,4,8))
    for stride in (6,15):
        for guide in (False,True):
            output=np.empty((count,stride),np.uint8)
            write_material_pixels(source,output,normalize=True)
            flags=np.select([written,conflict,protected],[3,2,1],default=0).astype(np.uint8)
            if guide:
                flags[eligible]|=4
            fields=[references[:,:,:5],flags.reshape(height,width,1)[::-1]]
            if stride==15:
                fields.append(references[:,:,5:])
            notice=finish(output,(height,width),protected,conflict,written,eligible if guide else None)
            assert notice.obj is output
            assert notice == np.concatenate(fields,axis=2).tobytes()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  if(result.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material reply checks');
  else assert.equal(result.stdout.trim(),'native');
});

test('default graph retains eight independent paint channels and compiles only connected nodes',()=>{
  const g=defaultMaterialGraph();g.nodes.push(makeNode('value',0,0,'unused'));
  const plan=compileMaterialGraph(g);
  assert.deepEqual(plan.nodes.map(n=>n.type),['paint','pbr','output']);
  assert.deepEqual(Object.keys(plan.nodes[1].inputs),['color','metallic','roughness','normal','height','emission','alpha','ao']);
  const before=JSON.stringify(plan);g.nodes[0].x=800;
  assert.equal(JSON.stringify(compileMaterialGraph(g)),before,'node layout cannot change material semantics');
});
test('compiled graphs preserve saved link and parameter order for material fingerprints',()=>{
  const graph=defaultMaterialGraph(),ramp=makeNode('ramp',0,0,'ramp');
  ramp.params={value:.5,stops:[{color:'#4080c0',position:.3}],high:'#ffffff',low:'#000000'};
  graph.nodes.push(ramp);
  graph.links=graph.links.filter(link=>link.to.port!=='color');
  graph.links.push({from:{port:'color',node:'ramp'},to:{node:'pbr',port:'color'}});
  const plan=compileMaterialGraph(graph),pbr=plan.nodes.find(node=>node.id==='pbr');
  assert.deepEqual(Object.keys(plan),['version','output','nodes']);
  assert.deepEqual(Object.keys(pbr.inputs).slice(-2),['ao','color']);
  assert.equal(JSON.stringify(pbr.inputs.color),'{"port":"color","node":"ramp"}');
  assert.equal(JSON.stringify(plan.nodes.find(node=>node.id==='ramp').params),JSON.stringify(ramp.params));
});

test('material image budget counts only reachable unique assets',()=>{
  const graph=defaultMaterialGraph(),asset='c'.repeat(64),unused='d'.repeat(64);
  const image=makeNode('image',0,0,'image'),copy=makeNode('image',0,0,'copy'),extra=makeNode('image',0,0,'extra');
  image.params.asset=copy.params.asset=asset;extra.params.asset=unused;
  graph.nodes.push(image,copy,extra);
  graph.links=graph.links.filter(link=>!['color','roughness'].includes(link.to.port));
  graph.links.push({from:{node:'image',port:'color'},to:{node:'pbr',port:'color'}},
    {from:{node:'copy',port:'value'},to:{node:'pbr',port:'roughness'}});
  const assets={[asset]:{width:8192,height:8192},[unused]:{width:1,height:1}};
  Object.defineProperty(assets,'e'.repeat(64),{
    enumerable:true,get(){assert.fail('Unreferenced asset metadata was touched');}
  });
  assert.deepEqual(compileMaterialGraph(graph,assets).nodes.filter(node=>node.type==='image').map(node=>node.id),['image','copy']);
  assert.throws(()=>compileMaterialGraph(graph,{}),/图像素材不存在/);
  graph.links=graph.links.filter(link=>link.to.port!=='emission');
  graph.links.push({from:{node:'extra',port:'color'},to:{node:'pbr',port:'emission'}});
  assert.throws(()=>compileMaterialGraph(graph,assets),/总像素/);
});

test('graph rejects cycles, type mismatches, duplicate sockets, missing assets and ambiguous outputs',()=>{
  const invalid=mutate=>{const g=defaultMaterialGraph();mutate(g);assert.throws(()=>compileMaterialGraph(g));};
  invalid(g=>g.links.push(g.links[0]));
  invalid(g=>g.links[0].from.port='metallic');
  invalid(g=>g.nodes.push({...g.nodes[0]}));
  invalid(g=>g.nodes.push(makeNode('output',0,0,'second')));
  invalid(g=>g.nodes.push({...makeNode('image',0,0,'image'),params:{asset:'a'.repeat(64)}}));
  invalid(g=>{g.nodes.push(makeNode('math',0,0,'one'),makeNode('math',0,0,'two'));g.links.push({from:{node:'one',port:'value'},to:{node:'two',port:'a'}},{from:{node:'two',port:'value'},to:{node:'one',port:'a'}});});
  invalid(g=>g.nodes[1].params.metallic=1.1);
  invalid(g=>g.nodes[1].params.roughness=NaN);
  invalid(g=>g.links[0].from.port='constructor');
});

test('image color space defaults preserve old plans and invalid choices cannot enter projects',()=>{
  const graph=defaultMaterialGraph(),asset='b'.repeat(64),image=makeNode('image',0,0,'image');image.params={asset};graph.nodes.push(image);
  graph.links=graph.links.filter(link=>link.to.port!=='color');graph.links.push({from:{node:'image',port:'color'},to:{node:'pbr',port:'color'}});
  const legacy=compileMaterialGraph(graph,{[asset]:{}});
  image.params.colorSpace='srgb';assert.deepEqual(compileMaterialGraph(graph,{[asset]:{}}),legacy);
  image.params.colorSpace='linear';assert.notDeepEqual(compileMaterialGraph(graph,{[asset]:{}}),legacy);
  for(const [space] of textureColorSpaces){
    image.params.colorSpace=space;
    const plan=compileMaterialGraph(graph,{[asset]:{}});
    assert.equal(plan.nodes.find(node=>node.id===image.id).params.colorSpace??'srgb',space);
  }
  for(const space of ['gray-g22','gray-linear','unknown']){
    image.params.colorSpace=space;
    assert.throws(()=>compileMaterialGraph(graph,{[asset]:{}}),/颜色空间/);
  }
});
test('linear-light evaluation, scalar math and image UV mapping agree with typed plans',()=>{
  const g=defaultMaterialGraph();g.nodes.push(makeNode('mix',0,0,'mix'),makeNode('math',0,0,'math'));
  g.nodes.find(n=>n.id==='math').params={operation:'divide',a:.8,b:2};
  g.links=g.links.filter(l=>!['color','roughness'].includes(l.to.port));
  g.links.push({from:{node:'mix',port:'color'},to:{node:'pbr',port:'color'}},{from:{node:'math',port:'value'},to:{node:'pbr',port:'roughness'}});
  const result=spawnSync(pythonExecutable(),['-c',`
import sys,json,tempfile
from pathlib import Path
import numpy as np
from PIL import Image
from tests.python_reference.material_graph import MaterialGraph
plan=json.load(sys.stdin)
paint=np.tile([.1,.2,.3,.8,.6],(4,1))
result=MaterialGraph(plan,{}).evaluate(paint,np.arange(4),2,2)
assert np.allclose(result[:,:3],.5),result
assert np.allclose(result[:,3],.8)
assert np.allclose(result[:,4],.4)
with tempfile.TemporaryDirectory() as folder:
 file=str(Path(folder)/'source.png')
 Image.fromarray(np.array([[[255,0,0,255],[0,255,0,128]],[[0,0,255,64],[255,255,255,0]]],dtype=np.uint8)).save(file)
 nodes=[dict(id='image',type='image',params=dict(asset='asset'),inputs={}),dict(id='pbr',type='pbr',params=dict(color='#000000',metallic=0,roughness=.5),inputs=dict(color=dict(node='image',port='color'),metallic=dict(node='image',port='alpha'))),dict(id='output',type='output',params={},inputs=dict(surface=dict(node='pbr',port='surface')))]
 out=MaterialGraph(dict(nodes=nodes),dict(asset=file)).evaluate(paint,np.arange(4),2,2)
 assert np.allclose(out[:,:3],[[0,0,1],[1,1,1],[1,0,0],[0,1,0]]),out
 assert np.allclose(out[:,3],[64/255,0,1,128/255]),out
 Image.new('RGBA',(2,2),(128,128,128,128)).save(file)
 nodes[1]['inputs']['metallic']=dict(node='image',port='value')
 srgb=MaterialGraph(dict(nodes=nodes),dict(asset=file)).evaluate(paint,np.arange(4),2,2)
 nodes[0]['params']['colorSpace']='linear'
 linear=MaterialGraph(dict(nodes=nodes),dict(asset=file)).evaluate(paint,np.arange(4),2,2)
 assert np.allclose(linear[:,3],128/255),linear
 assert np.allclose(srgb[:,3],((128/255+.055)/1.055)**2.4),srgb
 assert np.allclose(linear[:,:3],128/255),linear
print('linear PBR, alpha and UV orientation verified')
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(compileMaterialGraph(g)),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/verified/);
});

test('one tagged texture supplies corrected color, raw channel data and unchanged alpha across cache reuse',()=>{
  const g=defaultMaterialGraph(),asset='e'.repeat(64);
  const color=makeNode('image',0,0,'texture'),raw=makeNode('image',0,0,'packed');
  color.params.asset=raw.params.asset=asset;
  raw.params.colorSpace='linear';
  g.nodes.push(color,raw);
  g.links=g.links.filter(link=>!['color','roughness','alpha'].includes(link.to.port));
  for(const [source,port,channel] of [['texture','color','color'],['packed','value','roughness'],['texture','alpha','alpha']])
    g.links.push({from:{node:source,port},to:{node:'pbr',port:channel}});
  const plan=compileMaterialGraph(g,{[asset]:{}});
  const result=spawnSync(pythonExecutable(),['-c',`
import json,sys,tempfile
from pathlib import Path
from io import BytesIO
import numpy as np
from PIL import Image,ImageCms
from tests.python_reference.material_graph import MaterialGraph,MaterialImages,PreviewImages
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.image_color_spaces import profile_bytes
from tests.python_reference.paint_channels import CHANNELS
plan=json.load(sys.stdin)
node=next(n for n in plan['nodes'] if n['id']=='texture')
asset=node['params']['asset']
with tempfile.TemporaryDirectory() as temp:
    folder=Path(temp);file=folder/'图像 ICC.png'
    original=np.array([[[68,119,170,161],[173,112,38,57]]],dtype=np.uint8)
    Image.fromarray(original).save(file,icc_profile=profile_bytes('rec2020'))
    def proof(space):
        result=ImageCms.profileToProfile(Image.fromarray(original),BytesIO(profile_bytes(space)),ImageCms.createProfile('sRGB'),outputMode='RGBA',renderingIntent=1)
        return np.asarray(result)[0]
    preview=PreviewImages()
    for setting,source in [('auto','rec2020'),('adobe-rgb','adobe-rgb'),('acescg','acescg'),('aces2065-1','aces2065-1'),('auto','rec2020')]:
        node['params']['colorSpace']=setting
        expected=proof(source)
        for cache in [None,preview]:
            with MaterialImages({asset:file},preview=cache) as images:
                graph=MaterialGraph(plan,{asset:file},images)
                uv=np.array([[.25,.5],[.75,.5],[.5,.5]])
                out=graph.evaluate(np.zeros((3,14)),np.arange(3),2,1,uv)
            linear=decode(expected[:,:3]/255)
            np.testing.assert_allclose(out[:2,CHANNELS['color']],linear,atol=.008)
            np.testing.assert_allclose(out[2,CHANNELS['color']],linear.mean(axis=0),atol=.008)
            np.testing.assert_allclose(out[:2,CHANNELS['alpha']],original[0,:,3]/255)
            np.testing.assert_allclose(out[:2,CHANNELS['roughness']],(original[0,:,:3]/255) @ [.2126,.7152,.0722],atol=1e-6)
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(plan),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

test('native PBR output preserves authored and connected channels, and rectangular texel UVs',t=>{
  const graph=defaultMaterialGraph(),route=makeNode('reroute',0,0,'surface-route');
  graph.nodes.push(route);
  graph.links=graph.links.filter(link=>!['height','emission','surface'].includes(link.to.port));
  graph.links.push({from:{node:'pbr',port:'surface'},to:{node:route.id,port:'input'}},
    {from:{node:route.id,port:'output'},to:{node:'output',port:'surface'}});
  graph.nodes.find(node=>node.id==='pbr').params.emission='#20b68a';
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import json,sys
from unittest.mock import patch
import numpy as np
from tests.python_reference.material_graph import MaterialGraph
from tests.material_graph_reference import ReferenceMaterialGraph
from tests.material_kernel_reference import material_surface_kernel, material_texel_uvs_kernel

uvs=material_texel_uvs_kernel()
if uvs is None or material_surface_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(109)
ids=np.r_[np.array([-7,-1,0,6,7,8]),rng.integers(0,91,123)][::-2]
for width,height in ((7,13),(4,17),(1,9)):
    expected=np.column_stack(((ids%width+.5)/width,(ids//width+.5)/height))
    np.testing.assert_array_equal(uvs(ids,width,height),expected)

plan=json.load(sys.stdin)
graph=MaterialGraph(plan,{})
baseline=ReferenceMaterialGraph(plan,{})
for dtype in (np.float32,np.float64):
    for stride in (5,14):
        paint=rng.uniform(-.2,1.2,(len(ids)*2,stride*2)).astype(dtype)[::-2,::2]
        paint[0,:5]=[np.nan,np.inf,-np.inf,-0.0,0.0]
        for source in (paint,paint[:0]):
            args=source,ids[:len(source)],7,13
            actual=graph.evaluate(*args)
            with patch('tests.material_graph_reference.material_surface_kernel',return_value=None):
                reference=baseline.evaluate(*args)
            np.testing.assert_array_equal(actual,reference)
            np.testing.assert_array_equal(np.signbit(actual),np.signbit(reference))
            assert actual.dtype==dtype
        assert np.isnan(paint[0,0]) and np.isposinf(paint[0,1]) and np.isneginf(paint[0,2])
print('native')
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(compileMaterialGraph(graph)),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material output checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('native UV mapping retains scaling precision and packed texels across repeat boundaries',t=>{
  const graph=defaultMaterialGraph(),mapping=makeNode('mapping',0,0,'map');
  const texture=makeNode('image',0,0,'texture'),asset='f'.repeat(64);
  texture.params={asset,colorSpace:'srgb'};
  graph.nodes.push(mapping,texture);
  graph.links=graph.links.filter(link=>!['color','alpha','roughness'].includes(link.to.port));
  graph.links.push({from:{node:'map',port:'uv'},to:{node:'texture',port:'uv'}},
    ...[['color','color'],['alpha','alpha'],['value','roughness']]
      .map(([source,target])=>({from:{node:'texture',port:source},to:{node:'pbr',port:target}})));
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import json,sys,tempfile
from pathlib import Path
from unittest.mock import patch
import numpy as np
from PIL import Image
from tests.python_reference.material_graph import MaterialGraph
from tests.material_graph_reference import ReferenceMaterialGraph
from tests.python_reference.paint_channels import write_material_pixels
from tests.material_kernel_reference import material_uv_mapping_kernel

mapping=material_uv_mapping_kernel()
if mapping is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(91)
plan=json.load(sys.stdin)
params=next(node['params'] for node in plan['nodes'] if node['id']=='map')
grid=np.array([-2,-1,-.5,0,1/14,.5,1,2])
with tempfile.TemporaryDirectory() as folder:
    file=Path(folder)/'repeat.png'
    Image.fromarray(rng.integers(0,256,(5,7,4),dtype=np.uint8)).save(file)
    baseline=ReferenceMaterialGraph(plan,{'f'*64:file})
    for dtype in (np.float32,np.float64):
        edges=grid.astype(dtype)
        edges=np.concatenate([edges,np.nextafter(edges,-np.inf),np.nextafter(edges,np.inf)])
        samples=np.concatenate([np.stack((edges,edges[::-1]),axis=1),
                                rng.uniform(-2,2,(1031,2))]).astype(dtype)
        for uv in (samples[::-1,::-1],np.asfortranarray(samples),samples[:1],samples[:0]):
            for scale,rotation,x,y in ((1,0,0,0),(-2.71,23.5,-.43,1.125),(.875,90.,1.,.75),(4.,-720.,-.125,0.)):
                angle=rotation*np.pi/180
                transform=np.array([[np.cos(angle),-np.sin(angle)],[np.sin(angle),np.cos(angle)]])
                scaled=uv*scale
                reference=scaled@transform.T+[x,y]
                actual=mapping(uv,scale,rotation,x,y)
                # BLAS can fuse the two products. Bound the final f64 rounding
                # using the scale of the inputs, including near cancellation.
                bound=4*np.finfo(np.float64).eps*(np.sum(np.abs(scaled.astype(np.float64)),axis=1)[:,None]+abs(x)+abs(y))
                assert actual.dtype==np.float64 and np.all(np.abs(actual-reference)<=bound)
                params.update(scale=scale,rotation=rotation,x=x,y=y)
                paint=np.zeros((len(uv),14),np.float32)
                args=paint,np.arange(len(uv)),7,5,uv
                before,after=(np.empty(paint.shape,np.uint8) for _ in range(2))
                with patch('tests.material_graph_reference.material_uv_mapping_kernel',return_value=None):
                    write_material_pixels(baseline.evaluate(*args),before,normalize=True)
                graph=MaterialGraph(plan,{},image_cache=type("Cache",(),{"load":lambda *args,**kw:baseline.images["texture"]})())
                write_material_pixels(graph.evaluate(*args),after,normalize=True)
                np.testing.assert_array_equal(after,before)
print('native')
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(compileMaterialGraph(graph,{[asset]:{}})),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for UV mapping checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('Rust RGB assembly preserves channel order, scalar broadcasts and dtype promotion',t=>{
  const graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('separateColor',120,20,'split'),makeNode('combineColor',260,20,'combine'));
  graph.nodes.find(node=>node.id==='combine').params.green=.4;
  graph.links=graph.links.filter(link=>link.to.port!=='color');
  graph.links.push({from:{node:'paint',port:'color'},to:{node:'split',port:'color'}},
    {from:{node:'split',port:'red'},to:{node:'combine',port:'blue'}},
    {from:{node:'split',port:'blue'},to:{node:'combine',port:'red'}},
    {from:{node:'combine',port:'color'},to:{node:'pbr',port:'color'}});
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import itertools,json,sys
from unittest.mock import patch
import numpy as np
from tests.python_reference.material_graph import MaterialGraph
from tests.material_graph_reference import ReferenceMaterialGraph
from tests.material_kernel_reference import material_combine_rgb_kernel

combine=material_combine_rgb_kernel()
if combine is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(48)
def channels(dtype):
    if dtype is np.int64:
        return np.r_[np.iinfo(dtype).min,np.iinfo(dtype).max,rng.integers(-100,100,1025)]
    return np.r_[np.array([np.nan,np.inf,-np.inf,0.,-0.],dtype),rng.random(1022).astype(dtype)]

for r,g,b in itertools.product(map(channels,(np.float32,np.float64,np.int64)),repeat=3):
    for inputs in ((r[::-1],g,b),(r[::2],g[::-2],b[-1]),(r[-1],g[0],b[1]),(r[:0],g[1],b[:1]),
                   (r[:1],g[1],.54),(0.25,g[1],7)):
        reference=np.stack(np.broadcast_arrays(*inputs),axis=-1)
        actual=combine(*inputs)
        assert actual.dtype==reference.dtype
        np.testing.assert_array_equal(actual,reference)
        np.testing.assert_array_equal(np.signbit(actual),np.signbit(reference))

plan=json.load(sys.stdin)
paint=rng.uniform(0,1,(290*2,28)).astype(np.float32)[::-2,::2]
graph=MaterialGraph(plan,{})
baseline=ReferenceMaterialGraph(plan,{})
args=paint,np.arange(len(paint)),29,10
with patch('tests.material_graph_reference.material_combine_rgb_kernel',return_value=None):
    reference=baseline.evaluate(*args)
actual=graph.evaluate(*args)
expected=paint.copy()
expected[:,0],expected[:,1],expected[:,2]=paint[:,2],.4,paint[:,0]
np.testing.assert_array_equal(actual,reference)
np.testing.assert_array_equal(actual,expected)
print('native')
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(compileMaterialGraph(graph)),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for RGB assembly checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('Rust graph math preserves NumPy promotion, signed zero and guarded division',t=>{
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import itertools
from unittest.mock import patch
import numpy as np
from tests.python_reference.material_graph import MaterialGraph
from tests.material_graph_reference import ReferenceMaterialGraph
from tests.material_kernel_reference import material_math_kernel

math=material_math_kernel()
if math is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(17)
ops=dict(add=np.add,subtract=np.subtract,multiply=np.multiply,minimum=np.minimum,maximum=np.maximum)
def inputs(dtype):
    if dtype is np.int64:
        edges=[np.iinfo(dtype).min,np.iinfo(dtype).max,-5,0,1,-1]
        return np.r_[np.array(edges,dtype),rng.integers(-7,7,1025,dtype=dtype)]
    floor=dtype(1e-12)
    edges=[0.,-0.,np.nan,np.inf,-np.inf,floor,-floor,np.nextafter(floor,dtype(0)),
           np.nextafter(floor,dtype(1)),dtype(-1)]
    return np.r_[np.array(edges,dtype),rng.normal(size=1021).astype(dtype)]

def check(a,b):
    for key in (*ops,'divide'):
        with np.errstate(all='ignore'):
            if key=='divide':
                aa,bb=np.broadcast_arrays(a,b)
                expected=np.divide(aa,bb,out=np.zeros_like(aa,dtype=float),where=np.abs(bb)>1e-12)
            else:
                expected=ops[key](a,b)
        actual=math(a,b,key)
        if actual is None:
            aa,bb=np.broadcast_arrays(a,b)
            assert key in ('minimum','maximum') and np.any((aa==0)&(bb==0)&(np.signbit(aa)!=np.signbit(bb)))
            continue
        assert actual.dtype==expected.dtype,(key,actual.dtype,expected.dtype)
        np.testing.assert_array_equal(actual,expected,err_msg=(key,np.asarray(a).dtype,np.asarray(b).dtype))
        np.testing.assert_array_equal(np.signbit(actual)[expected==0],np.signbit(expected)[expected==0])

for x,y in itertools.product((np.float32,np.float64,np.int64),repeat=2):
    a,b=inputs(x),inputs(y)[::-1]
    check(a[::-1],b)
    check(a[::2],b[::2])
    check(a[:1],b)
    check(a[2:3],b[:0])
    check(a[3],b[6])
    check(0.41,b)
    check(a,3)
    check(a,.81)
for a,b in ((.3,.8),(5,3),(0.,-0.),(-0.,0.),(np.float32(0),np.float32(-0.))):
    check(a,b)
plan={'nodes':[
    {'id':'paint','type':'paint','params':{},'inputs':{}},
    {'id':'math','type':'math','params':{'operation':'minimum','a':0.,'b':-0.},
     'inputs':{'a':{'node':'paint','port':'roughness'}}},
    {'id':'pbr','type':'pbr','params':{},'inputs':{'roughness':{'node':'math','port':'value'}}},
    {'id':'output','type':'output','params':{},'inputs':{'surface':{'node':'pbr','port':'surface'}}},
]}
paint=np.zeros((3,14),np.float32)
graph=MaterialGraph(plan,{})
baseline=ReferenceMaterialGraph(plan,{})
args=(paint,np.arange(3),3,1)
with patch('tests.material_graph_reference.material_math_kernel',return_value=None):reference=baseline.evaluate(*args)
np.testing.assert_array_equal(graph.evaluate(*args),reference)
print('native')
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material math checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('Rust graph mixing preserves each input’s precision and broadcasts strided channels',t=>{
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import itertools
import numpy as np
from tests.material_kernel_reference import material_color_mix_kernel

mix=material_color_mix_kernel()
if mix is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(871)
def cells(dtype):
    data=rng.uniform(-2,2,(1027,14)).astype(dtype)
    data[0,:3]*=np.inf
    data[1,:3]=np.nan
    return data

for left,right,weight in itertools.product((np.float32,np.float64),repeat=3):
    a,b=cells(left),cells(right)
    factors=rng.uniform(-.2,1.2,2054).astype(weight)[::2][::-1]
    factors[:6]=[0,1,np.nan,-np.inf,np.inf,.37]
    for x,y,z in (
        (a[:,:3],b[::-1,2::-1],factors),
        (a[7,:3],b[:,5:8],factors),
        (a[::-1,:3],b[1:2,9:12],weight(.17)),
        (a[7,:3],b[4,:3],weight(.1)),
        (a[7,:3],b[4,:3],factors[:1]),
        (a[:0,:3],b[4,:3],factors[:0]),
        (np.broadcast_to(a[:,4:5],(len(a),3)),b[:,:3],factors),
    ):
        w=np.clip(z,0,1)
        if np.ndim(w):w=w[:,None]
        with np.errstate(invalid='ignore'):expected=x*(1-w)+y*w
        actual=mix(x,y,z)
        assert actual.dtype==expected.dtype
        np.testing.assert_array_equal(actual,expected,err_msg=(left,right,weight,x.shape,y.shape))
print('native')
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for graph color mixing checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('color ramp knots preserve old plans and interpolate linear light across every interval',()=>{
  const graph=defaultMaterialGraph(),ramp=makeNode('ramp',0,0,'ramp'),driver=makeNode('value',0,0,'driver');
  graph.nodes.push(ramp,driver);
  graph.links=graph.links.filter(l=>l.to.port!=='color');
  graph.links.push({from:{node:'ramp',port:'color'},to:{node:'pbr',port:'color'}},
    {from:{node:'driver',port:'value'},to:{node:'ramp',port:'value'}});
  const legacy=compileMaterialGraph(graph);
  ramp.params.stops=[];
  assert.deepEqual(compileMaterialGraph(graph),legacy);
  const stop=(position,color='#ff0000')=>({position,color});
  for(const invalid of [[stop(0)],[stop(1)],[stop(.8),stop(.2)],[stop(.5),stop(.5)],[stop(.4,'#zzzzzz')],null]){
    ramp.params.stops=invalid;assert.throws(()=>compileMaterialGraph(graph),/色标/);
  }
  ramp.params.stops=[stop(.25),stop(.75,'#00ff00')];
  const run=spawnSync(pythonExecutable(),['-c',`
import json,sys,numpy as np
from tests.python_reference.material_graph import MaterialGraph
plan=json.load(sys.stdin)
ramp=next(n for n in plan['nodes'] if n['id']=='ramp')
driver=next(n for n in plan['nodes'] if n['id']=='driver')
paint=np.zeros((7,14))
points=[-.5,.125,.25,.5,.75,.875,1.5]
expected=[[0,0,0],[.5,0,0],[1,0,0],[.5,.5,0],[0,1,0],[.5,1,.5],[1,1,1]]
for v,rgb in zip(points,expected):
    driver['params']['value']=v
    out=MaterialGraph(plan,{}).evaluate(paint,np.arange(7),7,1)
    np.testing.assert_array_equal(out[:,:3],np.broadcast_to(rgb,(7,3)))
paint[:,4]=points
ramp['inputs']['value']={'node':'paint','port':'roughness'}
# Per-pixel factors arriving from another node use the same stop table.
out=MaterialGraph(plan,{}).evaluate(paint,np.arange(7),7,1)
np.testing.assert_array_equal(out[:,:3],expected)
`],{cwd:new URL('../',import.meta.url),input:JSON.stringify(compileMaterialGraph(graph)),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});

test('Rust material ramps preserve two-color precision, stop boundaries and nonfinite factors',t=>{
  const run=spawnSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.material_kernel_reference import material_ramp_kernel

ramp=material_ramp_kernel()
if ramp is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(725)
for dtype in (np.float32,np.float64):
    for stops in (None,np.array([0,.07,.25,.375,.891,1]),np.array([0,2e-310,.4,1]),np.r_[0,np.sort(rng.random(27)),1]):
        colors=rng.random((2 if stops is None else len(stops),3),dtype=np.float32)
        knots=np.array([0,1],dtype=dtype) if stops is None else stops.astype(dtype)
        edges=np.concatenate([knots,np.nextafter(knots,-np.inf),np.nextafter(knots,np.inf)])
        batch=np.concatenate([edges,np.array([-np.inf,np.inf,np.nan],dtype=dtype),rng.uniform(-.2,1.2,5100).astype(dtype)])[::-1]
        for factors in (batch,batch[:0],dtype(.327),dtype(np.nan),dtype(0),dtype(1)):
            clipped=np.clip(factors,0,1)
            if stops is None:
                if np.ndim(clipped):clipped=clipped[:,None]
                expected=colors[0]*(1-clipped)+colors[1]*clipped
            else:
                expected=np.stack([np.interp(clipped,stops,channel) for channel in colors.T],axis=-1)
            actual=ramp(factors,stops,colors)
            assert actual.dtype==expected.dtype
            np.testing.assert_array_equal(actual,expected,err_msg=(dtype,stops))
print('native')
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material ramp checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('normalized 2D noise agrees with Cycles samples and remains invariant to tile boundaries',()=>{
  const graph=defaultMaterialGraph(),noise=makeNode('noise',0,0,'texture');
  graph.nodes.push(noise);
  graph.links=graph.links.filter(l=>l.to.port!=='roughness');
  graph.links.push({from:{node:'texture',port:'value'},to:{node:'pbr',port:'roughness'}});
  for(const detail of [-1,15.01]){
    noise.params.detail=detail;
    assert.throws(()=>compileMaterialGraph(graph),/噪声细节/);
  }
  const run=spawnSync(pythonExecutable(),['-c',`
import numpy as np
from tests.material_noise_reference import uv_noise
# Each constant was compared with a CPU Cycles Noise Fac in a pair of
# scene-linear EXR emission renders at identical UV and shader settings.
cases=[[.13,.79,5,2,.5,.47900468],[-.35,.72,2.5,.6,.7,.44861221],
       [.75,-2.32,3,2.25,.33,.4110899],[.74,.28,10.5,0,0,.5956703],
       [.445,.86,-6,2,.5,.5688186],[.01,.015,8,3,1,.5567903]]
for u,v,scale,detail,roughness,expected in cases:
    result=uv_noise(np.array([[u,v]]),scale,detail,roughness)
    np.testing.assert_allclose(result,expected,atol=2e-6,rtol=0)
uv=np.array([c[:2] for c in cases])
scale=np.arange(1,7)
whole=uv_noise(uv,scale,2.3,.8)
np.testing.assert_array_equal(whole,np.concatenate([uv_noise(u[None,:],s,2.3,.8) for u,s in zip(uv,scale)]))
np.testing.assert_array_equal(uv_noise(uv,0,15,1),np.full(6,.5))
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});

test('Rust material noise preserves octave rounding, linked scales and periodic addressing',t=>{
  const run=spawnSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.material_noise_reference import uv_noise
from tests.material_kernel_reference import material_noise_kernel

if material_noise_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(921)
limits=np.array([-1000000,-100000,-1,-.5,0,.5,1,100000,1000000],np.float32)
edges=np.concatenate([limits,np.nextafter(limits,-np.inf),np.nextafter(limits,np.inf)])
uv=np.concatenate([np.stack((edges,edges[::-1]),axis=1),rng.uniform(-11,11,(4097,2))])[::-1]
for scale in (1,-7.3,rng.uniform(-10000,10000,len(uv))[::-1]):
    for detail in (0,.35,2,2.6,14.875,15):
        for roughness in (0,.37,.99,1):
            with patch('tests.material_noise_reference.material_noise_kernel',return_value=None):
                expected=uv_noise(uv,scale,detail,roughness)
            actual=uv_noise(uv,scale,detail,roughness)
            assert actual.dtype==np.float32
            np.testing.assert_array_equal(actual,expected,err_msg=(detail,roughness))
            cut=1701
            first=scale[:cut] if np.ndim(scale) else scale
            last=scale[cut:] if np.ndim(scale) else scale
            np.testing.assert_array_equal(np.concatenate([uv_noise(uv[:cut],first,detail,roughness),
                                                          uv_noise(uv[cut:],last,detail,roughness)]),expected)
print('native')
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  if(run.stdout.trim()==='unbuilt')t.skip('build the native paint kernel for material noise checks');
  else assert.equal(run.stdout.trim(),'native');
});

test('wave mode, profile, linked scale and phase match fixed Cycles samples',()=>{
  const graph=defaultMaterialGraph(),wave=makeNode('wave',0,0,'wave');
  graph.nodes.push(wave);
  for(const [name,value] of [['profile','square'],['pattern','toString']]){
    const invalid=structuredClone(graph);invalid.nodes.at(-1).params[name]=value;
    assert.throws(()=>compileMaterialGraph(invalid),/波纹/);
  }
  const run=spawnSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.material_graph_reference import uv_wave
from tests.material_kernel_reference import material_wave_kernel
# Expected shader inputs were independently compared via paired CPU Cycles
# float EXRs for these twelve configurations (linear RGB error below 2e-6).
expected=[[.3928533,.0757643,.8601367],[.6527259,.124147,.5886862],
          [.6644662,.3214835,.3638324],[.7633468,.5113132,.2762169]]
for i,pattern in enumerate(('bands-x','bands-y','diagonal','rings')):
    for j,profile in enumerate(('sine','triangle','saw')):
        uv=np.array([[-.37+i*.11,.23+j*.12]])
        value=uv_wave(uv,-.92+j,.83-i,pattern,profile)
        np.testing.assert_allclose(value,[expected[i][j]],rtol=0,atol=2e-6)
uv=np.array([[.1,.2],[.5,.7],[-.2,.4]])
scale=np.array([2.3,0,-1.5]);phase=np.array([.3,-1.7,2.8])
scalar=[uv_wave(p[None,:],s,h,'rings','triangle')[0] for p,s,h in zip(uv,scale,phase)]
np.testing.assert_array_equal(uv_wave(uv,scale,phase,'rings','triangle'),scalar)

if material_wave_kernel() is not None:
    rng=np.random.default_rng(571)
    uv=rng.uniform(-20,12,(8194,2))[::2]
    scale=rng.uniform(-17,17,len(uv)*2)[::2]
    phase=rng.uniform(-100,100,len(uv)*2)[1::2]
    periods=np.arange(-512,513,dtype=np.float32)*np.float32(2*np.pi)
    for pattern in ('bands-x','bands-y','diagonal','rings'):
        for profile in ('sine','triangle','saw'):
            for coords,s,p in ((uv,7.3,-.12),(uv,scale,phase),(uv,scale,0),(uv,0,phase),
                               (np.zeros((periods.size*3,2)),0,
                                np.concatenate([periods,np.nextafter(periods,-np.inf),np.nextafter(periods,np.inf)]))):
                with patch('tests.material_graph_reference.material_wave_kernel',return_value=None):
                    reference=uv_wave(coords,s,p,pattern,profile)
                native=uv_wave(coords,s,p,pattern,profile)
                assert native.dtype==reference.dtype==np.float32
                if profile=='sine':
                    # NumPy's vectorized cosine and the platform cosine can
                    # round differently before the final f32 scale and bias.
                    np.testing.assert_allclose(native,reference,rtol=0,atol=np.finfo(np.float32).eps)
                else:
                    np.testing.assert_array_equal(native,reference)
    assert uv_wave(np.empty((0,2)),np.empty(0),0,'bands-x','saw').shape==(0,)
`],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});
