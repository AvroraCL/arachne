import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pythonExecutable} from './python-runtime.mjs';
import {projectionIsCurrent} from '../public/paint-surface-state.mjs';
import {encodeStrokeBlock,rebindMigratedPaint,unpackStrokeBlock} from '../stroke-compaction.mjs';
import {freezeOriginalBinding,pinSurfaceInputs,surfaceBindingKey,validateSurfaceBindings} from '../paint-surface-bindings.mjs';

test('Rust mesh picks retain face priority and region masks stop at UV seams',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from tests.python_reference.paint_kernel import paint_face_components_kernel,paint_face_pick_kernel
from tests.python_reference.paint_surface import face_components
from tests.surface_fixtures import surface_from_arrays

pick=paint_face_pick_kernel()
components=paint_face_components_kernel()
if pick is None or components is None:
    print('unbuilt')
    raise SystemExit(0)
triangle=np.array([[0,0,0],[1,0,0],[0,1,0]],np.float32)
faces=np.array([triangle,triangle,triangle,triangle[[0,1,1]],triangle+[0,0,.001]],np.float32)
facing=np.array([1,1,-1,1,1],np.float32)
point=np.array([.5,.5,0],np.float32)
for kind in (np.int32,np.int64):
    ids=np.array([2,3,4,1,0],dtype=kind)
    assert pick(faces,ids,facing[ids],point,.0005)==1
    assert pick(faces,ids[:3],facing[ids[:3]],point,.0005)==-1

# Exercise the indexed hit path on an oblique tessellated surface.
rng=np.random.default_rng(281)
centers=np.stack(np.meshgrid(np.linspace(-2,2,41),np.linspace(-1,1,31)),axis=-1).reshape(-1,2)
triangles3=(np.c_[centers,centers[:,0]*.17+centers[:,1]*.31][:,None,:]
             +np.array([[0,0,0],[.1,0,.017],[0,.066,.02046]])).astype(np.float32)
normal=np.array([-.17,-.31,1.],np.float32)
normal/=np.linalg.norm(normal)
face_normals=np.tile(normal,(len(triangles3),1))
face_normals[::13]*=-1
vertex=triangles3[rng.integers(0,len(triangles3),512)]
probes=vertex.mean(axis=1)+rng.uniform(-.0006,.0006,(512,1)).astype(np.float32)*normal
surface=surface_from_arrays(triangles3,np.ones(len(triangles3),bool),face_normals,np.zeros(len(triangles3),np.int32),
                np.empty((0,3),np.float32),np.empty(0,np.int32),np.empty(0,bool))
with patch('tests.python_reference.paint_surface.paint_face_pick_kernel',return_value=None):
    reference=[surface.hit_face(p,normal) for p in probes]
assert surface.hit_index is not None and any(face is None for face in reference)
assert [surface.hit_face(p,normal) for p in probes]==reference

edges=np.array([[0,1],[1,2],[2,3],[0,3],[4,5],[5,6]],dtype=np.int32)
seams=np.array([0,0,1,1,0,1],dtype=np.uint8)
assert list(components(edges,seams,8))==[2,2,2,3,5,5,6,7]
assert list(components(edges,None,8))==[3,3,3,3,6,6,6,7]
with TemporaryDirectory() as temporary:
    path=Path(temporary)/'edges.npz'
    np.savez(path,faces=edges,seam=seams)
    owners=np.arange(8,dtype=np.int32)
    tiles=np.repeat(triangle[None],8,axis=0)+np.arange(8,dtype=np.float32)[:,None,None]*np.array([2,0,0],np.float32)
    region=surface_from_arrays(tiles,np.ones(8,bool),np.tile([0,0,1.],(8,1)).astype(np.float32),np.zeros(8,np.int32),
                   np.zeros((8,3),np.float32),owners,np.ones(8,bool),protected=owners==7,
                   polygons=np.arange(8),edges_path=path)
    for mode,expected in [('triangle',[0]),('polygon',[0]),('island',[0,1,2]),('mesh',[0,1,2,3])]:
        stroke=dict(hit=[.2,.2,0,0,0,1],region=mode,opacity=.75)
        face_components.cache_clear()
        with patch('tests.python_reference.paint_surface.paint_face_components_kernel',return_value=None):
            old_ids,old_alpha=region._region(stroke)
        face_components.cache_clear()
        ids,alpha=region._region(stroke)
        np.testing.assert_array_equal(ids,expected)
        np.testing.assert_array_equal(ids,old_ids)
        np.testing.assert_array_equal(alpha,old_alpha)
    assert not len(region._region(dict(hit=[14.2,.2,0,0,0,1],region='mesh',opacity=1))[0])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for surface picking checks');
  else assert.equal(result,'native');
});

