import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pythonExecutable} from './python-runtime.mjs';

test('Rust material stack resolves solo folders, disabled masks and transitive paint anchors',()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',`
from tests.python_reference.paint_kernel import material_stack_kernel

plan=material_stack_kernel()
assert plan is not None

def layer(id,kind='fill',parentId=None,**overrides):
    return dict(id=id,kind=kind,parentId=parentId,
                **(dict(visible=True,opacity=1,channels={'color':True,'roughness':True},
                        channelOpacity={'color':.42,'roughness':0})|overrides))

def anchor(source,channel='coverage',enabled=True,opacity=1):
    return dict(kind='anchor',source=source,channel=channel,enabled=enabled,opacity=opacity)

layers=[
    layer('hidden','group',visible=False),
    layer('plain','group','hidden'),
    layer('undercoat','paint','plain'),
    layer('wear','paint','plain',maskEffects=[anchor('undercoat','luminance')]),
    layer('gloss','fill','plain',maskEffects=[
        anchor('wear','luminance'),anchor('wear'),anchor('undercoat',enabled=False),
        dict(kind='invert',enabled=True,opacity=.6),anchor('undercoat',opacity=0),
    ],maskEnabled=False,visible=False),
    layer('child','group','plain',opacity=.5),
    layer('empty','fill','child',channels={'color':False,'ao':True},channelOpacity={'ao':0}),
    layer('topcoat','fill','child',channels={'color':False,'roughness':True},channelOpacity={'roughness':.63}),
    layer('outside'),
    layer('source','paint',visible=False),
    layer('overlay',maskEffects=[anchor('source')]),
    layer('zero','group',opacity=0),
    layer('belowZero','fill','zero'),
]

def by_id(result):
    keys=('action','scope','mask','effects','channels','anchors')
    return {layer['id']:dict(zip(keys,row)) for layer,row in zip(layers,result)}

normal=by_id(plan(layers))
assert [key for key,row in normal.items() if row['action']=='draw']==['outside','overlay']
assert normal['source']['anchors']==('coverage',) and normal['source']['action']=='skip'
assert normal['gloss']['effects']==[] and not normal['gloss']['mask']
assert normal['belowZero']['action']=='skip'

solo=by_id(plan(layers,isolated='plain'))
assert [key for key,row in solo.items() if row['action']!='skip']==['plain','undercoat','wear','child','topcoat']
assert solo['plain']['action']=='group' and solo['plain']['scope']==-1
assert solo['undercoat']['scope']==1
assert solo['topcoat']['scope']==5 and solo['topcoat']['channels']=={'roughness':.63}
assert solo['undercoat']['anchors']==('luminance',)

inspected=by_id(plan(layers,inspect='gloss'))
assert [key for key,row in inspected.items() if row['action']!='skip']==['undercoat','wear','gloss']
assert inspected['gloss']['action']=='inspect' and inspected['gloss']['mask']
assert inspected['gloss']['effects']==[layers[4]['maskEffects'][i] for i in (0,1,3)]
assert inspected['wear']['action']=='anchor' and inspected['wear']['anchors']==('coverage','luminance')
assert inspected['wear']['channels']=={'color':.42}
assert inspected['undercoat']['action']=='anchor' and inspected['undercoat']['anchors']==('luminance',)

group=by_id(plan(layers,inspect='hidden'))
assert group['hidden']['action']=='inspectGroup'
assert all(row['action']=='skip' for key,row in group.items() if key!='hidden')
assert by_id(plan(layers,inspect='empty'))['empty']['action']=='inspect'
assert plan([])==[]

# Soloing a child that reads the backdrop must never include younger
# siblings or apply the outer folder's coverage to the selected child.
compare=dict(kind='compare',enabled=True,opacity=1)
layers=[
    layer('outer','group',opacity=.25),
    layer('blue','fill','outer'),
    layer('red','fill','outer',maskEffects=[compare]),
    layer('green','fill','outer'),
    layer('inner','group','outer',maskEffects=[compare]),
    layer('child','fill','inner'),
    layer('later','fill','outer'),
]
def soloed(target,expected):
    rows=by_id(plan(layers,isolated=target))
    assert [key for key,row in rows.items() if row['action']!='skip']==expected
    assert rows[target]['scope']==-1
    return rows

soloed('red',['outer','blue','red'])
assert soloed('inner',['outer','blue','red','green','inner','child'])['child']['scope']==4
layers[2]['maskEffects']=[dict(kind='microRelief',enabled=True,opacity=1)]
soloed('red',['outer','blue','red'])
assert by_id(plan(layers,inspect='red'))['blue']['action']=='draw'
layers[2]['maskEffects']=[compare]
layers[2]['maskEnabled']=False
soloed('red',['red'])
assert by_id(plan(layers,inspect='red'))['blue']['action']=='draw'
layers[2].update(maskEnabled=True,maskEffects=[dict(compare,opacity=0)])
soloed('red',['red'])
layers[2]['channelBlend']={'roughness':'passthrough','alpha':'passthrough'}
soloed('red',['red'])
layers[2]['channelOpacity']['roughness']=.5
soloed('red',['outer','blue','red'])
layers[2].update(channelBlend={},blend='passthrough')
soloed('red',['outer','blue','red'])
`],{cwd:new URL('..',import.meta.url)});
});

test('Rust mask stacks match the legacy coverage for bitmap, anchors, generators and protected texels',()=>{
  const script=`
import numpy as np
from tests.python_reference.paint_kernel import material_mask_stack_kernel
from tests.material_mask_reference import mask_coverage

class Surface:
    pass
rng=np.random.default_rng(313)
surface=Surface()
n=256**2
surface.low=np.array([0,0,0],np.float32)
surface.high=np.array([1,1,1],np.float32)
surface.xyz=rng.random((n,3),dtype=np.float32)
surface.xyz[1,0]=-1e-10
surface.normals=np.array([[0,0,1],[0,1,0]],np.float32)
surface.target_triangles=np.array([[[0,0,0],[1,0,0],[0,0,1]],[[0,0,0],[0,0,1],[0,1,0]]],np.float32)
surface.crease_angles=np.array([[0,90,-30],[50,0,-90]],np.float32)
surface.owner=rng.integers(0,2,n,dtype=np.int32)
surface.allowed=np.arange(n)%5!=0
compiled=material_mask_stack_kernel()(surface)
source=('undercoat','luminance')
anchors={source:rng.random(n-1,dtype=np.float32)}
ids=np.arange(1,n,3)
strokes=(ids[::4].astype(np.int32),rng.random(len(ids[::4]),dtype=np.float32),rng.random(len(ids[::4]),dtype=np.float32))
u=rng.random((len(ids),2),dtype=np.float32)[:,1]
v=rng.random(len(ids))[::-1]
effects=[
    dict(kind='height',axis='-x',center=.6,feather=.45,blend='max',opacity=.8),
    dict(kind='edgeWear',edge='both',angle=20,width=17,softness=.54,blend='add',opacity=.6),
    dict(kind='surfaceNoise',scale=19,threshold=.48,softness=.39,seed=7,blend='subtract',opacity=.4),
    dict(kind='levels',black=.06,white=.94,gamma=.73,blend='min',opacity=.8),
    dict(kind='facing',axis='z',center=.6,feather=.45,blend='multiply',opacity=.26),
    dict(kind='anchor',source=source[0],channel=source[1],blend='max',opacity=.7),
    dict(kind='invert',blend='replace',opacity=.11),
]
bitmap=rng.integers(0,256,(57,29),dtype=np.uint8)
for image in (None,bitmap,bitmap[::-2,::2]):
    for after in (False,True):
        for tiles in ({},anchors):
            for stack in ([],effects):
                with np.errstate(invalid='ignore'):
                    reference=mask_coverage((image,strokes,.63,stack,after,bool(stack)),
                        surface,ids,u,v,lambda _,q:tiles[source][q-1] if source in tiles else 0.)
                mask=compiled.compile(image,strokes,.63,stack,after)
                actual=mask(ids,u,v,tiles,1)
                np.testing.assert_array_equal(actual,reference)
                assert actual.dtype==reference.dtype
                assert mask(ids[:0],u[:0],v[:0],tiles,1).size==0
                if stack: assert not actual[~surface.allowed[ids]].any()
assert compiled.cached_generators==2
again=compiled.compile(None,None,1,[{**effects[2],'opacity':.31,'blend':'max'}],False)
again(ids[:10],u[:10],v[:10],{},1)
assert compiled.cached_generators==2
`;
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',script],{cwd:new URL('..',import.meta.url)});
});

test('mask blending interpolates in grayscale and post-effect paint cannot reveal protected texels',()=>{
  const script=`
from types import SimpleNamespace
from unittest.mock import patch
from tests.material_mask_reference import blend_mask_value, mask_effects, mask_coverage, mask_strokes
from tests.material_mask_kernel_reference import material_mask_blend_kernel,material_mask_geometry_kernel,material_mask_levels_kernel,material_mask_strokes_kernel
from tests.paint_mask_generators_reference import smooth
import json
import numpy as np

surface = SimpleNamespace(allowed=np.array([True, True, False]),
                          low=[0,0,0], high=[1,1,1],
                          xyz=np.array([[0,0,1],[0,0,1],[0,0,1]]))
ids = np.arange(3)
def rounded(result): return result.round(3).astype(float).tolist()
curves = {}
for mode in ('replace','multiply','add','subtract','max','min'):
    result = mask_effects(np.array([.8,.4,.25]), [
        dict(kind='invert', opacity=.5, blend=mode)
    ], False, surface, ids)
    curves[mode] = rounded(result)
height = dict(kind='height', opacity=1, axis='z', center=.5, feather=.1, blend='replace')
strokes = (np.array([0,2]), np.array([1.,1.]), np.array([0.,1.]))
uv = np.zeros(3)
before = mask_coverage((None,strokes,.5,[height],False,True),surface,ids,uv,uv)
after = mask_coverage((None,strokes,.5,[height],True,True),surface,ids,uv,uv)

replay=material_mask_strokes_kernel()
if replay is not None:
    rng=np.random.default_rng(122)
    ids=np.sort(rng.integers(17,4430,3709,dtype=np.int32))
    weights=rng.random((2,len(ids)),dtype=np.float32)
    stroke_mask=(ids,*weights)
    queries=np.sort(rng.integers(-16,5001,7730,dtype=np.int64))
    for query_dtype in (np.int32,np.int64):
        for coverage_dtype in (np.float32,np.float64):
            for sample_ids in (queries,queries[:11],queries[-7:],queries[:0],queries[::2]):
                sample_ids=np.ascontiguousarray(sample_ids,dtype=query_dtype)
                original=rng.random(len(sample_ids)).astype(coverage_dtype)
                with patch('tests.material_mask_reference.material_mask_strokes_kernel',return_value=None):
                    reference=mask_strokes(original.copy(),stroke_mask,sample_ids)
                actual=original.copy()
                assert replay(actual,stroke_mask,sample_ids)
                np.testing.assert_array_equal(actual,reference)
    # A bitmap mask keeps its f64 coverage while the premultiplied strokes
    # are f32, including when an effect runs before or after the stroke.
    image=np.array([[80,230],[148,210]],np.uint8)
    sparse=(np.array([0,2],np.int32),np.array([.721,.62],np.float32),np.array([.32,.07],np.float32))
    tile=np.arange(3)
    for late in (False,True):
        args=((image,sparse,.5,[height],late,True),surface,tile,uv,uv)
        with patch('tests.material_mask_reference.material_mask_strokes_kernel',return_value=None):
            reference=mask_coverage(*args)
        np.testing.assert_array_equal(mask_coverage(*args),reference)

native=material_mask_blend_kernel()
if native is not None:
    rng=np.random.default_rng(931)
    modes=('replace','multiply','add','subtract','max','min')
    for before_dtype in (np.float32,np.float64):
        a=rng.random(1610).astype(before_dtype)[::-2]
        for value_dtype in (np.float32,np.float64):
            b=rng.random(1610).astype(value_dtype)[1::2]
            for value in (None,b,b[:1],value_dtype(.83),.2867536742):
                source=1-a if value is None else value
                for opacity in (0.,.45397123,1.):
                    for mode in modes:
                        expected=a*(1-opacity)+blend_mask_value(a,source,mode)*opacity
                        actual=native(a,value,mode,opacity)
                        assert actual.dtype==expected.dtype
                        np.testing.assert_array_equal(actual,expected,err_msg=(before_dtype,value_dtype,mode,opacity))

    for temp in (np.float32,np.float64):
        left=np.array([-0.,0.,np.nan,np.inf,-np.inf,.3],dtype=temp)
        right=np.array([0.,-0.,.4,np.inf,np.inf,np.nan],dtype=temp)
        surface.allowed=np.ones(len(left),dtype=bool)
        for mode in modes:
            effect=dict(kind='anchor',opacity=.4,blend=mode)
            args=([effect],True,surface,np.arange(len(left)),lambda *_:right)
            with np.errstate(invalid='ignore'):
                with patch('tests.material_mask_reference.material_mask_blend_kernel',return_value=None):
                    reference=mask_effects(left.copy(),*args)
                actual=mask_effects(left.copy(),*args)
            np.testing.assert_array_equal(actual,reference,err_msg=mode)
            np.testing.assert_array_equal(np.signbit(actual[actual==0]),np.signbit(reference[reference==0]),
                                          err_msg=mode)

levels=material_mask_levels_kernel()
geometry=material_mask_geometry_kernel()
if levels is not None and geometry is not None:
    # Regression: the second sample is rounded down by vector pow on AVX-512.
    boundary=np.array([.7749910,.7749911],np.float32)
    np.testing.assert_array_equal(np.rint(levels(boundary,.15,.85-.15,10.)*65535),[21097,21098])
    rng=np.random.default_rng(81)
    for dtype in (np.float32,np.float64):
        cutoffs=np.array([0.,.15,.85,1.],dtype=dtype)
        values=np.r_[cutoffs,np.nextafter(cutoffs,-np.inf),np.nextafter(cutoffs,np.inf),
                     rng.uniform(-.2,1.2,8193).astype(dtype)][::-1]
        for gamma in (0.1,.35,.5,.73,1.,1.35,2.,2.4,5.):
            span,power=.85-.15,1/gamma
            linear=np.clip((values-.15)/span,0,1)
            # Keep the exact fast paths. For other powers use dtype-sized
            # scalars: vector pow can move a value across a 16-bit midpoint.
            if power in (.5,1.,2.):
                reference=linear**power
            else:
                exponent=dtype(power)
                reference=np.fromiter((v**exponent for v in linear),dtype,count=len(linear))
            actual=levels(values,.15,span,power)
            assert actual.dtype==reference.dtype
            np.testing.assert_array_equal(actual,reference,err_msg=(dtype,gamma))
    points=rng.uniform(-1,1,(4400,6)).astype(np.float32)[:,::-2]
    normals=rng.uniform(-1,1,(17,6)).astype(np.float32)[::-1,::2]
    ids=rng.permutation(len(points))[::-2]
    for dtype in (np.int32,np.int64):
        owners=rng.integers(len(normals),size=len(points),dtype=dtype)
        for axis in (0,1,2):
            for reverse in (False,True):
                for source,lookup in ((points,None),(normals,owners)):
                    low,high=map(np.float32,(-.4,.8))
                    span=high-low
                    field=(source[ids,axis]-low)/span if lookup is None else (source[lookup[ids],axis]+1)*.5
                    if reverse:
                        field=1-field
                    reference=smooth((field-.47)/.39+.5)
                    actual=geometry(source,lookup,ids,axis,reverse,low,span,.47,.39)
                    np.testing.assert_array_equal(actual,reference,err_msg=(dtype,axis,reverse))
print(json.dumps(dict(curves=curves,before=rounded(before),after=rounded(after))))
`;
  const result=JSON.parse(execFileSync(pythonExecutable(),['-B','-X','utf8','-c',script],
    {cwd:new URL('..',import.meta.url),encoding:'utf8'}));
  assert.deepEqual(result,{
    curves:{replace:[.5,.5,.25],multiply:[.48,.32,.25],add:[.9,.7,.25],
      subtract:[.7,.2,.25],max:[.8,.5,.25],min:[.5,.4,.25]},
    before:[1,1,0],after:[0,1,0]
  });
});

test('native anchor coverage and luminance use the composited stroke weight and straight linear color',t=>{
  const py=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import material_layer_mix_kernel

mix=material_layer_mix_kernel()
if mix is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(47)
count=70811
alpha=rng.random(count,dtype=np.float32)
alpha[::17]=0
indices=np.arange(2,count*2+2,2,dtype=np.int32)
mask=rng.random(count)
mask[::19]=0
layer_opacity=.73
channel_opacity=.61
target=rng.random((count*2+4,14),dtype=np.float32)
for channels in (1,3):
    premult=rng.random((count,channels),dtype=np.float32)*alpha[:,None]
    expected=np.divide(premult,alpha[:,None],out=np.zeros_like(premult),where=alpha[:,None]>0)
    column=slice(0,3) if channels==3 else 4
    weight=(layer_opacity*mask)*channel_opacity*alpha
    ink=premult if channels==3 else premult[:,0]
    inputs=[(column,ink,'normal',channel_opacity,alpha,None,None,True,False)]
    flags=np.zeros(len(target),bool)
    flags[indices[weight>0]]=True
    edited=target.copy()
    if channels==3:
        edited[indices,column]=target[indices,column]*(1-weight[:,None])+expected*weight[:,None]
    else:
        edited[indices,column]=target[indices,column]*(1-weight)+expected[:,0]*weight
    references=((),) if channels==1 else ((),('coverage',),('luminance',),('coverage','luminance'))
    for requested in references:
        for input_only in ((False,True) if requested else (False,)):
            actual=target.copy()
            written=np.zeros(len(actual),bool)
            tiles=mix(actual,written,indices,mask,layer_opacity,None,False,inputs,
                      strokes=True,input_only=input_only,requested=requested)
            np.testing.assert_array_equal(actual,target if input_only else edited)
            np.testing.assert_array_equal(written,np.zeros(len(target),bool) if input_only else flags)
            assert tiles.keys()==set(requested)
            for name,tile in tiles.items():
                out=np.zeros(len(tile),np.float32)
                out[indices]=weight if name=='coverage' else weight*(expected@[.2126,.7152,.0722])
                np.testing.assert_array_equal(tile,out)
    invalid=indices.copy()
    invalid[-1]=-1
    untouched=target.copy()
    written=np.zeros(len(target),bool)
    try:
        mix(untouched,written,invalid,mask,layer_opacity,None,False,inputs,strokes=True)
    except ValueError:
        np.testing.assert_array_equal(untouched,target)
        assert not written.any()
    else:
        raise AssertionError('invalid sparse index was accepted')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(py==='unbuilt')t.skip('build the native paint kernel for anchor sampling checks');
  else assert.equal(py,'native');
});

test('Rust material groups preserve nested coverage, late mask inputs and fresh tile flags',t=>{
  const py=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import material_group_workspace_kernel

create=material_group_workspace_kernel()
if create is None:
    print('unbuilt')
    raise SystemExit(0)
workspace=create()
rng=np.random.default_rng(91)
rows=3511
pixels=rng.random((rows,14),dtype=np.float32)
inner=rng.random((rows,14),dtype=np.float32)
outer=rng.random((rows,14),dtype=np.float32)
pixels[1,0],inner[1,0]=np.nan,np.nan
pixels[2],inner[2]=inner[2],inner[2]
pixels[3,0],inner[3,0]=-0.,0.
child=(np.arange(rows)%17==0)
parent=(np.arange(rows)%199==0)
grand=(np.arange(rows)%211==0)
root_scope=np.empty(0,np.uintp)
outer_scope=np.array([3],np.uintp)
inner_scope=np.array([3,8],np.uintp)

def legacy(target,backdrop,coverage,kids,roots,opacity,generated):
    amount=opacity*coverage
    if generated:
        kids |= np.any(target!=backdrop,axis=1)
    target[:] = backdrop + (target-backdrop)*amount[:,None]
    roots |= kids & (amount>0)

for dtype,other in ((np.float32,np.float64),(np.float64,np.float32)):
    a,b=(rng.random(rows).astype(kind) for kind in (dtype,other))
    a[::4]=0
    b[::7]=0
    a[1]=np.nan
    for opacity in (0.,.3910184,1.):
        for generated in (True,False):
            root=grand.copy()
            target=outer.copy()
            calls=[]
            def load(group):
                calls.append(group)
                return (a,opacity,generated) if group==8 else (b,opacity,not generated)
            level_one=workspace.move(target,root,outer_scope,load)
            assert not level_one.any()
            level_one[:]=parent
            target[:]=inner
            level_two=workspace.move(target,root,inner_scope,load)
            assert not level_two.any() and not calls
            level_two[:]=child
            target[:]=pixels

            warm,expected_mid,expected_root,expected=(child.copy(),parent.copy(),grand.copy(),pixels.copy())
            legacy(expected,inner,a,warm,expected_mid,opacity,generated)
            level_one=workspace.move(target,root,outer_scope,load)
            assert calls==[8]
            np.testing.assert_array_equal(level_one,expected_mid)
            np.testing.assert_array_equal(root,grand)
            np.testing.assert_array_equal(target,expected)
            legacy(expected,outer,b,expected_mid,expected_root,opacity,not generated)
            assert workspace.move(target,root,root_scope,load) is root
            assert calls==[8,3]
            np.testing.assert_array_equal(target,expected)
            np.testing.assert_array_equal(np.signbit(target[target==0]),np.signbit(expected[expected==0]))
            np.testing.assert_array_equal(root,expected_root)

# The same storage can seed a smaller, unrelated tile in the next iteration.
target=np.empty((rows,14),np.float32)
base=np.linspace(0,1,14,dtype=np.float32)
workspace.seed(target,base)
np.testing.assert_array_equal(target,np.broadcast_to(base,target.shape))
short=target[:5]
root=np.zeros(5,bool)
assert not workspace.move(short,root,inner_scope,load).any()
closures=[]
def late_mask(group):
    closures.append(group)
    return np.zeros(5,np.float32),1.,False
workspace.move(short,root,root_scope,late_mask)
assert closures==[8,3] and not root.any()
np.testing.assert_array_equal(short,np.broadcast_to(base,short.shape))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(py==='unbuilt')t.skip('build the native paint kernel for grouped material checks');
  else assert.equal(py,'native');
});
