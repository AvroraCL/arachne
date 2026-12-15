import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {pythonExecutable} from './python-runtime.mjs';

test('mesh generators find convex and concave edges, keep UV seams continuous and skip protected texels',()=>{
  const script=String.raw`
from types import SimpleNamespace
from unittest.mock import patch
import numpy as np
from tests.paint_mask_generators_reference import crease_angles,edge_wear,surface_noise
from tests.python_reference.paint_kernel import material_crease_angles_kernel
from tests.material_mask_kernel_reference import material_edge_wear_kernel,material_mask_tile_kernels,surface_mask_noise_kernel
from tests.material_mask_reference import mask_effects
tris = np.array([[[0,0,0],[1,0,0],[0,1,0]],[[1,0,0],[0,0,0],[0,0,-1]]],dtype=np.float32)
surface = SimpleNamespace(target_triangles=tris,normals=np.array([[0,0,1],[0,-1,0]],dtype=np.float32),
                          low=tris.min(axis=(0,1)),high=tris.max(axis=(0,1)),objects=np.array([0,0]),
                          owner=np.array([0,1,0,1,0]),allowed=np.array([1,1,1,0,1],dtype=bool),
                          xyz=np.array([[.4,0,0],[.4,0,0],[.4,.3,0],[.4,0,0],[.4,.06,0]],dtype=np.float32))
np.testing.assert_array_equal(crease_angles(surface),[[90,0,0],[90,0,0]])
surface.objects[1] = 1
assert not crease_angles(surface).any()
surface.objects[1] = 0
edge=dict(kind='edgeWear',edge='convex',angle=30,width=10,softness=.75,blend='multiply',opacity=1)
assert np.array_equal(edge_wear(surface,np.arange(5),edge)[:3],[1,1,0])
assert np.array_equal(mask_effects(np.full(4,.6,dtype=np.float32),[edge],True,surface,np.arange(4)),
                      np.array([.6,.6,0,0],dtype=np.float32))
if (tile := material_mask_tile_kernels()) is not None:
    # Keep query order, duplicate samples and coverage precision through the
    # gather/effect/scatter path, including an anchor that promotes to f64.
    rng=np.random.default_rng(343)
    flags=SimpleNamespace(allowed=rng.random(4889)<.19)
    queries=rng.integers(-len(flags.allowed),len(flags.allowed),8200)
    stack=[dict(kind='anchor',blend='add',opacity=.71),dict(kind='invert',blend='replace',opacity=.27)]
    anchor=lambda effect,ids: (ids%21).astype(np.float64)/20
    for index_type in (np.int32,np.int64):
        ids=queries.astype(index_type)
        for dtype in (np.float32,np.float64):
            coverage=rng.random(len(ids)).astype(dtype)
            gathered=tile[0](coverage,flags.allowed,ids)
            eligible=flags.allowed[ids]
            np.testing.assert_array_equal(gathered[0],eligible)
            np.testing.assert_array_equal(gathered[1],ids[eligible])
            np.testing.assert_array_equal(gathered[2],coverage[eligible])
            for generated in (False,True):
                with patch('tests.material_mask_reference.material_mask_tile_kernels',return_value=None):
                    reference=mask_effects(coverage.copy(),stack,generated,flags,ids,anchor)
                actual=mask_effects(coverage.copy(),stack,generated,flags,ids,anchor)
                np.testing.assert_array_equal(actual,reference)
                np.testing.assert_array_equal(actual[~eligible],0 if generated else coverage[~eligible])
    excluded=np.flatnonzero(~flags.allowed)[:10]
    np.testing.assert_array_equal(mask_effects(np.ones(len(excluded)),stack,True,flags,excluded,anchor),0)
    np.testing.assert_array_equal(mask_effects(np.ones(len(excluded)),stack,False,flags,excluded,anchor),1)
tris[1,2,2]=1
surface.normals[1,1]=1
np.testing.assert_array_equal(crease_angles(surface),[[-90,0,0],[-90,0,0]])
if material_crease_angles_kernel() is not None:
    # Exact threshold comparisons can change when an angle rounds differently.
    theta=np.radians(np.arange(1,171,dtype=np.float32))
    a=np.zeros((len(theta),3,3),np.float32)
    b=np.zeros_like(a)
    a[:,1,0]=1
    a[:,2,1]=1
    b[:,0,0]=1
    b[:,2,1]=-np.cos(theta)
    b[:,2,2]=np.sin(theta)
    pairs=np.stack((a,b),axis=1).reshape(-1,3,3)
    axes=np.zeros((len(theta),2,3),np.float32)
    axes[:,0,2]=1
    axes[:,1,1]=np.sin(theta)
    axes[:,1,2]=np.cos(theta)
    axes=axes.reshape(-1,3)
    objects=np.repeat(np.arange(len(theta),dtype=np.int32),2)
    # A third face makes the edge non-manifold. A degenerate face can
    # have two matching sides, but it cannot form a crease with itself.
    degenerate=np.array([[0,0,0],[1,0,0],[0,0,0]],np.float32)
    needs_no_crease=len(pairs)
    pairs=np.concatenate((pairs,pairs[:2],pairs[:1],degenerate[None]))
    axes=np.concatenate((axes,axes[:2],axes[:1],axes[:1]))
    objects=np.r_[objects,[len(theta)]*3+[len(theta)+1]]
    sample=SimpleNamespace(target_triangles=pairs[::-1],normals=axes[::-1],objects=objects[::-1],
                           low=pairs.min(axis=(0,1)),high=pairs.max(axis=(0,1)))
    result=crease_angles(sample)
    with patch('tests.paint_mask_generators_reference.material_crease_angles_kernel',return_value=None):
        reference=crease_angles(sample)
    np.testing.assert_array_equal(result,reference)
    # The former vector reference missed 20 degrees, and glibc 2.39's
    # single-precision acos returned 122.000015 degrees on the second pair.
    for degrees in (20,122):
        pair=2*(degrees-1)
        np.testing.assert_array_equal(result[::-1][pair:pair+2,0],[-degrees,-degrees])
    assert np.count_nonzero(result)>300
    assert not np.any(result[::-1][needs_no_crease:])
if material_edge_wear_kernel() is not None:
    # A crease exactly at the authored threshold participates, even when
    # its nearest float32 neighbour below the threshold does not.
    cutoff=np.float32(20)
    around=np.array([np.nextafter(cutoff,-np.inf),cutoff,np.nextafter(cutoff,np.inf)],np.float32)
    for direction,sign in [('convex',1),('concave',-1),('both',-1)]:
        angles=np.zeros((3,3),np.float32)
        angles[:,0]=sign*around
        values=material_edge_wear_kernel()(np.zeros((3,3),np.float32),np.arange(3),
            np.repeat(tris[:1],3,axis=0),angles,np.arange(3),dict(edge=direction,angle=20,softness=1.),.1,False)
        np.testing.assert_array_equal(values,[0,1,1])
    rng=np.random.default_rng(16)
    triangles=rng.uniform(-.7,.9,(7,3,3)).astype(np.float32)
    owners=rng.integers(0,len(triangles),9033)
    weights=rng.dirichlet([.25,.5,.75],len(owners)).astype(np.float32)
    points=(triangles[owners]*weights[:,:,None]).sum(axis=1)
    angles=rng.uniform(-120,140,(len(triangles),3)).astype(np.float32)
    angles[0]=[-90,0,90]
    test_surface=SimpleNamespace(xyz=points[::-1],owner=owners[::-1].copy(),
                                target_triangles=triangles,crease_angles=angles,
                                low=triangles.min(axis=(0,1)),high=triangles.max(axis=(0,1)))
    ids=rng.permutation(len(points))[::-2]
    for dtype in (np.int32,np.int64):
        test_surface.owner=test_surface.owner.astype(dtype)
        for direction in ('convex','concave','both'):
            settings={**edge,'edge':direction,'width':18.2,'softness':.41}
            for weighted in (False,True):
                with patch('tests.paint_mask_generators_reference.material_edge_wear_kernel',return_value=None):
                    reference=edge_wear(test_surface,ids,settings,weight_angle=weighted)
                actual=edge_wear(test_surface,ids,settings,weight_angle=weighted)
                np.testing.assert_array_equal(actual,reference,err_msg=(direction,weighted,dtype))
                np.testing.assert_array_equal(edge_wear(test_surface,ids[::2],settings,weight_angle=weighted),actual[::2])
noise=dict(kind='surfaceNoise',scale=18,threshold=.45,softness=.7,seed=10)
values=surface_noise(surface,np.arange(5),noise)
assert values[0]==values[1] and np.array_equal(values,surface_noise(surface,np.arange(5),noise))
assert not np.array_equal(values,surface_noise(surface,np.arange(5),{**noise,'seed':12}))
if surface_mask_noise_kernel() is not None:
    rng=np.random.default_rng(923)
    positions=np.zeros((8200,6),np.float32)
    surface.xyz=positions[:,::2]
    surface.xyz[:]=rng.uniform(0,1.025,surface.xyz.shape)
    boundaries=np.array([0,1/128,.5,1],np.float32)
    points=np.r_[boundaries,np.nextafter(boundaries[1:],-np.inf),np.nextafter(boundaries,np.inf)]
    surface.xyz[:len(points),:]=points[:,None]
    surface.low=np.zeros(3,np.float32)
    surface.high=np.ones(3,np.float32)
    ids=rng.permutation(len(surface.xyz)).astype(np.int32)[::-2]
    cases=[(1,0,1,0),(128,.45,.7,10),(36.5,.48,.35,247),(256,1,.01,65535)]
    for scale,threshold,softness,seed in cases:
        params=dict(kind='surfaceNoise',scale=scale,threshold=threshold,softness=softness,seed=seed)
        for subset in (ids,np.arange(len(points)),ids[:0]):
            with patch('tests.paint_mask_generators_reference.surface_mask_noise_kernel',return_value=None):
                reference=surface_noise(surface,subset,params)
            actual=surface_noise(surface,subset,params)
            assert surface_mask_noise_kernel()(surface.xyz,subset,surface.low,scale,threshold,softness,seed) is not None
            np.testing.assert_array_equal(actual,reference,err_msg=params)
            np.testing.assert_array_equal(surface_noise(surface,subset[::2],params),actual[::2])
    surface.xyz[0,0]=-.01
    ids=np.arange(15)
    params=dict(kind='surfaceNoise',scale=18,threshold=.45,softness=.7,seed=10)
    assert surface_mask_noise_kernel()(surface.xyz,ids,surface.low,18,.45,.7,10) is None
    with np.errstate(invalid='ignore'):
        with patch('tests.paint_mask_generators_reference.surface_mask_noise_kernel',return_value=None):
            reference=surface_noise(surface,ids,params)
        np.testing.assert_array_equal(surface_noise(surface,ids,params),reference)
`;
  const result=spawnSync(pythonExecutable(),['-X','utf8','-c',script],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