test('Rust region replay respects historical receivers and preserves mixed spatial brush coverage',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from base64 import b64encode
from gzip import compress
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import numpy as np
from tests.python_reference.paint_kernel import (mask_replay_kernel,spatial_coverage_kernel,spatial_stamp_bounds_kernel,
                          spatial_stamp_falloff_kernels,spatial_stamp_index_kernel)
from tests.python_reference.paint_surface import Surface,face_components
from tests.paint_replay_reference import mask_reference
from tests.surface_fixtures import surface_from_arrays

if any(kernel() is None for kernel in (mask_replay_kernel,spatial_coverage_kernel,spatial_stamp_bounds_kernel,
                                       spatial_stamp_falloff_kernels,spatial_stamp_index_kernel)):
    print('unbuilt')
    raise SystemExit(0)
count=3600
owners=np.arange(count,dtype=np.int32)%3
n=np.tile([0,0,1.],(3,1)).astype(np.float32)
triangle=np.array([[0,0,0],[1,0,0],[0,1,0]],np.float32)
triangles=triangle[None]+np.arange(3,dtype=np.float32)[:,None,None]*np.array([2,0,0],np.float32)
rng=np.random.default_rng(735)
xyz=np.c_[rng.uniform(.02,.4,(count,2)),np.zeros(count)].astype(np.float32)
xyz[:,0]=np.rint(xyz[:,0]*128)/128
xyz[:,0]+=2*owners
allowed=np.arange(count)%5!=0
old_allowed=np.arange(count)%7!=0
def make_surface(path,allowed,owner_type):
    return surface_from_arrays(triangles,np.ones(3,bool),n,np.array([2,2,9]),xyz,owners.astype(owner_type),
                   allowed,polygons=np.array([8,8,8]),protected=np.array([False,False,True]),edges_path=path)
first=dict(region='polygon',hit=[.1,.1,0,0,0,1],opacity=.65,value=.86,surfaceBinding='old')
brush=dict(stamps=[[.18,.17,0,0,0,1,.35],[.24,.23,0,0,0,1,0],[.24,.23,0,0,0,1,.7],
                   [.18,.17,0,0,0,1,1]],radius=.28,hardness=.55,opacity=.64,value=.19)
strokes=[first,brush,dict(region='island',hit=[.2,.2,0,0,0,1],opacity=.43,value=.12),
         dict(region='mesh',hit=[2.12,.2,0,0,0,1],opacity=.21,value=.78,surfaceBinding='old'),
         dict(region='triangle',hit=[4.12,.2,0,0,0,1],opacity=1,value=1)]
block=dict(strokeBlock=b64encode(compress(json.dumps(strokes[2:]).encode())).decode(),count=3)
with TemporaryDirectory() as folder:
    path=Path(folder)/'edges.npz'
    np.savez(path,faces=np.array([[0,1],[1,2]],np.int32),seam=np.array([0,1],np.uint8))
    current=make_surface(path,allowed,np.int32)
    history=make_surface(path,old_allowed,np.int64)
    for surface in (current,history):
        surface.ids.flags.writeable=False
        surface.owner.flags.writeable=False
    source=lambda stroke: history if stroke.get('surfaceBinding')=='old' else current
    selected,_,_=current.mask([first],reference=source)
    np.testing.assert_array_equal(selected,np.flatnonzero(allowed&old_allowed&(owners!=2)))
    for changes in (strokes,[*strokes[:2],block]):
        current.order=None
        with (patch.object(Surface,'mask',mask_reference),
              patch('tests.python_reference.paint_surface.spatial_coverage_kernel',return_value=None),
              patch('tests.python_reference.paint_surface.spatial_stamp_bounds_kernel',return_value=None),
              patch('tests.python_reference.paint_surface.spatial_stamp_falloff_kernels',return_value=None),
              patch('tests.python_reference.paint_surface.spatial_stamp_index_kernel',return_value=None)):
            expected=current.mask(changes,reference=source)
            brush_reference=current._stroke(brush)
        current.order=None
        for actual,reference in zip(current.mask(changes,reference=source),expected):
            np.testing.assert_array_equal(actual,reference)
        ids,values=current._stroke(brush)
        old_ids,old_values=brush_reference
        order,old_order=np.argsort(ids),np.argsort(old_ids)
        np.testing.assert_array_equal(ids[order],old_ids[old_order])
        np.testing.assert_array_equal(values[order],old_values[old_order])
        assert len(brush_reference[0])>500
    face_components.cache_clear()

# Ordinary masks retain all sampled texels. Streamed blocks omit zero-alpha
# entries and combine wide coverage before rounding to stored float32.
surface=object.__new__(Surface)
surface.allowed=np.ones(256,bool)
data=[(np.array([8,1,96],np.int32),np.float64([.23,0,.47])),
      (np.array([8,205,96],np.int32),np.float32([.68,.31,.17])),
      (np.array([0,205,8],np.int32),np.float64([0,.37,.79]))]
surface.stroke=lambda stroke:data[stroke['testIndex']]
operations=[dict(testIndex=i,value=v) for i,v in enumerate((.51314,.30287,.87321))]
packed=dict(strokeBlock=b64encode(compress(json.dumps(operations[1:]).encode())).decode(),count=2)
for authored,has_zero in ((operations,True),([operations[0],packed],False)):
    actual=surface.mask(authored)
    expected=mask_reference(surface,authored)
    for a,b in zip(actual,expected):
        np.testing.assert_array_equal(a,b)
        assert not a.flags.writeable
    assert (0 in actual[0])==has_zero
    retained=actual[2][::2]
    del actual
    np.testing.assert_array_equal(retained,expected[2][::2])

# A tiled atlas has many identical X positions. Tie ordering is stable by
# ID and neither signed zeros nor NaNs change the search windows.
index,query=spatial_stamp_index_kernel()
atlas=np.zeros((4099,3),np.float32)
atlas[:,0]=rng.choice(np.array([-np.inf,-.5,-.0,0.,.1875,.2,.5,np.inf,np.nan],np.float32),len(atlas))
atlas[:,1:]=rng.uniform(-.5,.5,(len(atlas),2))
selection=rng.permutation(len(atlas)).astype(np.int32)[::2].copy()
records=index(atlas,selection)
expected=selection[np.lexsort((selection,atlas[selection,0]))]
np.testing.assert_array_equal(records.astype(np.int32),expected)
x=atlas[expected,0]
for center,radius in ((-.25,.25),(0.,.1875),(.25,.0625),(.01,.23),(np.nan,.25)):
    point=np.array([center,.02,-.07],np.float32)
    lo,hi=np.searchsorted(x,[point[0]-radius,point[0]+radius])
    ids=expected[lo:hi]
    offsets=atlas[ids]-point
    keep=(np.abs(offsets[:,1:])<radius).all(axis=1)
    actual,actual_offsets=query(atlas,records,point,radius)
    np.testing.assert_array_equal(actual,ids[keep])
    np.testing.assert_array_equal(actual_offsets,offsets[keep])

# The depth, radius and facing limits are strict, including one-ULP neighbours.
clip,falloff=spatial_stamp_falloff_kernels()
for radius in (.1,.173,1.):
    r=np.float32(radius)
    edge=np.float32(radius*.43)
    offsets=rng.uniform(-radius*1.05,radius*1.05,(4099,3)).astype(np.float32)
    offsets[:4]=[[r,0,0],[np.nextafter(r,np.float32(0)),0,0],[0,0,0],[0,0,0]]
    depths=rng.uniform(-radius,radius,len(offsets)).astype(np.float32)
    depths[:4]=[0,0,edge,np.nextafter(edge,np.float32(0))]
    query=rng.permutation(len(offsets)).astype(np.int32)
    distance=np.linalg.norm(offsets,axis=1)/radius
    mask=(distance<1)&(np.abs(depths)<radius*.43)
    selected,values=clip(query,offsets,depths,radius)
    np.testing.assert_array_equal(selected,query[mask])
    np.testing.assert_array_equal(values,distance[mask])
    facing=rng.uniform(-1,1,len(selected)).astype(np.float32)
    facing[:2]=[.25,np.nextafter(np.float32(.25),np.float32(1))]
    faces=rng.integers(0,6,len(selected))
    objects=np.array([2,303,2,4,19,2])
    keep=(facing>.25)&(objects[faces]==2)
    for a,b in ((np.int32,np.int64),(np.int64,np.int32)):
        ids,opacity=falloff(selected,faces.astype(a),objects.astype(b),2,values,facing,.47,.37)
        np.testing.assert_array_equal(ids,selected[keep])
        np.testing.assert_array_equal(opacity,np.clip((1-values[keep])/.47,0,1)*.37)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for region replay checks');
  else assert.equal(result,'native');
});

