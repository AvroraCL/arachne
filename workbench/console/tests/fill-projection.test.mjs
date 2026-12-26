import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {pythonExecutable} from './python-runtime.mjs';

test('Rust legacy top atlases preserve mask pixel boundaries, flips and grazing rejection',()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',`
from itertools import product
import numpy as np
from tests.python_reference.paint_kernel import legacy_top_atlas_kernel

project=legacy_top_atlas_kernel()
rng=np.random.default_rng(189)
count=56017
face_count=23
view_id=1
receiver=rng.choice([0,127,128,255],size=(33,65)).astype(np.uint8)[:,::-1]
protected=rng.choice([0,0,127,128,255],size=receiver.shape).astype(np.uint8)
choices=np.array([0,1,2,1,1,1,1]+rng.integers(0,3,face_count-7).tolist(),np.int16)
cutoff=.2

def reference(xyz,owner,allowed,score,center,view,options):
    candidates=np.flatnonzero(allowed)
    indices=candidates[choices[owner[candidates]]==view_id]
    with np.errstate(invalid='ignore'):
        pts=xyz[indices]-np.asarray(center)
        u=pts@np.asarray(view['right'])/view['span']+.5
        v=pts@np.asarray(view['up'])/view['span']+.5
    u=1-u if options['flip_u'] else u
    v=v if options['flip_v'] else 1-v
    finite=np.isfinite(u)&np.isfinite(v)
    indices,u,v=indices[finite],u[finite],v[finite]
    x=(np.clip(u,0,1)*(receiver.shape[1]-1)).astype(int)
    y=(np.clip(v,0,1)*(receiver.shape[0]-1)).astype(int)
    keep=(u>=0)&(u<=1)&(v>=0)&(v<=1)&(receiver[y,x]>127)&(protected[y,x]<=127)
    keep&=score[owner[indices]]>=cutoff
    valid=np.zeros(count,bool)
    uv=np.zeros((count,2),np.float32)
    valid[indices[keep]]=True
    uv[indices[keep]]=np.column_stack((u[keep],v[keep]))
    return valid,uv

axis=([0,0,0],dict(right=[1,0,0],up=[0,1,0],span=1))
oblique=([.13,-.2,.17],dict(right=[.866,.5,0],up=[-.4,.6928,.6],span=1.37))
for point_type,score_type,owner_type in product((np.float32,np.float64),(np.float32,np.float64),(np.int32,np.int64)):
    xyz=rng.uniform(-.8,.8,(count,6)).astype(point_type)[:,::-2]
    limits=np.array([-.5,.5,-.25,.25],point_type)
    edge=np.r_[limits,np.nextafter(limits,-np.inf),np.nextafter(limits,np.inf)]
    xyz[:len(edge),0]=edge
    xyz[:len(edge),1]=edge[::-1]
    xyz[len(edge):len(edge)+2,1]=[float('nan'),float('inf')]
    owner=rng.integers(-1,face_count,count,dtype=owner_type)
    owner[:len(edge)+2]=1
    allowed=(owner>=0)&(rng.random(count)>.3)
    allowed[:len(edge)+2]=True
    score=rng.random((face_count,3)).astype(score_type)[:,1]
    limit=score_type(cutoff)
    score[1],score[3:7]=limit,[np.nextafter(limit,-np.inf),np.nextafter(limit,np.inf),np.nan,0]
    for center,view in (axis,oblique):
        for flip_u,flip_v in product((False,True),repeat=2):
            options=dict(flip_u=flip_u,flip_v=flip_v)
            expected=reference(xyz,owner,allowed,score,center,view,options)
            actual=project(xyz,owner,allowed,choices,score,receiver,protected,center,view,view_id,options,cutoff)
            assert actual[0].any() and not actual[0].all()
            for observed,wanted in zip(actual,expected):
                np.testing.assert_array_equal(observed,wanted)
owner[0]=face_count
try:
    project(xyz,owner,allowed,choices,score,receiver,protected,*axis,view_id,{},cutoff)
except ValueError as error:
    assert '三角面' in str(error)
else:
    raise AssertionError('invalid atlas face was accepted')
`],{cwd:new URL('..',import.meta.url)});
});

test('registered material meshes preserve legacy triangle order and reject mismatched caches',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
import weakref
import numpy as np
from tests.python_reference.paint_kernel import material_mesh_kernel

load=material_mesh_kernel()
assert load is not None
triangle=np.array([[.1,0,0],[1,.2,0],[0,1,.3]],np.float64)
positions=np.asfortranarray(np.stack([triangle,triangle-4,triangle+2]))
normals=np.array([[0,0,1],[0,1,0],[1,0,0]],np.float64)
valid=np.array([True,False,True])
objects=np.array([1,2,3],np.int64)
polygons=np.array([7,8,9],np.int32)
centers=positions.astype(np.float32)[valid].mean(axis=1)
with TemporaryDirectory(prefix='arachne-material-mesh-') as folder:
    root=Path(folder)
    np.savez_compressed(root/'surfaces.npz',positions=positions,polygon_normals=normals,
                        uv_valid=valid,object_ids=objects,polygon_ids=polygons)
    faces=root/'faces.npz'
    for dtype in (np.float32,np.float64):
        np.savez_compressed(faces,centers=centers.astype(dtype),projection_excluded=np.array([0,255],np.uint8))
        mesh=load(root,faces)
        np.testing.assert_array_equal(mesh.positions,positions.astype(np.float32))
        np.testing.assert_array_equal(mesh.target,positions[valid].astype(np.float32))
        np.testing.assert_array_equal(mesh.normals,normals[valid].astype(np.float32))
        np.testing.assert_array_equal(mesh.objects,objects[valid],strict=True)
        np.testing.assert_array_equal(mesh.polygons,polygons[valid],strict=True)
        np.testing.assert_array_equal(mesh.protected,[False,True])
        np.testing.assert_array_equal(mesh.bounds,[positions.min(axis=(0,1)).astype(np.float32),
                                                   positions.max(axis=(0,1)).astype(np.float32)])
    saved=mesh.target[1]
    backing=saved
    while isinstance(backing,np.ndarray):
        backing=backing.base
    owner=weakref.ref(backing.obj.owner)
    del backing,mesh
    assert owner() is not None and not saved.flags.writeable
    np.testing.assert_array_equal(saved,positions[2].astype(np.float32))
    del saved
    assert owner() is None
    np.savez_compressed(faces,centers=centers[::-1],projection_excluded=np.array([False,True]))
    try:
        load(root,faces)
    except ValueError as error:
        assert '三角形不一致' in str(error)
    else:
        raise AssertionError('accepted faces in the wrong order')
`],{cwd:new URL('..',import.meta.url)});
});

