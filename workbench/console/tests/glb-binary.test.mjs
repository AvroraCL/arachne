import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import {pythonExecutable} from './python-runtime.mjs';
import {paintToolsPath} from '../paint-tools.mjs';
import {inspectGltf,checkSourceMaterials,editSourceMaterial,checkProjector} from '../public/uv-selection-geometry.mjs';

test('GLB binary framing and interleaved accessors preserve source bytes and normalized UV fingerprints',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import hashlib
import json
import struct
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.model_glb import Model
from tests.glb_fixtures import read_glb,write_glb
from tests.python_reference.paint_kernel import glb_binary_kernels

kernels=glb_binary_kernels()
if kernels is None:
    print('unbuilt')
    raise SystemExit(0)
_,_,decode=kernels

def invalid(method, message):
    try:
        method()
    except ValueError as error:
        assert message in str(error),(message,error)
    else:
        raise AssertionError(message+' was not reported')

for code,kind in ((5120,'i1'),(5121,'u1'),(5122,'<i2'),(5123,'<u2'),(5125,'<u4'),(5126,'<f4')):
    dtype=np.dtype(kind)
    if dtype.kind=='f':
        values=np.array([[-0.,.125,-.25],[1.,np.finfo(dtype).tiny,-1.]],dtype=dtype)
    else:
        bounds=np.iinfo(dtype)
        values=np.array([[bounds.min,1,bounds.max],[0,bounds.max//2,bounds.max-1]],dtype=dtype)
    stride=values[0].nbytes+8
    binary=bytearray(b'prefix!'+b'p'+values[0].tobytes()+b'padding!'+values[1].tobytes())
    view=dict(byteOffset=7,byteLength=len(binary)-7,byteStride=stride)
    entry=dict(byteOffset=1,count=2,componentType=code)
    packed=decode(binary,entry,view,3)
    assert packed.dtype==dtype and packed.tobytes()==values.tobytes()
    normalized=decode(binary,{**entry,'normalized':True},view,3)
    expected=np.maximum(values.astype(float)/np.iinfo(dtype).max,-1) if dtype.kind in 'iu' else values
    assert normalized.dtype==expected.dtype and normalized.tobytes()==expected.tobytes()
    invalid(lambda:decode(binary,entry,{**view,'byteLength':view['byteLength']-1},3),'越界')
    invalid(lambda:decode(binary,entry,{**view,'byteLength':len(binary)+1},3),'越界')
    invalid(lambda:decode(binary,entry,{**view,'byteStride':1<<80},3),'越界')

for value in (float('inf'),float('-inf'),float('nan')):
    invalid(lambda:decode(struct.pack('<f',value),dict(count=1,componentType=5126),dict(byteLength=4),1),'无效数值')

positions=np.array([[0.,0.,0.],[1.,0.,0.],[0.,0.,1.]],dtype='<f4')
tex=np.array([[0,0],[65535,0],[31337,65535]],dtype='<u2')
packed=bytearray()
for position,uv in zip(positions,tex):
    packed.extend(position.tobytes()+uv.tobytes())
indices=np.array([2,0,1],dtype='<u2')
packed.extend(indices.tobytes()+b'\\0\\0')
view=[dict(buffer=0,byteOffset=0,byteLength=48,byteStride=16),dict(buffer=0,byteOffset=48,byteLength=6)]
accessors=[dict(bufferView=0,componentType=5126,count=3,type='VEC3'),
           dict(bufferView=0,byteOffset=12,componentType=5123,count=3,type='VEC2',normalized=True),
           dict(bufferView=1,componentType=5123,count=3,type='SCALAR')]
scene=dict(asset=dict(version='2.0'),scene=0,scenes=[dict(nodes=[0])],nodes=[dict(mesh=0,name='斜面')],
    meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,TEXCOORD_0=1),indices=2)])],
    buffers=[dict(byteLength=0)],bufferViews=view,accessors=accessors)