const modeling=distance=>{
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,distance,0,0,1];
  return {version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),
    steps:[{matrix,targets:[{id:0}]}],nativeSteps:[{matrix:[...matrix],targets:[{object:'wing'}]}]};
};
const brush=()=>({stamps:[[0,0,0,0,0,1]]});
test('old strokes, regional masks and decals keep their authored surface when geometry changes',()=>{
  const stroke=brush(),uv={uv:true,stamps:[[.5,.5]]},mask={region:'triangle',hit:[0,0,0,0,0,1]};
  const decal={id:'number',kind:'decal'},layer={kind:'paint',strokes:[stroke,uv],maskStrokes:[mask]};
  const doc={paint:{layers:[layer,decal]}};
  pinSurfaceInputs(doc);
  assert.equal(stroke.surfaceBinding,'original');assert.equal(mask.surfaceBinding,'original');
  assert.equal(decal.surfaceBinding,'original');assert.equal(uv.surfaceBinding,undefined);
  doc.modeling=modeling(1);pinSurfaceInputs(doc);
  assert.equal(stroke.surfaceBinding,'original');
  const added=brush();layer.strokes.push(added);pinSurfaceInputs(doc);
  const key=surfaceBindingKey(doc.modeling);
  assert.equal(added.surfaceBinding,key);
  const retained=doc.paint.surfaceBindings[key];
  assert.notEqual(retained,doc.modeling);
  const sameSurface=brush();layer.strokes.push(sameSurface);pinSurfaceInputs(doc);
  assert.equal(sameSurface.surfaceBinding,key);
  assert.equal(doc.paint.surfaceBindings[key],retained);
  const frozen=structuredClone(doc.paint.surfaceBindings[key]);
  doc.modeling.steps[0].matrix[12]=2;
  assert.deepEqual(doc.paint.surfaceBindings[key],frozen);
});
test('explicit decal repositioning reprojects only that decal and unused snapshots are removed',()=>{
  const decal={id:'number',kind:'decal'},doc={modeling:modeling(1),paint:{layers:[decal]}};
  pinSurfaceInputs(doc);const old=decal.surfaceBinding;
  doc.modeling=modeling(2);pinSurfaceInputs(doc,{reproject:['number']});
  assert.notEqual(decal.surfaceBinding,old);assert.equal(doc.paint.surfaceBindings[old],undefined);
  decal.space='uv';pinSurfaceInputs(doc);
  assert.equal(decal.surfaceBinding,undefined);assert.equal(doc.paint.surfaceBindings,undefined);
});
test('missing, altered or inappropriate surface references fail validation',()=>{
  const doc={modeling:modeling(1),paint:{layers:[{kind:'paint',strokes:[brush()]}]}};
  pinSurfaceInputs(doc);const key=surfaceBindingKey(doc.modeling);
  const invalid=structuredClone(doc.paint);delete invalid.surfaceBindings[key];
  assert.throws(()=>validateSurfaceBindings(invalid),/不存在/);
  const altered=structuredClone(doc.paint);altered.surfaceBindings[key].steps[0].matrix[12]=12;
  assert.throws(()=>validateSurfaceBindings(altered),/绑定|指纹/);
  const uv=structuredClone(doc.paint);uv.layers[0].strokes[0].uv=true;
  assert.throws(()=>validateSurfaceBindings(uv),/不适用/);
});