test('Rust orthographic visibility preserves shared edges and depth tolerance with single, double and mixed precision',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import projector_visibility_kernel
from tests.python_reference.paint_surface import projector_visibility

native=projector_visibility_kernel()
if native is None:
    print('unbuilt')
    raise SystemExit(0)

def reference(triangles, samples, bins):
    # Compare every ray and triangle in one small batch, then apply projector
    # plane limits. Production only visits the triangles indexed for the ray.
    a,b,c=triangles.transpose(1,0,2)
    wa0,wa1=b[:,1]-c[:,1],c[:,0]-b[:,0]
    wb0,wb1=c[:,1]-a[:,1],a[:,0]-c[:,0]
    den=wa0*(a[:,0]-c[:,0])+wa1*(a[:,1]-c[:,1])
    x,y,z=samples.T[:,:,None]
    dx,dy=x-c[:,0],y-c[:,1]
    valid=np.abs(den)>1e-12
    denominator=np.where(valid,den,1)
    wa=(wa0*dx+wa1*dy)/denominator
    wb=(wb0*dx+wb1*dy)/denominator
    wc=1-wa-wb
    depth=wa*a[:,2]+wb*b[:,2]+wc*c[:,2]
    low=np.maximum(np.floor((triangles[:,:,:2].min(axis=1)+.5)*bins),0)
    high=np.minimum(np.floor((triangles[:,:,:2].max(axis=1)+.5)*bins),bins-1)
    bin_pos=np.clip(np.floor((samples[:,:2]+.5)*bins),0,bins-1)
    possible=((bin_pos[:,None]>=low)&(bin_pos[:,None]<=high)).all(axis=2)
    blocks=possible&valid&(wa>=-1e-6)&(wb>=-1e-6)&(wc>=-1e-6)&(depth>z+.0002)
    return ~blocks.any(axis=1)

from itertools import product
for geometry_type,dtype in product((np.float32,np.float64),repeat=2):
    front=np.array([[0.,0.,0.],[.4375,0.,0.],[0.,.4375,0.]],dtype=geometry_type)
    behind=np.nextafter(dtype(-.0002),dtype(-1))
    points=np.array([
        [.125,.125,0.],[.125,.125,-.0002],[.125,.125,behind],
        [.125,.125,-1.],[.375,.375,-1.],[0.,.25,-1.],[.5,.5,-1.]
    ],dtype=dtype)
    np.testing.assert_array_equal(projector_visibility(front[None],points),[True,True,False,False,True,False,True])

    rng=np.random.default_rng(392)
    triangles=rng.uniform(-.58,.58,(78,1,3)).astype(geometry_type)+rng.uniform(-.09,.09,(78,3,3)).astype(geometry_type)
    triangles=np.concatenate((triangles,front[None],front[::-1][None],np.tile(front[0],(1,3,1)),(front+[2,0,0])[None])).astype(geometry_type)
    queries=rng.uniform(-.5,.5,(9001,3)).astype(dtype)
    queries[:len(points)]=points
    np.testing.assert_array_equal(projector_visibility(triangles[::-1],queries[::-1]),reference(triangles[::-1],queries[::-1],32))
    dense=np.resize(queries,(500001,3))
    np.testing.assert_array_equal(projector_visibility(triangles,dense),np.resize(reference(triangles,queries,64),len(dense)))
    np.testing.assert_array_equal(projector_visibility(triangles[:0],queries[:2]),[True,True])
    assert not len(projector_visibility(triangles,queries[:0]))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for decal visibility checks');
  else if(result!=='native')throw Error(result);
});