with TemporaryDirectory() as d:
    file=Path(d)/'原 UV 测试.glb'
    write_glb(file,scene,packed)
    metadata=json.dumps(scene,ensure_ascii=False,separators=(',',':')).encode()
    metadata+=b' ' * (-len(metadata)%4)
    reference=(struct.pack('<4sIII4s',b'glTF',2,28+len(metadata)+len(packed),len(metadata),b'JSON')
               +metadata+struct.pack('<I4s',len(packed),b'BIN\\0')+packed)
    assert file.read_bytes()==reference
    assert read_glb(bytearray(reference))==(scene,packed)
    try:
        write_glb(file,scene,b'')
    except FileExistsError:
        assert file.read_bytes()==reference
    else:
        raise AssertionError('export replaced an existing file')
    invalid(lambda:read_glb(reference[:-1]),'GLB 2.0')
    invalid(lambda:read_glb(reference[:16]+b'FAIL'+reference[20:]),'场景数据无效')
    n=20+len(metadata)
    invalid(lambda:read_glb(reference[:n+4]+b'FAIL'+reference[n+8:]),'不依赖外部文件')

    model=Model(file)
    assert model.binary.readonly and model.binary.tobytes()==packed
    part=model.primitives[0]
    np.testing.assert_array_equal(part['positions'],positions)
    np.testing.assert_array_equal(part['indices'].ravel(),indices)
    expected_uv=tex.astype(float)/65535
    np.testing.assert_array_equal(part['uv'],expected_uv)
    expected=bytes(4)+indices.astype('<u4').tobytes()+expected_uv.astype('<f4').tobytes()
    assert model.uv_digest()==hashlib.sha256(expected).hexdigest()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for GLB binary parity checks');
  else assert.equal(result,'native');
});