test('an invalid stored surface reference leaves all planned pin and prune changes unapplied',()=>{
  const old=surfaceBindingKey(modeling(1)),next=modeling(2);
  const doc={modeling:next,paint:{surfaceBindings:{[old]:modeling(1)},layers:[
    {id:'reproject',kind:'decal',surfaceBinding:old},
    {kind:'paint',strokes:[{uv:true,stamps:[[.5,.5]],surfaceBinding:null}]}
  ]}};
  const before=structuredClone(doc);
  assert.throws(()=>pinSurfaceInputs(doc,{reproject:['reproject']}),/不适用/);
  assert.deepEqual(doc,before);
});

test('Rust surface fingerprints preserve field order, Unicode and JavaScript number serialization',()=>{
  const state=modeling(1e-7),layer={kind:'decal'};
  state.nativeSteps[0].targets[0].object='侧盖 ⚙';
  state.description={note:'原模型 🧩',small:1e-8,large:1e21};
  const doc={modeling:state,paint:{layers:[layer]}};
  pinSurfaceInputs(doc);
  const key=layer.surfaceBinding;
  assert.equal(key,surfaceBindingKey(state));
  const {version,...rest}=state;
  doc.paint.surfaceBindings[key]={...rest,version};
  assert.throws(()=>validateSurfaceBindings(doc.paint),/指纹不一致/);
});


test('a retained decal hides its old world-space gizmo until repositioned on current geometry',()=>{
  const layer={id:'number',kind:'decal'},doc={modeling:modeling(1),paint:{layers:[layer]}};
  pinSurfaceInputs(doc);assert.equal(projectionIsCurrent(doc,layer),true);
  const moved=structuredClone(doc);moved.modeling=modeling(2);
  assert.equal(projectionIsCurrent(moved,moved.paint.layers[0]),false);
  pinSurfaceInputs(moved,{reproject:['number']});
  const committed=structuredClone(moved);
  assert.equal(projectionIsCurrent(committed,committed.paint.layers[0]),true);
});