test('Rust projector compaction preserves atlas IDs and UVs for oblique rectangular decals',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from types import SimpleNamespace
from unittest.mock import patch
import numpy as np
from tests.python_reference.paint_kernel import spatial_projector_kernel
from tests.material_kernel_reference import spatial_decal
from tests.python_reference.paint_surface import Surface

project=spatial_projector_kernel()
if project is None:
    print('unbuilt')
    raise SystemExit(0)

rng=np.random.default_rng(491)
positions=rng.uniform(-.7,.7,(45,3,3)).astype(np.float32)
normals=rng.uniform(-1,1,(26,3)).astype(np.float32)
xyz=rng.uniform(-.8,.8,(30960,3)).astype(np.float32)
owners=rng.integers(0,len(normals),len(xyz))
ids=np.flatnonzero(rng.random(len(xyz))>.35)
blas=getattr(np.__config__,'CONFIG',{}).get('Build Dependencies',{}).get('blas',{}).get('name')
for indexes,owner_type in ((np.int32,np.int64),(np.int64,np.int32)):
    for subset in (ids[:0],ids[:1],ids[:7],ids):
        surface=SimpleNamespace(positions=positions,normals=normals,ids=subset.astype(indexes),
                                owner=owners.astype(owner_type),xyz=xyz)
        for rotation in (0,29.5,129):
            options=dict(center=[.07,-.09,.15],normal=[-.25,.62,.78],up=[.2,.9,-.31],
                         size=1.2,depth=.19,rotation=rotation)
            shape=(132,481)
            expected=spatial_decal(surface,options,shape,saved_precision=True)
            with patch('tests.python_reference.paint_surface.projector_visibility',side_effect=AssertionError('Python projector ran')):
                actual=Surface._project(surface,options,shape)
            assert actual[0].dtype==indexes and actual[1].dtype==np.float32
            assert all(not array.flags.writeable for array in actual)
            np.testing.assert_array_equal(actual[0],expected[0])
            np.testing.assert_array_equal(actual[1],expected[1])
            if blas=='accelerate':
                for projected,previous in zip(actual,spatial_decal(surface,options,shape)):
                    np.testing.assert_array_equal(projected,previous)
            if len(subset)>100:
                assert 10<len(actual[0])<len(subset)
# Bounds stay inclusive and a sample immediately outside is excluded.
points=np.array([[.5,-.5,.375],[0,0,np.nextafter(np.float32(.375),np.float32(1))],
                 [np.nextafter(np.float32(.5),np.float32(1)),0,0],[0,0,-.375]],dtype=np.float32)
indices=np.array([28,20,11,9],np.int32)
world=np.zeros((29,3),np.float32)
world[indices]=points*np.array([1,-1,1],np.float32)
fixture=SimpleNamespace(ids=indices,owner=np.zeros(len(world),np.int32),xyz=world,
                        normals=np.array([[0,0,1]],np.float32),positions=np.empty((0,3,3),np.float32))
params=dict(center=[0,0,0],normal=[0,0,1],up=[0,1,0],size=1,depth=.375,rotation=0)
order,uv=project(fixture,params,(16,16))
np.testing.assert_array_equal(order,[28,9])
np.testing.assert_array_equal(uv,[[1,0],[.5,.5]])
# The positive half can be clipped independently. Exclude grazing and
# back-facing surfaces, including at a maximum angle of 90 degrees.
np.testing.assert_array_equal(project(fixture,dict(params,frontDepth=.08),(16,16))[0],[9])
plane=SimpleNamespace(ids=np.arange(5,dtype=np.int32),owner=np.arange(5,dtype=np.int32),
    xyz=np.float32([[-.25,0,0],[.25,0,0],[.1,0,0],[0,0,0],[0,0,0]]),
    normals=np.float32([[0,0,1],[0,0,1],[.8,0,.6],[1,0,0],[0,0,-1]]),
    positions=np.empty((0,3,3),np.float32))
np.testing.assert_array_equal(project(plane,dict(params,maxAngle=45),(16,16))[0],[0,1])
np.testing.assert_array_equal(project(plane,dict(params,maxAngle=90),(16,16))[0],[0,1,2])
# The intersection rises from 0.07 to 0.17 between the two rays.
# Test the intersection itself, not the triangle bounds or centroid.
plane.positions=np.float32([[[-1,-1,-.08],[1,-1,.32],[0,1,.12]]])
limits=dict(params,frontDepth=.12,maxAngle=45)
assert len(project(plane,limits,(16,16))[0])==0
np.testing.assert_array_equal(project(plane,dict(limits,occlusion='volume'),(16,16))[0],[1])
np.testing.assert_array_equal(project(plane,dict(limits,occlusion='volume',frontDepth=.05),(16,16))[0],[0,1])
# Exercise both tails of the previous matrix path with all samples increasing
# and inside the receiver. A retained slice owns the native buffer.
front=SimpleNamespace(ids=np.arange(2049,dtype=np.int32),owner=np.zeros(2049,np.int64),
    xyz=rng.uniform(-.1,.1,(2049,3)).astype(np.float32),normals=np.float32([[0,0,1]]),
    positions=np.empty((0,3,3),np.float32))
options=dict(params,normal=[.12,-.23,1],rotation=29.5)
for count in (2,3,7,2047,2049):
    front.ids=np.arange(count,dtype=np.int32)
    expected=spatial_decal(front,options,(59,83),saved_precision=True)
    direct=project(front,options,(59,83))
    np.testing.assert_array_equal(direct[0],front.ids)
    if blas=='accelerate':
        np.testing.assert_array_equal(direct[1],spatial_decal(front,options,(59,83))[1])
    retained=direct[1][::2]
    del direct
    np.testing.assert_array_equal(retained,expected[1][::2])
front.owner[0]=1
try:
    project(front,options,(59,83))
except ValueError as error:
    assert '原 UV 索引' in str(error)
else:
    raise AssertionError('invalid projector face index was accepted')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for projector compaction checks');
  else if(result!=='native')throw Error(result);
});