test('Rust scene plans keep depth-first IDs, mesh instances and legacy topology bindings',t=>{
  const executable=paintToolsPath();
  if(!existsSync(executable)){t.skip('build the Rust workbench executable for topology parity checks');return;}
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import numpy as np
from tests.python_reference.model_glb import Model
from tests.glb_fixtures import read_glb, write_glb
from tests.python_reference.paint_kernel import glb_scene_kernel, glb_topology_kernel

plan=glb_scene_kernel()
if plan is None or glb_topology_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
positions=np.array([[0,0,0],[1,0,0],[0,0,1]],dtype='<f4')
uv=np.array([[0,0],[1,0],[0,1]],dtype='<f4')
payload=positions.tobytes()+uv.tobytes()
primitive=dict(attributes=dict(POSITION=0,TEXCOORD_0=1))
scene=dict(asset=dict(version='2.0'),scene=1,
    scenes=[dict(nodes=[2]),dict(nodes=[0])],
    nodes=[dict(children=[3,1],translation=[1,2,3]),
           dict(mesh=0,children=[4],matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,8,0,1]),
           dict(mesh=1,name='非活动场景'),
           dict(mesh=0,rotation=[0,0,3,4],scale=[-1,2,1]),
           dict(mesh=1,name='镜座')],
    meshes=[dict(primitives=[primitive,{**primitive,'material':0}]),
            dict(primitives=[{**primitive,'material':1}])],
    materials=[dict(name='同名',extras=dict(comment='保留')),dict(name='同名')],
    buffers=[dict(byteLength=len(payload))],
    bufferViews=[dict(buffer=0,byteLength=positions.nbytes),
                 dict(buffer=0,byteOffset=positions.nbytes,byteLength=uv.nbytes)],
    accessors=[dict(bufferView=0,componentType=5126,count=3,type='VEC3'),
               dict(bufferView=1,componentType=5126,count=3,type='VEC2')])

unknown='原始扩展'
for _ in range(160):
    unknown=[unknown]
scene['nodes'][3]['extras']={'preserve':unknown}

def parse(doc):
    return plan(json.dumps(doc).encode(),True)

def invalid(doc,message):
    try:
        parse(doc)
    except ValueError as error:
        assert message in str(error),(message,error)
    else:
        raise AssertionError(message+' was not reported')

with TemporaryDirectory() as d:
    file=Path(d)/'多场景共享网格.glb'
    write_glb(file,scene,payload)
    registration=Path(d)/'已登记'
    registration.mkdir()
    config=registration.with_suffix('.json')
    config.write_text(json.dumps(dict(input=str(file),out=str(registration))),encoding='utf8')
    native=subprocess.run([sys.argv[1],'glb-register',config],capture_output=True,text=True,encoding='utf8')
    assert native.returncode==0,native.stderr
    model=Model(registration/'model.glb')
    assert list(model.nodes)==[0,3,1,4]
    assert [node['parent'] for node in model.nodes.values()]==[None,0,0,1]
    assert parse(scene)[3]==2 and model.triangle_count==5
    assert model.scene['nodes'][3]['extras']['preserve']==unknown
    assert model.scene['materials'][0]['extras']['comment']=='保留'
    assert [part['label'] for part in model.primitives]==['材质 3','同名','材质 3','同名','同名 (2)']
    assert [(part['key'],part['node']) for part in model.primitives]==[
        ('0:0',3),('0:1',3),('0:0',1),('0:1',1),('1:0',4)]
    expected={
        '0:0':dict(vertices=[0,1,2],polygons=[0]),
        '0:1':dict(vertices=[0,1,2],polygons=[1]),
        '1:0':dict(vertices=[3,4,5],polygons=[2]),
    }
    topology=Path(d)/'原拓扑.json'
    model.save_topology(topology,'a'*64)
    assert topology.read_bytes()==json.dumps(dict(modelSha256='a'*64,primitives=expected)).encode()
    np.testing.assert_array_equal(model.worlds()[4][:3,3],[1,10,3])
    np.testing.assert_allclose(model.nodes[3]['local'][:3,:3],
        [[-.28,-1.92,0],[-.96,.56,0],[0,0,1]],rtol=1e-15,atol=1e-15)
    digest=model.uv_digest()
    model.edit([dict(type='vertexPositions',targets=[dict(mesh=0,vertices=[0],positions=[.5,0,0])])])
    assert model.primitives[0]['positions'][0,0]==.5
    assert model.primitives[2]['positions'][0,0]==0.
    assert model.uv_digest()==digest

    # All targets in a step read the same parent/child world snapshot.
    model.nodes[0]['local'][:3,:3]=np.diag([2.,3.,.75])
    before=model.worlds()
    delta=np.eye(4)
    delta[:3,3]=[.6,-.9,.3]
    mesh=model.primitives[0]
    vertices=mesh['positions'][[0,2]].copy()
    direction=np.linalg.solve(before[3],delta@before[3])
    expected=(vertices@direction[:3,:3].T+direction[:3,3]).astype(np.float32).astype(float)
    candidate=dict(matrix=delta.T.ravel().tolist(),
                   targets=[dict(id=0),dict(id=3),dict(mesh=0,vertices=[0,2])])
    model.edit([candidate])
    np.testing.assert_array_equal(mesh['positions'][[0,2]],expected)
    np.testing.assert_allclose(model.worlds()[3][:3,3],before[3][:3,3]+2*delta[:3,3],rtol=1e-15,atol=1e-15)
    assert np.linalg.det(model.nodes[3]['local'][:3,:3])<0 and model.uv_digest()==digest

    # Invalid targets later in a history cannot change earlier vertices or transforms.
    old_local=[item['local'].copy() for item in model.nodes.values()]
    old_positions=mesh['positions'].copy()
    bad=dict(type='vertexPositions',targets=[dict(mesh=0,vertices=[len(old_positions)],positions=[0,0,0])])
    try:
        model.edit([candidate,bad])
    except ValueError as error:
        assert '目标索引' in str(error)
    else:
        raise AssertionError('out-of-range history target was accepted')
    for previous,item in zip(old_local,model.nodes.values()):
        np.testing.assert_array_equal(item['local'],previous)
    np.testing.assert_array_equal(mesh['positions'],old_positions)

    # Seam vertices may have different UVs, but authored aliases must
    # share positions. Face groups may share a polygon ID across triangles.
    points=positions[[0,1,2,0,2,1]]
    points[3,2]=-0.
    texcoords=np.concatenate((uv,uv*.5+.5))
    data=points.tobytes()+texcoords.tobytes()
    aliased=deepcopy(scene)
    aliased['buffers'][0]['byteLength']=len(data)
    aliased['bufferViews'][0]['byteLength']=points.nbytes
    aliased['bufferViews'][1].update(byteOffset=points.nbytes,byteLength=texcoords.nbytes)
    for accessor in aliased['accessors']:
        accessor['count']=len(points)
    aliased['accessors'][0]['extras']={'特殊\t属性':unknown,'arachneVertexGroups':[0,1,2,0,2,1]}
    aliased['meshes'][1]['primitives'][0]['extras']={'arachneFaceGroups':[0,0]}
    aliases=Path(d)/'有接缝的网格.glb'
    write_glb(aliases,aliased,data)
    Model(aliases).save_topology(topology,'b'*64)
    expected={
        '0:0':dict(vertices=[0,1,2,0,2,1],polygons=[0,1]),
        '0:1':dict(vertices=[0,1,2,0,2,1],polygons=[2,3]),
        '1:0':dict(vertices=[6,7,8,6,8,7],polygons=[4,4]),
    }
    assert topology.read_bytes()==json.dumps(dict(modelSha256='b'*64,primitives=expected)).encode()
    standalone=Path(d)/'Rust 拓扑.json'
    def build_native(file,digest=None,out=standalone):
        digest=digest or sha256(file.read_bytes()).hexdigest()
        return subprocess.run([sys.argv[1],'build-topology',file,digest,out],
            capture_output=True,text=True,encoding='utf8')
    source_hash=sha256(aliases.read_bytes()).hexdigest()
    native=build_native(aliases)
    assert native.returncode==0,native.stderr
    assert standalone.read_bytes()==json.dumps(dict(modelSha256=source_hash,primitives=expected)).encode()
    wrong_hash=build_native(aliases,'c'*64)
    assert wrong_hash.returncode and '指纹变化' in wrong_hash.stderr
    assert json.loads(standalone.read_text())['modelSha256']==source_hash

    original=Model(aliases)
    named=deepcopy(aliased)
    named['materials'][1]['name']='镜座'
    named['meshes'][0]['primitives'][0]['material']=1
    named['accessors'][0]['name']='共用顶点'
    delivery_source=Path(d)/'可交付的接缝网格.glb'
    normals=np.tile(np.array([0,1,0],dtype='<f4'),(len(points),1))
    named['meshes'][0]['primitives'][0]['attributes']['NORMAL']=2
    named['bufferViews'].append(dict(buffer=0,byteOffset=len(data),byteLength=normals.nbytes))
    named['accessors'].append(dict(bufferView=2,componentType=5126,count=len(points),type='VEC3',
        name='法线',extras=['custom']))
    write_glb(delivery_source,named,data+normals.tobytes())
    delivery_sha=sha256(delivery_source.read_bytes()).hexdigest()
    for name, ids, keep in [('welded',[0,3],True),('split',[3],False),('diverged',[0,3],True)]:
        command=dict(type='vertexPositions',targets=[dict(mesh=0,vertices=ids,positions=[0,.25,0]*len(ids))])
        if name!='split':
            height=.25 if name=='welded' else .5
            command['targets'].append(dict(mesh=1,vertices=ids,positions=[0,height,0]*len(ids)))
        deliver=Path(d)/(name+'.glb')
        export=deliver.with_suffix('.json')
        export.write_text(json.dumps(dict(
            model={'file':str(delivery_source),'sha256':delivery_sha,'uvSha256':original.uv_digest()},
            modeling={'modelSha256':delivery_sha,'steps':[command]},verifyNativeUV=True,
            revision=4, material='同名',maps={},activeChannels=[],out=str(deliver)
        )),encoding='utf8')
        result=subprocess.run([sys.argv[1],'paint-glb',export],capture_output=True,text=True,encoding='utf8')
        assert result.returncode==0,result.stderr
        model_out=Path(d)/(name+'-source.glb')
        geometry_config=json.loads(export.read_text(encoding='utf8'))
        for key in ('material','maps','activeChannels'):
            del geometry_config[key]
        geometry_config['out']=str(model_out)
        model_config=model_out.with_suffix('.json')
        model_config.write_text(json.dumps(geometry_config),encoding='utf8')
        result=subprocess.run([sys.argv[1],'model-glb',model_config],capture_output=True,text=True,encoding='utf8')
        assert result.returncode==0,result.stderr
        source_export,source_binary=read_glb(model_out.read_bytes())
        scene_export,delivery_binary=read_glb(deliver.read_bytes())
        assert source_binary==delivery_binary
        assert source_export['materials']==named['materials']
        assert {k:v for k,v in source_export.items() if k!='materials'}=={k:v for k,v in scene_export.items() if k!='materials'}
        edited=Model(deliver)
        assert edited.uv_digest()==original.uv_digest()
        assert scene_export['nodes'][3]['mesh']!=scene_export['nodes'][1]['mesh']
        np.testing.assert_array_equal(edited.primitives[2]['positions'],original.primitives[2]['positions'])
        part=edited.primitives[0]
        shared=part['position_accessor']==edited.primitives[1]['position_accessor']
        assert shared==(name=='welded'),(name,shared)
        rebuilt=Path(d)/(name+'-topology.json')
        assert build_native(deliver,out=rebuilt).returncode==0
        topology_out=json.loads(rebuilt.read_text())['primitives']
        mesh_id=scene_export['nodes'][3]['mesh']
        ids_a,ids_b=[topology_out[f'{mesh_id}:{slot}']['vertices'] for slot in (0,1)]
        assert (ids_a==ids_b)==shared
        accessor=scene_export['accessors'][part['position_accessor']]
        attributes=scene_export['meshes'][mesh_id]['primitives'][0]['attributes']
        normal_accessor=scene_export['accessors'][attributes['NORMAL']]
        assert (normal_accessor['name'],normal_accessor['extras'])==('法线',['custom'])
        assert accessor['name']=='共用顶点'
        assert accessor['extras']['特殊\t属性']==unknown
        assert ('arachneVertexGroups' in accessor.get('extras',{}))==keep
        vertices=points.astype(float).copy()
        vertices[ids]=[0,.25,0]
        np.testing.assert_array_equal(part['positions'],vertices)
        np.testing.assert_array_equal(accessor['min'],vertices.min(axis=0))
        np.testing.assert_array_equal(accessor['max'],vertices.max(axis=0))
        normal=np.cross(vertices[1::3]-vertices[::3],vertices[2::3]-vertices[::3])
        normal/=np.linalg.norm(normal,axis=1)[:,None]
        np.testing.assert_array_equal(part['normals'],np.repeat(normal,3,axis=0).astype(np.float32))

    # Publish neither a model nor a partial file if its expected UV changed.
    rejected=Path(d)/'错误 UV.glb'
    wrong=json.loads(export.read_text(encoding='utf8'))
    wrong['model']['uvSha256']='c'*64
    wrong['out']=str(rejected)
    export.write_text(json.dumps(wrong),encoding='utf8')
    result=subprocess.run([sys.argv[1],'paint-glb',export],capture_output=True,text=True,encoding='utf8')
    assert result.returncode and 'UV 与登记指纹不一致' in result.stderr,result.stderr
    assert not rejected.exists()

    for index,(key,value,message) in enumerate([
        ('vertices',[0,1,2,False,2,1],'拓扑标记无效'),
        ('vertices',[0,1,2,1,2,1],'不同位置'),
        ('polygons',[0,2],'拓扑标记无效'),
    ]):
        broken=deepcopy(aliased)
        if key=='vertices':
            broken['accessors'][0]['extras']['arachneVertexGroups']=value
        else:
            broken['meshes'][1]['primitives'][0]['extras']['arachneFaceGroups']=value
        bad_file=Path(d)/f'invalid-groups-{index}.glb'
        write_glb(bad_file,broken,data)
        try:
            Model(bad_file).save_topology(topology,'c'*64)
        except ValueError as error:
            assert message in str(error),error
        else:
            raise AssertionError('invalid groups were accepted')
        native=build_native(bad_file)
        assert native.returncode and message in native.stderr,native.stderr
        assert standalone.read_bytes()==json.dumps(dict(modelSha256=source_hash,primitives=expected)).encode()
    assert topology.read_bytes()==json.dumps(dict(modelSha256='b'*64,primitives=expected)).encode()

cycle=deepcopy(scene)
cycle['nodes'][4]['children']=[0]
invalid(cycle,'循环')
duplicate=deepcopy(scene)
duplicate['scenes'][1]['nodes'].append(3)
invalid(duplicate,'重复节点')
bad_matrix=deepcopy(scene)
bad_matrix['nodes'][0]['scale']=[0,1,1]
invalid(bad_matrix,'物体变换')
too_many=deepcopy(scene)
too_many['accessors'][0]['count']=48_000_000
invalid(too_many,'三角面超过当前上限')
out_of_range=deepcopy(scene)
out_of_range['nodes'][3]['mesh']=12
invalid(out_of_range,'引用超出范围')

deep=deepcopy(scene)
deep['scene']=0
deep['scenes']=[dict(nodes=[0])]
deep['nodes']=[dict(children=[i+1]) for i in range(1400)]+[dict(mesh=1)]
nodes,primitives,roots,fallback,faces=parse(deep)
assert len(nodes)==1401 and nodes[-1][:2]==(1400,1399)
assert roots==[0] and len(primitives)==faces==1
print('native')
`,executable],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for GLB scene parity checks');
  else assert.equal(result,'native');
});

test('registered GLB summary preserves render flags, slot order and texture-set eligibility',async t=>{
  const executable=paintToolsPath();
  if(!existsSync(executable))return t.skip('请先构建 Rust 工作台工具');
  const source={nodes:[{name:'外壳',mesh:0},{name:'Café',mesh:1},{name:'灯光'}],
    meshes:[{primitives:[0,1,2,3].map(material=>({material,attributes:material===3?{}:{TEXCOORD_0:0}}))},{primitives:[1,1].map(material=>({material,attributes:{TEXCOORD_0:0}}))}],
    materials:[{name:'外壳',pbrMetallicRoughness:{baseColorFactor:[.24,.24,.24,1],roughnessFactor:.65,metallicFactor:0}},
      {name:'玻璃',extensions:{KHR_materials_transmission:{}},pbrMetallicRoughness:{baseColorTexture:{index:0}}},
      {name:'标记',extensions:{KHR_materials_unlit:{}}},{name:'无 UV'}]};
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-render-scene-'));
  try{
    const bytes=Buffer.from(JSON.stringify(source)),file=path.join(folder,'model.glb'),digest='a'.repeat(64);
    const padded=Math.ceil(bytes.length/4)*4;
    const glb=Buffer.alloc(padded+32);
    glb.write('glTF');glb.writeUInt32LE(2,4);glb.writeUInt32LE(glb.length,8);
    glb.writeUInt32LE(padded,12);glb.write('JSON',16);
    glb.fill(32,20,20+padded);bytes.copy(glb,20);
    glb.writeUInt32LE(4,20+padded);glb.write('BIN\0',24+padded);
    await writeFile(path.join(folder,'metadata.json'),JSON.stringify({
      source_sha256:digest,uv_before:digest,uv_after:digest,uv_unchanged:true,
      render_visibility:{Café:false,灯光:false,外壳:true}
    }));
    const inspect=(sha=digest)=>spawnSync(executable,['inspect-render-scene',file,sha],{encoding:'utf8',windowsHide:true});
    await writeFile(file,glb);
    const result=inspect();
    assert.equal(result.status,0,result.stderr);
    const summary=JSON.parse(result.stdout);
    assert.equal(summary.sourceSha256,digest);
    assert.deepEqual(summary.visibility,{外壳:true,Café:false});
    assert.deepEqual(summary.materials,['外壳','玻璃','无 UV']);
    assert.deepEqual(summary.transmissionMaterials,['玻璃']);
    assert.deepEqual(Object.keys(summary.textureSlots),['外壳','玻璃']);
    assert.deepEqual(summary.objectSlots,[{nodeIndex:0,name:'外壳',slots:source.materials.map(m=>m.name)},
      {nodeIndex:1,name:'Café',slots:['玻璃']}]);
    assert.deepEqual(summary.textureSlots,{
      外壳:{base:{color:'#868686',roughness:.65,metallic:0},textured:false},
      玻璃:{base:{color:'#ffffff',roughness:1,metallic:1},textured:true}
    });
    assert.match(inspect('b'.repeat(64)).stderr,/原 UV 不一致/);
    await writeFile(file,glb.subarray(0,-1));
    assert.match(inspect().stderr,/GLB 2\.0/);
    glb[20+bytes.length-1]=58;
    await writeFile(file,glb);
    assert.match(inspect().stderr,/GLB 场景描述无效/);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('source material edits preserve projection marks and enforce per-slot channels',()=>{
  const scene={materials:['主材质','外壳','镜片'],transmissionMaterials:[null,'镜片']};
  const projector={center:[0,1,0],normal:[0,0,1],up:[0,1,0],size:.02,depth:15,rotation:-36000};
  const mark={image:'a'.repeat(64),coverage:'b'.repeat(64),surfaceBinding:'original',projector};
  const initial={镜片:{mark,transmission:.45},外壳:{roughness:.4}};
  const edit=(name,patch,records=initial)=>editSourceMaterial(records,'主材质',scene,{name,patch});
  checkSourceMaterials(initial,'主材质',scene);
  const changed=edit('镜片',{color:'#ABCDEF',metallic:0,roughness:.25,transmission:0});
  assert.deepEqual(changed,{镜片:{mark,transmission:0,color:'#ABCDEF',metallic:0,roughness:.25},外壳:{roughness:.4}});
  assert.deepEqual(edit('镜片',{mark:null},changed).镜片,{transmission:0,color:'#ABCDEF',metallic:0,roughness:.25});
  assert.deepEqual(edit('外壳',{roughness:null}),{镜片:initial.镜片});
  assert.equal(initial.镜片.transmission,.45);
  assert.throws(()=>edit('外壳',{transmission:.1}),/没有透射通道/);
  assert.throws(()=>edit('主材质',null),/无法编辑/);
  assert.throws(()=>edit('镜片',{roughness:1.001}),/材质参数无效/);
  assert.throws(()=>edit('镜片',{mark:null,color:'#000000'}),/不支持的属性/);
  assert.throws(()=>checkProjector({...projector,up:projector.normal}),/投影变换无效/);
});

test('Rust glTF inspection and embedding preserve sidecar bindings, alignment and texture bytes',async t=>{
  const executable=paintToolsPath();
  if(!existsSync(executable))return t.skip('请先构建 Rust 工作台工具');
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-gltf-'));
  try{
    const file=name=>path.join(folder,name);
    const input=file('incoming.gltf'),out=file('converted.glb'),config=file('gltf.json');
    const png=Buffer.from([137,80,78,71,13,10,26,10,13]);
    const attachments=[{name:'cafe\u0301 数据.BIN',path:file('attachment-0')},{name:'颜色.png',path:file('attachment-1')}];
    await Promise.all([writeFile(attachments[0].path,Buffer.from([1,2,3])),writeFile(attachments[1].path,png),
      writeFile(config,JSON.stringify({input,out,attachments}))]);
    const source={
      asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],
      meshes:[{primitives:[{attributes:{TEXCOORD_0:0},material:1},{attributes:{TEXCOORD_0:0},material:0}]}],
      materials:[{name:'试片'},{name:' 试片 '}],accessors:[{type:'VEC2'}],
      buffers:[{uri:'./几何/CAF%C3%89%20数据.bin',byteLength:3},{uri:'data:application/gltf-buffer;base64,BAU',byteLength:2}],
      bufferViews:[{buffer:0,byteOffset:1,byteLength:2},{buffer:1,byteLength:2}],
      images:[{uri:'maps/颜色.png'},{uri:'maps/%E9%A2%9C%E8%89%B2.png',mimeType:'image/png'},
        {uri:'data:image/png;base64,'+png.toString('base64')}]
    };
    const bytes=scene=>Buffer.from('\ufeff'+JSON.stringify(scene));
    const names=attachments.map(a=>a.name);
    assert.deepEqual(inspectGltf(bytes(source),names),[['1','试片 · 2'],['0','试片 · 1']]);
    assert.deepEqual(inspectGltf(bytes(source),null),[['1','试片 · 2'],['0','试片 · 1']]);
    assert.throws(()=>inspectGltf(bytes(source),names.slice(0,1)),/缺少 glTF 配套文件：颜色.png/iu);
    assert.throws(()=>inspectGltf(bytes(source),[...names,'CAFÉ 数据.bin']),/重名/u);
    async function run(scene){
      await rm(out,{force:true});
      await writeFile(input,bytes(scene));
      return spawnSync(executable,['gltf-embed',config],{encoding:'utf8'});
    }
    const result=await run(source);assert.equal(result.status,0,result.stderr);
    const saved=await readFile(out),jsonLength=saved.readUInt32LE(12),binary=saved.subarray(28+jsonLength);
    const gltf=JSON.parse(saved.toString('utf8',20,20+jsonLength));
    assert.deepEqual(gltf.buffers,[{byteLength:32}]);
    assert.deepEqual(gltf.bufferViews,[
      {buffer:0,byteOffset:1,byteLength:2},{buffer:0,byteOffset:4,byteLength:2},
      {buffer:0,byteOffset:8,byteLength:9},{buffer:0,byteOffset:20,byteLength:9}
    ]);
    assert.deepEqual(gltf.images,[2,2,3].map(bufferView=>({bufferView,mimeType:'image/png'})));
    assert.deepEqual(binary,Buffer.concat([Buffer.from([1,2,3,0,4,5,0,0]),png,Buffer.alloc(3),png,Buffer.alloc(3)]));
    const files=names.map((name,i)=>({name,size:i?png.length:3}));
    assert.deepEqual(inspectGltf(bytes(source),files),inspectGltf(bytes(source),names));
    assert.throws(()=>inspectGltf(bytes(source),[{...files[0],size:4},files[1]]),/大小与描述不一致/u);
    for(const [mutate,expected,preflight=true] of [
      [m=>{m.bufferViews[1].byteOffset=1;},/引用超出范围/u],
      [m=>{m.bufferViews[0].extensions={EXT_meshopt_compression:{}};},/请先解压/u],
      [m=>{m.buffers[1].byteLength=3;},/大小与描述不一致/u],
      [m=>{m.buffers[1].uri='data:application/gltf-buffer;base64,A';},/内嵌数据格式无效/u],
      [m=>{m.buffers[0].uri='%2e%2e/CAF%C3%89%20数据.bin';},/相对于模型/u],
      [m=>{m.images[1].uri='different/颜色.png';},/不同目录下的同名文件/u],
      [m=>{m.buffers[0].byteLength=4;},/大小与描述不一致/u],
      [m=>{m.images[1].mimeType='image/webp';},/格式与描述不一致/u,false]
    ]){
      const invalid=structuredClone(source);mutate(invalid);
      if(preflight)assert.throws(()=>inspectGltf(bytes(invalid),files),expected);
      const result=await run(invalid);
      assert.notEqual(result.status,0);
      assert.match(result.stderr,expected);
      assert.equal(existsSync(out),false);
    }
    // Supplying both paths explicitly must keep their bytes distinct. A
    // single flat file is still ambiguous (the failure case above).
    const paired=structuredClone(source);
    paired.images[1].uri='different/颜色.png';
    const other={name:'different/颜色.png',path:file('attachment-2')};
    const named=[other,attachments[0],{...attachments[1],name:'maps/颜色.png'}];
    const second=Buffer.from(png);second[8]=88;
    await writeFile(other.path,second);
    await writeFile(config,JSON.stringify({input,out,attachments:named}));
    assert.deepEqual(inspectGltf(bytes(paired),named.map(a=>a.name)),inspectGltf(bytes(source),names));
    const pairResult=await run(paired);
    assert.equal(pairResult.status,0,pairResult.stderr);
    const embedded=await readFile(out);
    const data=embedded.subarray(28+embedded.readUInt32LE(12));
    assert.deepEqual(data.subarray(8,17),png);
    assert.deepEqual(data.subarray(20,29),second);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('UDIM delivery remaps the edited mesh instance and keeps secondary UVs intact',async t=>{
  const executable=paintToolsPath();
  if(!existsSync(executable))return t.skip('请先构建 Rust 工作台工具');
  const {createHash}=await import('node:crypto');
  const {writer,unpack,rows}=await import('../mesh-glb.mjs');
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-udim-export-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=name=>path.join(folder,name);
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0,1]}],nodes:[{mesh:0},{mesh:0,translation:[3,0,0]}],
    materials:[{name:'双瓦片'},{name:'独立材质'}],buffers:[{uri:'mesh.bin'}],bufferViews:[],accessors:[]};
  const mesh=writer(doc,Buffer.alloc(0));
  const POSITION=mesh.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126);
  const TEXCOORD_0=mesh.attribute([1,0,2,0,1,1],'VEC2',5126,{layer:'paint'});
  const TEXCOORD_1=mesh.attribute([0,0,1,0,0,1],'VEC2',5126);
  doc.meshes=[{primitives:[{material:0,attributes:{POSITION,TEXCOORD_0,TEXCOORD_1}},
    {material:1,attributes:{POSITION,TEXCOORD_0:TEXCOORD_1}}]}];
  const config=file('config.json'),input=file('mesh.gltf'),glb=file('mesh.glb'),out=file('delivery.glb');
  await writeFile(file('mesh.bin'),mesh.binary());
  await writeFile(input,JSON.stringify(doc));
  await writeFile(config,JSON.stringify({input,out:glb,attachments:[{name:'mesh.bin',path:file('mesh.bin')}]}));
  execFileSync(executable,['gltf-embed',config]);
  const sha256=createHash('sha256').update(await readFile(glb)).digest('hex');
  await writeFile(config,JSON.stringify({model:{file:glb,sha256,uvSha256:''},revision:1,out,textureSize:512,
    modeling:{modelSha256:sha256,steps:[{type:'vertexPositions',targets:[{mesh:0,vertices:[0],positions:[0,0,.5]}]}]},
    textureLayout:{双瓦片:{tiles:[{number:1001,color:'#ff0000'},{number:1002,color:'#00ffff'}]}}}));
  execFileSync(executable,['model-glb',config]);
  const result=unpack(await readFile(out));
  const {default:sharp}=await import('sharp');
  const {materials,textures,images,bufferViews}=result.doc;
  const texture=textures[materials[0].pbrMetallicRoughness.baseColorTexture.index];
  const view=bufferViews[images[texture.source].bufferView];
  const atlas=result.bin.subarray(view.byteOffset,view.byteOffset+view.byteLength);
  const pixels=await sharp(atlas).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixels.subarray(0,3)],[255,0,0]);
  assert.deepEqual([...pixels.subarray(-3)],[0,255,255]);
  const [edited,original]=result.doc.nodes;
  assert.notEqual(edited.mesh,original.mesh);
  assert.deepEqual(original.translation,[3,0,0]);
  for(const node of [edited,original]){
    const [paint,other]=result.doc.meshes[node.mesh].primitives;
    assert.deepEqual(rows(result,paint.attributes.TEXCOORD_0,'VEC2'),[[.5,0],[1,0],[.5,1]]);
    assert.deepEqual(result.doc.accessors[paint.attributes.TEXCOORD_0].extras,{layer:'paint'});
    assert.equal(paint.attributes.TEXCOORD_1,TEXCOORD_1);
    assert.equal(other.attributes.TEXCOORD_0,TEXCOORD_1);
    assert.equal(rows(result,paint.attributes.POSITION,'VEC3')[0][2],node===edited ? .5 : 0);
  }
});