test('replacing a GLB separates old original-space marks and compact brush blocks from new placements',()=>{
  const oldSha='c'.repeat(64),layer={kind:'decal',id:'old'},mark={image:'calibration'};
  const stroke={radius:.12,hardness:1,opacity:1,value:1,stamps:[[0,0,0,0,0,1]],surfaceBinding:'original'};
  const older='d'.repeat(64),other={...stroke,surfaceBinding:older};
  const masks={kind:'paint',maskStrokes:[{...encodeStrokeBlock([stroke,other]),inverted:true}]};
  const secondary={kind:'paint',maskStrokes:[encodeStrokeBlock([stroke])]};
  const doc={paint:{layers:[layer,masks],sourceMaterials:{'cover "A"':{mark}},surfaceBindings:{[older]:null},
    textureSets:{'工件外壳':{layers:[secondary]}}}};
  pinSurfaceInputs(doc);
  freezeOriginalBinding(doc.paint,oldSha);
  const fresh={kind:'decal',id:'new'};doc.paint.layers.push(fresh);
  pinSurfaceInputs(doc);validateSurfaceBindings(doc.paint);
  assert.equal(fresh.surfaceBinding,'original');
  assert.equal(mark.surfaceBinding,oldSha);
  assert.equal(layer.surfaceBinding,oldSha);
  assert.equal(projectionIsCurrent(doc,layer),false);
  assert.equal(masks.maskStrokes[0].inverted,true);
  assert.deepEqual(masks.maskStrokes[0].bindings,[oldSha,older]);
  assert.deepEqual(unpackStrokeBlock(masks.maskStrokes[0],{mask:true,spatial:true}),
    [{...stroke,surfaceBinding:oldSha},other]);
  assert.deepEqual(unpackStrokeBlock(secondary.maskStrokes[0],{mask:true,spatial:true}),
    [{...stroke,surfaceBinding:oldSha}]);
  doc.paint.layers=[fresh];
  delete doc.paint.sourceMaterials;
  pinSurfaceInputs(doc);
  assert.deepEqual(doc.paint.surfaceBindings,{original:null,[oldSha]:null});
  validateSurfaceBindings(doc.paint);
});

test('a corrupt compact stroke leaves all original GLB surface bindings unchanged',()=>{
  const oldSha='c'.repeat(64),block=encodeStrokeBlock([{surfaceBinding:'original',stamps:[[0,0,0,0,0,1]]}]);
  const paint={surfaceBindings:{original:null},sourceMaterials:{cover:{mark:{surfaceBinding:'original'}}},
    layers:[{surfaceBinding:'original',maskStrokes:[block]}],
    textureSets:{Cover:{layers:[{maskStrokes:[{...block,strokeBlock:'broken'}]}]}}};
  const original=structuredClone(paint);
  assert.throws(()=>freezeOriginalBinding(paint,oldSha),/无法读取压实笔触/);
  assert.deepEqual(paint,original);
});

test('legacy migration rekeys all authored projections, including compact masks in secondary texture sets',()=>{
  const before=modeling(1),after={...modeling(1e-7),description:'侧盖 🧩'};
  const old=surfaceBindingKey(before),next=surfaceBindingKey(after);
  const stroke={radius:.12,hardness:1,opacity:1,value:1,stamps:[[0,0,0,0,0,1]],surfaceBinding:old};
  const original={...stroke,surfaceBinding:'original'};
  const mask={...encodeStrokeBlock([stroke,original]),inverted:true};
  const paint={surfaceBindings:{[old]:before,original:null},sourceMaterials:{'侧盖':{mark:{surfaceBinding:old}}},
    layers:[{kind:'decal',surfaceBinding:old}],
    textureSets:{'外壳':{base:{color:'#bed0de'},layers:[{kind:'paint',maskStrokes:[mask]}]}}};
  const saved=structuredClone(paint);
  const rebound=rebindMigratedPaint(paint,{[old]:after,original:null});
  validateSurfaceBindings(rebound);
  assert.deepEqual(rebound.surfaceBindings,{[next]:after,original:null});
  assert.equal(rebound.layers[0].surfaceBinding,next);
  assert.equal(rebound.sourceMaterials['侧盖'].mark.surfaceBinding,next);
  assert.deepEqual(rebound.textureSets['外壳'].base,paint.textureSets['外壳'].base);
  const block=rebound.textureSets['外壳'].layers[0].maskStrokes[0];
  assert.equal(block.inverted,true);
  assert.deepEqual(unpackStrokeBlock(block,{mask:true,spatial:true}),[{...stroke,surfaceBinding:next},original]);
  const invalid=structuredClone(paint);
  invalid.textureSets['外壳'].layers[0].maskStrokes[0].strokeBlock='broken';
  const unmodified=structuredClone(invalid);
  assert.throws(()=>rebindMigratedPaint(invalid,{[old]:after,original:null}),/无法读取压实笔触/);
  assert.deepEqual(invalid,unmodified);
  assert.deepEqual(paint,saved);
});