test('Rust layer UVs preserve atlas conventions, mirrored decals and rotated tangent normals',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
from ctypes import c_double
import math
import numpy as np
from tests.python_reference.paint_kernel import (material_atlas_uvs_kernel,material_fill_uv_kernel,material_layer_uv_kernel,
                          material_layer_transform_type,material_normal_uv_kernel)
import sys
sys.path.insert(0,'tests')
from material_kernel_reference import decal_coordinates,rotated_normal

if any(kernel() is None for kernel in (material_atlas_uvs_kernel,material_fill_uv_kernel,material_normal_uv_kernel)):
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(451)
atlas=material_atlas_uvs_kernel()
prepare=material_fill_uv_kernel()
def reference_tiling(u,v,tiling):
    radians=math.radians(tiling['rotation'])
    cos,sin=math.cos(radians),math.sin(radians)
    x,y=u-.5,v-.5
    return ((x*cos+y*sin)*tiling['repeat']+.5+tiling['offsetX'],
            (-x*sin+y*cos)*tiling.get('repeatY',tiling['repeat'])+.5+tiling['offsetY'])
for dtype in (np.int32,np.int64):
    ids=np.array([-1,0,1,16,17,18,822,*rng.integers(0,8192,4027)],dtype=dtype)
    for shape in ((5,17),(4096,4096),(32,71)):
        for centers in (True,False):
            height,width=shape
            expected=((ids%width+.5)/width,1-(ids//width+.5)/height) if centers else (
                (ids%width)/(width-1),1-(ids//width)/(height-1))
            np.testing.assert_array_equal(atlas(ids,width,height,centers),expected)
        for repeat_y in ({},{'repeatY':.7}):
            tiling=dict(repeat=2.3,rotation=37.25,offsetX=-.447,offsetY=.713,**repeat_y)
            u=(ids%width+.5)/width
            v=1-(ids//width+.5)/height
            x,y=reference_tiling(u,v,tiling)
            np.testing.assert_array_equal(prepare(tiling).graph(ids,shape),np.column_stack((x,1-y)))

for dtype in (np.float32,np.float64):
    boundary=np.array([0.,.5,1.,-1.],dtype=dtype)
    axes=np.r_[boundary,np.nextafter(boundary,-np.inf),np.nextafter(boundary,np.inf),rng.random(2077).astype(dtype)]
    u,v=axes[::-2],axes[::2]
    normal=rng.random((len(u),6)).astype(dtype)[::-1,::2]
    for angle in (-720.,-90.,0.,37.25,90.,133.):
        decal=dict(x=.23,y=.59,rotation=angle,scale=.74,uvScale=(-.92,1.2))
        tiling=dict(repeat=2.3,repeatY=.7,rotation=angle,offsetX=-.447,offsetY=.713)
        expected_decal=decal_coordinates(u,v,decal,(43,71))
        origin=(decal['x'],decal['y'])
        angle_rad=math.radians(angle)
        scale=decal['scale']/71
        pair=c_double*2
        transform=material_layer_transform_type()(pair(*origin),pair(71*scale*-.92,43*scale*1.2),
                                                  pair(0,0),math.cos(angle_rad),math.sin(angle_rad))
        actual_decal=material_layer_uv_kernel()(u,v,transform,True)
        expected_tiling=reference_tiling(u,v,tiling)
        with patch('material_kernel_reference.material_normal_uv_kernel',return_value=None):
            expected_normal=rotated_normal(normal,angle)
        np.testing.assert_array_equal(actual_decal,expected_decal)
        plan=prepare(tiling)
        np.testing.assert_array_equal(plan.map(u,v),expected_tiling)
        np.testing.assert_array_equal(plan.rotation,(math.cos(angle_rad),math.sin(angle_rad)))
        np.testing.assert_array_equal(rotated_normal(normal,angle),expected_normal)
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for layer UV checks');
  else if(result!=='native')throw Error(result);
});

test('Rust material tiles preserve geometry coverage, atlas UVs and sparse source alignment',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import material_tile_coordinates_kernel

collect=material_tile_coordinates_kernel()
rng=np.random.default_rng(921)
shape=(111,71)
height,width=shape
allowed=rng.random(height*width)>.71
indices=np.flatnonzero(allowed)
for start,end in ((0,0),(0,width),(width-2,width+4),(110,2071),(2071,4037),(791,791),
                  (height*width-9,height*width),(height*width,height*width)):
    dense=np.arange(start,end,dtype=np.int64)
    for options,active,first in (
        ({},dense,0),
        ({'allowed':allowed},dense[allowed[start:end]],0),
        ({'allowed':np.zeros_like(allowed)},dense[:0],0),
        *[({'indices':source},indices[(indices>=start)&(indices<end)],indices.searchsorted(start))
          for source in (indices.astype(np.int32), indices, np.repeat(indices,2)[1::2])],
    ):
        ids,selected,u,v,span=collect(shape,start,end,**options)
        for observed,expected in zip((ids,selected,u,v),(active,active-start,
              (active%width)/(width-1),1-(active//width)/(height-1))):
            np.testing.assert_array_equal(observed,expected)
        assert span==slice(first,first+len(active))
        assert ids.dtype==np.int64 and selected.dtype==np.intp
`],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});

test('Rust planar decals compact tiled UV canvas and saved top projection exactly',()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',`
from itertools import product
import numpy as np
from tests.python_reference.paint_kernel import decal_sample_kernel
from tests.material_kernel_reference import decal_coordinates

build=decal_sample_kernel()
rng=np.random.default_rng(4901)
shape=(117,231)
height,width=shape
count=height*width
ids=np.arange(count)
allowed=rng.random(count)>.25
valid=(rng.random(count)>.43)&allowed
old_uv=rng.random((count,2),dtype=np.float32)
old_uv[111:115]=[[.5,.5],[np.nan,0],[0,np.inf],[1,1]]
uv_center=((ids%width+.5)/width,1-(ids//width+.5)/height)
starts=(0,1,width-2,width+3,8*width-1,49*width,112*width+17,count)
with np.errstate(invalid='ignore'):
    for canvas,angle,image in product((False,True),(-720.,-90.,0.,37.25,90.,133.),((43,71,4),(37,4,4),(1,1,4))):
        layer=dict(x=.23,y=.59,scale=.74,rotation=angle,uvScale=(-.92,1.2))
        if canvas:
            layer['space']='uv'
        sample=build(layer,image,shape,allowed,valid,old_uv)
        u,v=decal_coordinates(*(uv_center if canvas else old_uv.T),layer,image)
        visible=(u>=0)&(u<=1)&(v>=0)&(v<=1)&allowed
        if not canvas:
            visible&=valid
        for start,end in zip(starts,starts[1:]):
            active=ids[visible&(ids>=start)&(ids<end)]
            observed=sample(start,end)
            for values,expected in zip(observed,(active,active-start,u[active],v[active])):
                np.testing.assert_array_equal(values,expected)
                assert values.dtype==expected.dtype
        assert all(not len(output) for output in sample(count,count))
`],{cwd:new URL('..',import.meta.url)});
});

test('native texture sampling preserves atlas, tiled, and graph addressing exactly',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from unittest.mock import patch
import numpy as np
from tests.python_reference.material_graph import MaterialGraph
from tests.material_graph_reference import ReferenceMaterialGraph
from tests.python_reference.paint_channels import sample_texture
from tests.material_kernel_reference import sample_graph_texture,sample_material_reference
from tests.python_reference.paint_kernel import material_texture_kernel
from tests.material_kernel_reference import material_graph_texture_kernel
from tests.python_reference.paint_worker import sample

if material_texture_kernel() is None or material_graph_texture_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(67)
def coordinates(dtype):
    edges=np.array([-7,-1,-.5,0,1/7,.5,1,2,7],dtype=dtype)
    return np.concatenate([edges,np.nextafter(edges,-np.inf),np.nextafter(edges,np.inf),rng.uniform(-7,7,1400).astype(dtype)])

for h,w in ((13,7),(1,7),(8,1),(1,1)):
    fields={kind:rng.integers(0,256,(h,w)+suffix,dtype=np.uint8)
            for kind,suffix in [('mask',()),('normal',(3,)),('color',(3,)),('decal',(4,))]}
    for u_type,v_type in ((np.float32,np.float32),(np.float64,np.float64),(np.float32,np.float64),(np.float64,np.float32)):
        u,v=coordinates(u_type)[::2],coordinates(v_type)[::-2]
        for kind,field in fields.items():
            for repeat in (False,True):
                for pixels in (field,field[::-1,::-2],np.swapaxes(field,0,1)):
                    for flip in (False,True):
                        reference=sample_material_reference(pixels,u,1-v if flip else v,kind,repeat)
                        actual=sample(pixels,u,v,kind,repeat=repeat,flip_v=flip)
                        np.testing.assert_array_equal(actual,reference,err_msg=(u_type,v_type,kind,repeat,flip,pixels.strides))

rgba=rng.integers(0,256,(13,7,4),dtype=np.uint8)
texture={'node':'texture','port':'color'}
for space in ('srgb','linear'):
    nodes=[dict(id='texture',type='image',params=dict(colorSpace=space,asset='test'),inputs={}),
           dict(id='pbr',type='pbr',params={},inputs=dict(color=texture,alpha=dict(node='texture',port='alpha'),
                                                        roughness=dict(node='texture',port='value'))),
           dict(id='output',type='output',params={},inputs=dict(surface=dict(node='pbr',port='surface')))]
    class Cache:
        def load(self,*args,**kw): return rgba
    graph=MaterialGraph(dict(nodes=nodes),{},Cache())
    baseline=ReferenceMaterialGraph(dict(nodes=nodes),{},Cache())
    for dtype in (np.float32,np.float64):
        regular=np.column_stack((coordinates(dtype),coordinates(dtype)[::-1]))
        overflow=np.array([[1e20,.75],[.5,-1e20]],dtype=dtype)
        for uv in (regular,regular[::-2,::-1],np.asfortranarray(regular),regular[:0],overflow):
            srgb=space=='srgb'
            sample_result=sample_graph_texture(rgba,uv,srgb)
            if uv is overflow:
                assert sample_result is None
            else:
                expected=sample_texture(rgba,uv[:,0],1-uv[:,1],srgb=srgb,image_node=True)
                np.testing.assert_array_equal(sample_result[:,:4],expected)
                np.testing.assert_allclose(sample_result[:,4],expected[:,:3]@[.2126,.7152,.0722],
                                           atol=np.finfo(np.float64).eps,rtol=0)
            paint=np.zeros((len(uv),14),np.float32)
            with np.errstate(invalid='ignore'):
                with patch('tests.material_graph_reference.sample_graph_texture',return_value=None):
                    reference=baseline.evaluate(paint,np.arange(len(uv)),1,1,uv)
                actual=graph.evaluate(paint,np.arange(len(uv)),1,1,uv)
            np.testing.assert_array_equal(actual,reference,err_msg=(space,dtype))
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for texture sampling checks');
  else if(result!=='native')throw Error(result);
});

test('smooth vertex normals control axis weights, with alpha-correct projected document colors',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from types import SimpleNamespace
import numpy as np
from tests.python_reference.fill_projection import projected_channels
points=np.array([[.25,.25,0],[.375,.25,0],[.5,.25,0]],np.float32)
s=SimpleNamespace(owner=np.zeros(3,np.int32),xyz=points,target_triangles=np.float32([[[0,0,0],[1,0,0],[0,1,0]]]),
                  low=np.zeros(3,np.float32),high=np.ones(3,np.float32))
# X and Z contributions interpolate over one triangle's smooth corner normals.
shading=np.array([[[0,0,1],[1,0,0],[0,0,1]]],np.float32)
gradients=np.array([[[1,0,0],[0,1,0]]],np.float32)
geometry=shading,gradients,None,None
settings=dict(scale=1,rotation=[0,0,0],blend=1)
def read(ids,u,v):
    x_plane=v==0
    pixels=np.where(x_plane[:,None], [1.,0.,0.], [0.,1.,0.])
    return dict(color=(pixels, (~x_plane).astype(float)))
ids=np.arange(3)
# At 3:1 the grazing plane drops out, at 5:3 it contributes with
# smoothstep(.8)=.896 confidence, and at 1:1 both planes contribute equally.
for blend,alpha in [(1,[1,1/(1+.6*.896),.5]),(.5,[1,1/(1+.36*.896),.5])]:
    values,coverage=projected_channels(s,geometry,ids,{**settings,'blend':blend},['color'],read)
    np.testing.assert_allclose(coverage['color'],alpha,atol=1e-6)
    np.testing.assert_array_equal(values['color'],[[0,1,0]]*3)
`],{cwd:new URL('..',import.meta.url)});
});

test('native drawing-document sampling preserves alpha and data channels on cropped rows',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.paint_kernel import material_document_sampler
from tests.python_reference.paint_worker import sample_document
from tests.material_kernel_reference import sample_document_reference

if material_document_sampler() is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(12)
art=rng.integers(0,256,(12,27,4),dtype=np.uint8)
art[:,:9,3]=0
art[:,16:,3]=255
art[::2,12:14,3]=1
for field in (art,art[::-1,3:24],art[:1,3:24],art[:,:1],art[::-2,::3,::-1],np.swapaxes(art,0,1)):
    for u_type,v_type in ((np.float64,np.float64),(np.float32,np.float32),(np.float32,np.float64)):
        u=np.concatenate([np.array([0,1,-1,2,.5]),rng.uniform(-3,3,1061)]).astype(u_type)
        v=np.concatenate([np.array([1,0,-1,2,.5]),rng.uniform(-3,3,1061)]).astype(v_type)[::-1]
        for repeat in (False,True):
            for name,linear in (('color',False),('emission',True),('normal',False),('roughness',False)):
                for flip in (False,True):
                    reference=sample_document_reference(field,u,1-v if flip else v,name,repeat,linear)
                    actual=sample_document(field,u,v,name,repeat=repeat,linear=linear,flip_v=flip)
                    for sampled,expected in zip(actual,reference):
                        np.testing.assert_array_equal(sampled,expected,
                            err_msg=(field.shape,field.strides,u_type,v_type,name,repeat,linear,flip))
                    assert (actual[0][actual[1]==0]==0).all()
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for drawing-document texture checks');
  else if(result!=='native')throw Error(result);
});

test('Rust triplanar face preparation preserves cache order, gradients and mirrored UV tangents',()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',`
from itertools import product
from types import SimpleNamespace
import numpy as np
from tests.python_reference.fill_projection import projection_geometry
from tests.python_reference.model_glb import normalize
from tests.python_reference.paint_kernel import material_mesh_kernel
from pathlib import Path
from tempfile import TemporaryDirectory

rng=np.random.default_rng(917)
rows=231
valid=(np.arange(rows)%3)!=1
triangles=rng.normal(size=(rows,3,3)).astype(np.float32)
triangles[0]=0
triangles[2,2]=triangles[2,0]+np.float32(1e-18)
target=triangles[valid]
normals=rng.normal(size=(rows,3)).astype(np.float32)
edges=target[:,1:]-target[:,:1]
face=np.cross(edges[:,0],edges[:,1])
dual=face/np.maximum(np.sum(face*face,axis=1,keepdims=True),1e-30)
expected_grad=np.stack((np.cross(edges[:,1],dual),np.cross(dual,edges[:,0])),axis=1)
load=material_mesh_kernel()
for shading_type,uv_type in product((np.float32,np.float64),repeat=2):
    shading=np.asfortranarray(rng.normal(size=(rows,3,3)).astype(shading_type))
    uv=rng.random((rows*2,3,2)).astype(uv_type)[::2]
    uv[0]=0
    uv[2,2]=uv[2,0]
    uv[3::11]=uv[3::11,::-1].copy()
    selected=uv[valid]
    du,dv=(selected[:,1:]-selected[:,:1]).transpose(2,0,1)
    det=du[:,0]*dv[:,1]-du[:,1]*dv[:,0]
    expected_tangent=normalize((edges[:,0]*dv[:,1,None]-edges[:,1]*dv[:,0,None])*np.sign(det[:,None]))
    expected_handed=np.where(np.sum(face*normals[valid],axis=1)*det<0,-1.,1.).astype(np.float32)
    expected=(shading[valid].astype(np.float32),expected_grad,expected_tangent,expected_handed)
    with TemporaryDirectory() as folder:
        root=Path(folder)
        ids=np.arange(rows,dtype=np.int32)
        geometry=dict(positions=triangles,polygon_normals=normals,uv_valid=valid,object_ids=ids,
                      polygon_ids=ids,shading_normals=shading)
        np.savez(root/'surfaces.npz',**geometry,uv=uv)
        faces=root/'faces.npz'
        np.savez(faces,centers=target.mean(axis=1),projection_excluded=np.zeros(len(target),bool))
        surface=SimpleNamespace(mesh=load(root,faces))
        color=projection_geometry(surface,dict(bundle=folder),False)
        assert color[2:]==(None,None)
        normal=projection_geometry(surface,dict(bundle=folder),True)
        assert projection_geometry(surface,dict(bundle=folder),False) is normal
        del surface
        for actual,wanted in zip(normal,expected):
            np.testing.assert_array_equal(actual,wanted)
            assert actual.dtype==wanted.dtype and not actual.flags.writeable
        np.savez(root/'surfaces.npz',**geometry,uv=uv[:-1])
        surface=SimpleNamespace(mesh=load(root,faces))
        color=projection_geometry(surface,dict(bundle=folder),False)
        try:
            projection_geometry(surface,dict(bundle=folder),True)
        except ValueError as error:
            assert '模型缓存数组 uv' in str(error),str(error)
        else:
            raise AssertionError('material face cache with wrong count was accepted')
        assert projection_geometry(surface,dict(bundle=folder),False) is color
`],{cwd:new URL('..',import.meta.url)});
});

test('Rust recovers the original UVs of legacy GLB faces by node and primitive polygon offset',()=>{
  execFileSync(pythonExecutable(),['-B','-X','utf8','-c',`
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import numpy as np
from tests.python_reference.fill_projection import projection_geometry
from tests.python_reference.model_glb import Model
from tests.python_reference.paint_kernel import material_mesh_kernel
from tests.glb_fixtures import write_glb

positions=np.array([[0,0,0],[1,0,0],[0,1,0],[1,1,0]],dtype='<f4')
indices=np.array([1,3,2,2,0,1],dtype='<u2')
uv=np.array([[3571,10647],[16000,43961],[65535,61022],[1083,10000]],dtype='<u2')
extra=np.array([[0,.25],[.375,.625],[.5,.9375],[1,.125]],dtype='<f4')
arrays=[positions,indices,uv,extra]
payload=b''
views=[]
for array in arrays:
    views.append(dict(buffer=0,byteOffset=len(payload),byteLength=array.nbytes))
    payload+=array.tobytes()
def accessor(view,kind,component,**options):
    return dict(bufferView=view,componentType=component,count=len(arrays[view]),type=kind,**options)
scene=dict(asset=dict(version='2.0'),scene=0,scenes=[dict(nodes=[1,0])],
   nodes=[dict(mesh=0),dict(mesh=0,scale=[-1,1,1])],
   meshes=[dict(primitives=[dict(attributes=dict(POSITION=0,TEXCOORD_0=2),indices=1),
                            dict(attributes=dict(POSITION=0,TEXCOORD_0=3),indices=1)])],
   buffers=[dict(byteLength=len(payload))],bufferViews=views,
   accessors=[accessor(0,'VEC3',5126),accessor(1,'SCALAR',5123),
              accessor(2,'VEC2',5123,normalized=True),accessor(3,'VEC2',5126)])
with TemporaryDirectory() as folder:
    root=Path(folder)
    model=root/'较早版本 · 双实例.glb'
    write_glb(model,scene,payload)
    objects=np.array([0,1,0,1,1,0,0],np.int32)[::-1]
    polygons=np.array([3,2,0,0,3,2,3],np.int32)[::-1]
    order={}
    for part in Model(model).primitives:
        order.setdefault(part['node'],[]).extend(part['uv'][part['indices']])
    uv=np.float32([order[node][poly]*[1,-1]+[0,1] for node,poly in zip(objects,polygons)])
    triangles=np.broadcast_to(positions[[0,1,2]],(len(objects),3,3))
    normals=np.broadcast_to(np.float32([0,0,1]),(len(objects),3))
    faces=root/'faces.npz'
    np.savez(faces,centers=triangles.mean(axis=1),projection_excluded=np.zeros(len(objects),bool))
    geometry=dict(positions=triangles,polygon_normals=normals,object_ids=objects,polygon_ids=polygons,
                  uv_valid=np.ones(len(objects),bool),shading_normals=np.repeat(normals[:,None,:],3,axis=1))
    load=material_mesh_kernel()
    source=dict(format='glb',reviewSource=str(model))
    np.savez(root/'surfaces.npz',**geometry,uv=uv)
    expected=projection_geometry(SimpleNamespace(mesh=load(root,faces)),source,True)
    np.savez(root/'surfaces.npz',**geometry)
    surface=SimpleNamespace(mesh=load(root,faces))
    assert projection_geometry(surface,source,False)[2:]==(None,None)
    try:
        projection_geometry(surface,dict(source,preservedSurface=True),True)
    except ValueError as error:
        assert '请以原生 GLB 重新登记模型' in str(error)
    else:
        raise AssertionError('unrelated replacement GLB was used for preserved geometry')
    for actual,wanted in zip(projection_geometry(surface,source,True),expected):
        np.testing.assert_array_equal(actual,wanted)
    np.savez(root/'surfaces.npz',**dict(geometry,polygon_ids=polygons+17))
    try:
        projection_geometry(SimpleNamespace(mesh=load(root,faces)),source,True)
    except ValueError as error:
        assert '原 UV' in str(error)
    else:
        raise AssertionError('invalid legacy polygon ID was accepted')
`],{cwd:new URL('..',import.meta.url)});
});

test('native triplanar tiles preserve hard-axis IDs, mixed precision, tangent slopes and alpha',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
from itertools import product
from types import SimpleNamespace
import numpy as np
from tests.python_reference.fill_projection import projected_channels
from tests.python_reference.model_glb import normalize
from tests.python_reference.paint_kernel import fill_geometry_kernel, fill_plane_kernel

native=fill_geometry_kernel()
if native is None or fill_plane_kernel() is None:
    print('unbuilt')
    raise SystemExit(0)

def reference_frame(surface, geometry, ids, settings):
    sx,sy,sz=np.sin(np.radians(settings['rotation']))
    cx,cy,cz=np.cos(np.radians(settings['rotation']))
    basis=np.float32([[cz*cy,cz*sy*sx-sz*cx,cz*sy*cx+sz*sx],
                      [sz*cy,sz*sy*sx+cz*cx,sz*sy*cx-cz*sx],[-sy,cy*sx,cy*cx]])
    shading,gradients,tangents,handed=geometry
    faces=surface.owner[ids]
    points=surface.xyz[ids]
    delta=points-surface.target_triangles[faces,0]
    b,c=np.einsum('nji,ni->jn',gradients[faces],delta)
    corners=shading[faces]
    normal=normalize(corners[:,0]*(1-b-c)[:,None]+corners[:,1]*b[:,None]+corners[:,2]*c[:,None])
    coords=((points-(surface.high+surface.low)*.5)@basis)/(max(np.max(surface.high-surface.low),1e-12)*settings['scale'])
    n=normal@basis
    weights=np.abs(n)
    if settings['blend']==0:
        selected=np.argmax(weights,axis=1)
        weights=np.zeros_like(weights)
        weights[np.arange(len(weights)),selected]=1
    else:
        weights/=np.maximum(weights.max(axis=1,keepdims=True),1e-12)
        confidence=np.clip(3*weights-1,0,1)
        weights**=1/settings['blend']
        weights*=confidence*confidence*(3-2*confidence)
        weights/=np.maximum(weights.sum(axis=1,keepdims=True),1e-12)
    t=tangents[faces]
    t=normalize(t-normal*np.sum(t*normal,axis=1,keepdims=True))@basis
    bitangent=np.cross(n,t)*handed[faces,None]
    def axis(index):
        rows=np.flatnonzero(weights[:,index]>0)
        a,b=(index+1)%3,(index+2)%3
        sign=np.where(n[rows,index]<0,-1.,1.)
        return rows,.5+sign*coords[rows,a],.5+coords[rows,b].astype(np.float64),sign,weights[rows,index]
    return t,bitangent,axis

def reference_blend(frame, count, read):
    tangent,bitangent,project_axis=frame
    values=dict(color=np.zeros((count,3),np.float32),normal=np.zeros((count,3),np.float32),
                roughness=np.zeros(count,np.float32))
    coverage={name:np.zeros(count,np.float32) for name in ('color','normal')}
    for axis in range(3):
        rows,u,v,sign,weight=project_axis(axis)
        for name,sample in read(rows,u,v).items():
            strength=weight
            if name in coverage:
                sample,alpha=sample
                strength=weight*alpha
                coverage[name][rows]+=strength
            field=sample.astype(np.float32,copy=False)
            if name=='normal':
                a,b=(axis+1)%3,(axis+2)%3
                x,y,z=(field*2-1).T
                x=x*sign
                field=np.column_stack((x*tangent[rows,a]+y*tangent[rows,b],
                                       x*bitangent[rows,a]+y*bitangent[rows,b],z))
            values[name][rows]+=field*(strength if name=='roughness' else strength[:,None])
    for name,alpha in coverage.items():
        np.divide(values[name],alpha[:,None],out=values[name],where=alpha[:,None]>0)
    values['normal']=normalize(values['normal'])*.5+.5
    return values,coverage

rng=np.random.default_rng(94)
triangles=np.float32([[[0,0,0],[1,0,0],[0,1,0]]]*3)
gradients=np.float32([[[1,0,0],[0,1,0]]]*3)
shading=rng.uniform(-1,1,(3,3,3)).astype(np.float32)
points=rng.random((1003,3),dtype=np.float32)
points[:,2]=0
ids=rng.permutation(len(points))
for position_type,tangent_type,sample_type,owner_type in product(
        (np.float32,np.float64),(np.float32,np.float64),(np.float32,np.float64),(np.int32,np.int64)):
    s=SimpleNamespace(owner=np.arange(len(points),dtype=owner_type)%3,xyz=points.astype(position_type),
                      target_triangles=triangles,low=np.float32([0,-.125,0]),high=np.float32([.9,1,.75]))
    tangents=np.array([[1,0,.255],[0,1,0],[-1,0,.375]],dtype=tangent_type)
    geometry=shading,gradients,tangents,np.float32([1,-1,1])
    for array in (*geometry,s.owner,s.xyz,triangles):
        array.flags.writeable=False
    def read(rows,u,v):
        mix=(u*v)%1
        rgba=np.stack((u%1,v%1,mix),axis=1).astype(sample_type)
        alpha=np.where(rows%5==0,0,v%1).astype(sample_type)
        return dict(color=(rgba,alpha),normal=(rgba,alpha[::-1]),roughness=mix.astype(sample_type))
    for mix in (0,.04,.35,1):
        settings=dict(scale=1.137,rotation=[22,-16,35],blend=mix)
        expected=reference_frame(s,geometry,ids,settings)
        actual=native(s,geometry,ids,settings['rotation'],settings['scale'],mix,True)
        precision=np.result_type(position_type,tangent_type)
        for a,b in zip(actual[:2],expected[:2]):
            assert a.dtype==precision
            np.testing.assert_allclose(a,b,rtol=1e-6,atol=2e-7)
        for axis in range(3):
            rows,u,v,sign,strength=actual[2](axis)
            ref_rows,ref_u,ref_v,ref_sign,ref_strength=expected[2](axis)
            np.testing.assert_array_equal(rows,ref_rows)
            np.testing.assert_array_equal(sign,ref_sign)
            assert strength.dtype==position_type
            if mix==0:
                np.testing.assert_array_equal(strength,ref_strength)
            np.testing.assert_allclose([u,v,strength],[ref_u,ref_v,ref_strength],rtol=5e-6,atol=1e-7)
        args=(s,geometry,ids,settings,['color','roughness','normal'],read)
        for result,reference in zip(projected_channels(*args),reference_blend(expected,len(ids),read)):
            assert result.keys()==reference.keys()
            for key in result:
                np.testing.assert_allclose(result[key],reference[key],rtol=5e-6,atol=6e-7,
                                           err_msg=(position_type,tangent_type,sample_type,mix,key))
bad=s.owner.copy()
bad[0]=len(triangles)
s.owner=bad
for invalid in (0,len(points)):
    try:
        native(s,geometry,np.array([ids[0],invalid]),[0,0,0],1,.5,True)
    except ValueError as error:
        assert '原 UV 图集索引' in str(error)
    else:
        raise AssertionError('invalid texel or face escaped the native boundary')
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for triplanar accumulation checks');
  else if(result!=='native')throw Error(result);
});

test('UV gutter copies complete texels and never writes protected, overlapping or occupied atlas cells',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
from tests.python_reference.fill_projection import extend_uv_gutter
import numpy as np
shape=(7,11);owner=np.full(shape,-1,int);owner[2:5,2:4]=0;owner[2:5,7:9]=1
owner[3,5]=2
protected=np.zeros(shape,bool);protected[2,5]=True
conflict=np.zeros(shape,bool);conflict[4,5]=True
allowed=(owner>=0)&(owner!=2)
buf=np.zeros((*shape,6),np.uint8);buf[owner==0]=[15,88,232,194,127,236];buf[owner==1]=[220,99,33,61,128,236]
raw=buf.copy()
extend_uv_gutter(owner.ravel(),allowed.ravel(),protected.ravel(),conflict.ravel(),shape,1,buf.reshape(-1,6),raw.reshape(-1,6))
np.testing.assert_array_equal(buf,raw)
np.testing.assert_array_equal(buf[3,4],buf[3,3]);np.testing.assert_array_equal(buf[3,6],buf[3,7])
assert np.all(buf[2:5,5]==0) and np.all(buf[0]==0)
assert np.all(buf[owner==0]==[15,88,232,194,127,236]) and np.all(buf[owner==1]==[220,99,33,61,128,236])
`],{cwd:new URL('..',import.meta.url)});
});

test('native UV gutter preserves donor priority, blockers and atlas bytes over multiple rings',t=>{
  const result=execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np
from tests.python_reference.fill_projection import extend_uv_gutter
from tests.python_reference.paint_kernel import uv_gutter_kernel
from tests.material_kernel_reference import extend_uv_gutter_reference

native=uv_gutter_kernel()
if native is None:
    print('unbuilt')
    raise SystemExit(0)
rng=np.random.default_rng(25)
for shape in ((1,1),(1,50),(23,1),(4,7),(63,57),(135,204)):
    count=np.prod(shape)
    for occupancy in (.07,.42,.91):
        owner=np.where(rng.random(count)<occupancy,rng.integers(0,11,count),-1).astype(np.int32)
        protected=rng.random(count)<.08
        conflict=rng.random(count)<.09
        allowed=(owner>=0)&~protected&~conflict
        layers=[rng.integers(0,256,(count,stride),dtype=np.uint8) for stride in (6,14,15)]
        blocked=(owner>=0)|protected|conflict
        for radius in (0,1,4,32):
            reference=[layer.copy() for layer in layers]
            extend_uv_gutter_reference(owner,allowed,protected,conflict,shape,radius,*reference)
            for dtype in (np.int32,np.int64):
                actual=[layer.copy() for layer in layers]
                indices=owner.astype(dtype)
                if dtype==np.int64:
                    indices[indices>=0]+=1<<36
                indices.flags.writeable=False
                extend_uv_gutter(indices,allowed,protected,conflict,shape,radius,*actual)
                for src,old,new in zip(layers,reference,actual):
                    np.testing.assert_array_equal(new,old,err_msg=(shape,occupancy,radius,src.shape[1],dtype))
                    np.testing.assert_array_equal(new[blocked],src[blocked])

owner=np.array([6,-1,7],np.int32)
allowed=owner>=0
mask=np.zeros(3,bool)
color=np.array([[4,5,6,255],[0,0,0,0],[97,98,99,255]],np.uint8)
extend_uv_gutter(owner,allowed,mask,mask,(1,3),1,color)
np.testing.assert_array_equal(color[1],color[0])
print('native')
`],{cwd:new URL('..',import.meta.url),encoding:'utf8'}).trim();
  if(result==='unbuilt')t.skip('build the native paint kernel for UV gutter checks');
  else if(result!=='native')throw Error(result);
});