test('Rust registration caches round-trip original numeric buffers, order and dtype through NumPy',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
import zipfile
import numpy as np
from tests.python_reference.paint_kernel import registration_cache_writer

save=registration_cache_writer()
if save is None:
    print('unbuilt')
    raise SystemExit(0)

xyz=np.arange(144,dtype=np.float32).reshape(6,8,3)/7
fields={
    'owner':np.arange(48,dtype=np.int32).reshape(6,8)-1,
    'xyz':xyz,
    'protection':xyz[:,:,0]>4,
    'depth':np.asfortranarray(xyz[:,:,1].astype('>f8')),
    'oblique':xyz[::-2,::2,0],
    'empty':np.empty((0,3),np.int32),
    'choice':np.array(-1,dtype=np.int16),
}
with TemporaryDirectory() as temporary:
    file=Path(temporary)/'小样 原 UV.npz'
    save(file,**fields)
    with zipfile.ZipFile(file) as archive:
        assert archive.namelist()==[name+'.npy' for name in fields]
        assert archive.testzip() is None
        assert all(entry.compress_type==zipfile.ZIP_DEFLATED for entry in archive.infolist())
    with np.load(file,allow_pickle=False) as archive:
        for name,before in fields.items():
            after=archive[name]
            assert after.shape==before.shape and after.dtype==before.dtype
            assert after.tobytes()==before.tobytes()
        assert archive['depth'].flags.f_contiguous and not archive['depth'].flags.c_contiguous
    try:
        save(Path(temporary)/'missing'/'cache.npz',owner=fields['owner'])
    except ValueError as error:
        assert '写入模型缓存失败' in str(error)
    else:
        raise AssertionError('archive write failure was not reported')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for cache encoding checks');
  else assert.equal(result,'native');
});

test('Rust registration projection keeps hidden blockers, partial coverage and the recorded view frame',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import registration_view_kernel, projector_visibility_kernel

project=registration_view_kernel()
if project is None:
    print('unbuilt')
    raise SystemExit(0)

triangle=np.array([[0,0,0],[.19,0,0],[0,.19,0]])
shift=np.array([.1,-.08,.3])
points=np.array([
    triangle, triangle+[.32,0,0], triangle+[.65,0,0],
    triangle+[0,.35,0], triangle+[.32,.35,0],
    [[.005,.005,.04],[.074,.005,.04],[.005,.074,.04]],
    triangle+[.32,0,.04],
])+shift
valid=np.array([1,1,1,1,1,0,0],bool)
normals=np.array([[0,0,1],[0,0,1],[0,0,1],[0,0,1],[0,1,0.1]],float)
centers=points[valid].astype(np.float32).mean(axis=1)
excluded=np.array([0,0,0,1,0],bool)
angle=.271
directions=[[np.cos(angle),np.sin(angle),0],[-np.sin(angle),np.cos(angle),0],[0,0,1.]]
view=dict(right=directions[0],up=directions[1],dir=directions[2],cam_loc=shift.tolist(),span=1.0)
frame,scores,candidates,partial=project(points,valid,normals,centers,excluded,shift,view,.2)

matrix=np.asarray(directions).T
coord=(centers-shift)@matrix
occluders=(points-shift)@matrix
cosine=normals@directions[2]
ids=np.flatnonzero(~excluded & (cosine>=.2) & (np.abs(coord[:,:2])<=.5).all(axis=1))
visibility=projector_visibility_kernel()
visible=ids[visibility(occluders,coord[ids])]
expected=np.zeros(len(centers),np.uint8)
expected[visible]=1
insets=points[valid][visible]*.7+centers[visible,None,:]*.3
expected_partial=np.zeros_like(expected)
expected_partial[visible]=~visibility(occluders,((insets-shift)@matrix).reshape(-1,3)).reshape(-1,3).all(axis=1)
np.testing.assert_array_equal(candidates,expected)
np.testing.assert_array_equal(partial,expected_partial)
np.testing.assert_array_equal(scores,(cosine*expected).astype(np.float32))
assert visible.tolist()==[0] and partial[0]==1
assert frame['right']==view['right'] and frame['up']==view['up'] and frame['span']==view['span']
np.testing.assert_array_equal(frame['cam_loc'],shift+[0,0,occluders[:,:,2].max()+1.])

farther={**view,'cam_loc':[.1,-.08,2.]}
frame,*empty=project(points,valid & False,normals[:0],centers[:0],excluded[:0],shift,farther,.2)
assert frame==farther and all(len(array)==0 for array in empty)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for registration projection checks');
  else assert.equal(result,'native');
});

test('Rust reads legacy and native caches with exact sampled UVs and rejects damaged payloads',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import numpy as np
from tests.python_reference.paint_kernel import registration_cache_reader,registration_cache_writer

read,write=registration_cache_reader(),registration_cache_writer()
if read is None or write is None:
    print('unbuilt')
    raise SystemExit(0)

def encoded(array,version):
    binary=BytesIO()
    np.lib.format.write_array(binary,array,version=version,allow_pickle=False)
    return binary.getvalue()

with TemporaryDirectory() as temporary:
    root=Path(temporary)
    xyz=np.arange(315,dtype=np.float32).reshape(9,35,1)/7
    data={
        'xyz':np.concatenate((xyz,xyz*-1,xyz*2),axis=2),
        'column_major':np.asfortranarray(np.concatenate((xyz,xyz+5),axis=2).astype('>f4')),
        'owner':np.arange(315,dtype=np.int32).reshape(9,35)-11,
        'protected':(xyz[:,:,0]%7 < 1),
        'empty':np.zeros((0,35,3),dtype=np.float32),
    }
    legacy,native=root/'原 UV 旧版.npz',root/'原 UV 新版.npz'
    np.savez_compressed(legacy,**data)
    write(native,**data)
    for path in (legacy,native):
        for step in (1,2,3,4,16,100):
            actual=read(path,*data,step=step)
            for name,array in data.items():
                expected=array[step//2::step,step//2::step]
                pixels=actual[name]
                assert pixels.shape==expected.shape and pixels.dtype==expected.dtype
                assert pixels.tobytes()==expected.tobytes()
            assert list(read(path,'owner'))==['owner']

    versioned=root/'版本.npz'
    with ZipFile(versioned,'w') as package:
        package.writestr('v2.npy',encoded(np.array(True),(2,0)))
        package.writestr('v3.npy',encoded(np.array(-5,dtype='>i2'),(3,0)))
        package.writestr('damaged.npy',encoded(data['xyz'],(1,0))[:-1])
    scalar=read(versioned,'v2','v3')
    assert scalar['v2'].shape==() and scalar['v2'].item() is True
    assert scalar['v3'].shape==() and scalar['v3'].dtype.str=='>i2' and scalar['v3'].item()==-5
    for path,key,options in ((versioned,'damaged',{}),(versioned,'absent',{}),(legacy,'owner',dict(atlas=True))):
        try:
            read(path,key,**options)
        except ValueError as error:
            assert '无法读取模型缓存' in str(error)
        else:
            raise AssertionError('invalid archive or array was accepted')

    crc=root/'checksum.npz'
    payload=bytes(range(31,62))
    with ZipFile(crc,'w') as package:
        package.writestr('owner.npy',encoded(np.frombuffer(payload,dtype=np.uint8),(1,0)))
    crc.write_bytes(crc.read_bytes().replace(payload,payload[::-1],1))
    try:
        read(crc,'owner')
    except ValueError as error:
        assert 'checksum' in str(error).lower()
    else:
        raise AssertionError('corruption with unchanged payload length was accepted')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for cache decoding checks');
  else assert.equal(result,'native');
});

test('Rust surface assembly preserves mirrored winding, authored normals and polygon numbering',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from types import SimpleNamespace
import sys
import numpy as np
from tests.python_reference.model_glb import normalize
from tests.python_reference.model_surface import surface
from tests.python_reference.paint_kernel import registration_surface_kernel

if registration_surface_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(814)
worlds={2:np.eye(4),9:np.eye(4),16:np.eye(4)}
worlds[2][:3]=[[1.8,.37,-.03,1.4],[.24,.69,.25,-.2],[.13,-.57,.63,3.1]]
worlds[9][:3]=[[-.15,2.,.1,1],[.83,.2,.4,2],[.02,.15,-1.2,-3]]
worlds[9][:3,1]*=-1
assert np.linalg.det(worlds[9][:3,:3])<0
positions=rng.normal(size=(192,3))
indices=np.arange(192,dtype=np.uint16).reshape(-1,3)
indices[-1]=indices[-1,0]
authored=normalize(rng.normal(size=positions.shape)).astype(np.float32)
authored[7]=0
coords=rng.uniform(-.2,1.2,(len(positions),2)).astype(np.float32)
coords[:3]=[[-0.,0.],[1.,1.],[0.,1.]]
parts=[
    dict(node=2,label='机身',positions=positions,indices=indices,normals=authored,uv=coords),
    dict(node=9,label='侧盖',positions=positions,indices=indices[::-1,::-1],normals=authored,uv=coords),
    dict(node=9,label='侧盖',positions=positions[::-1],indices=indices,normals=None,uv=None),
    dict(node=16,label='边框',positions=positions,indices=indices[:2],normals=None,uv=coords),
]
nodes={2:{'name':'壳体'},9:{'name':'侧盖'},16:{'name':'底板'}}
model=SimpleNamespace(worlds=lambda:worlds,primitives=parts,nodes=nodes)
actual=surface(model)
expected=[[] for _ in range(7)]
offsets={}
for part in parts:
    key,faces=part['node'],part['indices']
    basis=worlds[key][:3,:3]
    def paint(values):
        return values[..., [0,2,1]] * [1,-1,1]
    points=paint((part['positions']@basis.T+worlds[key][:3,3])[faces])
    normals=normalize(np.cross(points[:,1]-points[:,0],points[:,2]-points[:,0]))
    if np.linalg.det(basis)<0:
        normals=-normals
    shade=(np.repeat(normals[:,None,:],3,axis=1) if part['normals'] is None else
           normalize(paint(part['normals']@np.linalg.inv(basis)))[faces])
    uv=(np.full((len(faces),3,2),-1.) if part['uv'] is None else
        part['uv'][faces].astype(float)*[1,-1]+[0,1])
    offset=offsets.get(key,0)
    offsets[key]=offset+len(faces)
    payload=(points,shade,normals,uv,np.full(len(faces),key,dtype=np.int32),
             np.arange(offset,offset+len(faces),dtype=np.int32),np.repeat(part['label'],len(faces)))
    for result,value in zip(expected,payload):
        result.append(value)
labels=np.array(list(actual.material_ids))[actual.materials]
for i,(result,blocks) in enumerate(zip((*actual[:6],labels),expected)):
    value=np.concatenate(blocks)
    assert result.dtype==value.dtype
    if i<3:
        np.testing.assert_allclose(result,value,rtol=2e-14,atol=3e-15)
    else:
        np.testing.assert_array_equal(result,value)
for a,b in zip(surface(model,frames_only=True),actual[:2]):
    np.testing.assert_array_equal(a,b)

# Keep object, material and box exclusions in original face order.
from tests.python_reference.projection_scope import protected_faces
point=actual.points[len(indices),0]
settings=dict(registered_objects=['侧盖','底板'],projection_exclude_objects=['底板'],
              projection_exclude_materials=['机身'],
              projection_exclude_regions=[dict(objects=['侧盖'],min=point.tolist(),max=point.tolist()),
                                          dict(objects=[],min=[-1,-1,0.1],max=[1,1,.3])])
names=np.array([nodes[key]['name'] for key in actual.objects])
expected_protected=np.isin(labels,settings['projection_exclude_materials']) | np.isin(names,settings['projection_exclude_objects'])
face_min=actual.points.min(axis=1)
face_max=actual.points.max(axis=1)
for region in settings['projection_exclude_regions']:
    matching=np.isin(names,region['objects']) if region['objects'] else True
    overlap=((face_max>=region['min']) & (face_min<=region['max'])).all(axis=1)
    expected_protected |= matching & overlap
object_names, object_ids=np.unique(names,return_inverse=True)
material_names, material_ids=np.unique(labels,return_inverse=True)
np.testing.assert_array_equal(protected_faces(settings,actual.points,object_names.tolist(),object_ids,
                                             material_names.tolist(),material_ids),expected_protected)
for restricted in ({**settings,'registered_objects':None},settings):
    scoped=surface(model,settings=restricted)
    keep=np.isin(names,restricted['registered_objects']) if restricted['registered_objects'] is not None else np.ones(len(names),bool)
    np.testing.assert_array_equal(scoped.polygons,actual.polygons[keep])
    np.testing.assert_array_equal(np.array(list(scoped.material_ids))[scoped.materials],labels[keep])
    np.testing.assert_array_equal(scoped.protected,expected_protected[keep])
    bounded=((scoped.uv>=0)&(scoped.uv<=1)).all(axis=(1,2))
    np.testing.assert_array_equal(scoped.valid,bounded)
    np.testing.assert_array_equal(scoped.centers,scoped.points.astype(np.float32).mean(axis=1))
    uv_sides=scoped.uv[:,1:]-scoped.uv[:,:1]
    eligible=bounded & (abs(uv_sides[:,0,0]*uv_sides[:,1,1]-uv_sides[:,0,1]*uv_sides[:,1,0])>1e-12)
    eligible &= np.linalg.norm(scoped.normals,axis=1)>.5
    assert scoped.eligible_materials == list(dict.fromkeys(labels[keep][eligible]))

triangle=np.array([[0,0,0],[1,0,0],[0,1,0]],float)
ordinary=dict(node=16,positions=triangle,indices=np.array([[0,1,2]],np.uint32),
              normals=None,uv=triangle[:,:2])
model.primitives=[
    dict(ordinary,label='迟出现',uv=np.array([[0,0],[.5,.5],[1,1]])),
    dict(ordinary,label='几何退化',indices=np.array([[0,0,0]],np.uint32)),
    dict(ordinary,label='超边界',uv=triangle[:,:2]+.01),
    dict(ordinary,label='先可用'),
    dict(ordinary,label='迟出现'),
]
classification=surface(model)
assert classification.valid.tolist()==[True,True,False,True,True]
assert classification.eligible_materials==['先可用','迟出现']

invalid=dict(parts[0],indices=np.array([[0,1,len(positions)]],np.uint32))
model.primitives=[invalid]
try:
    surface(model)
except ValueError as error:
    assert '索引超出' in str(error)
else:
    raise AssertionError('out-of-bounds vertex was accepted')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for surface assembly checks');
  else assert.equal(result,'native');
});
