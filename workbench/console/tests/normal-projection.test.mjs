import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {pythonExecutable} from '../python-runtime.mjs';

test('projection uses the first front-facing hit within range and the mirrored low mesh authored tangent frame',()=>{
  execFileSync(pythonExecutable(),['-B','-c',`
import tempfile
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from model_glb import Model
from normal_projection import HighSurface,authored_frames
from model_surface import surface
from paint_glb import write_glb
p=np.array([[-1,0,-1],[0,0,1],[1,0,-1]],dtype='<f4')
tangent=np.tile([0.,0.,1.,-1.],(3,1)).astype('<f4')
layers=[(0,[0,1,0]),(.2,[.48,.8,.36]),(.3,[0,-1,0])]
views=[];accessors=[];data=bytearray()
def attr(array):
 a=np.array(array,dtype='<f4')
 views.append(dict(buffer=0,byteOffset=len(data),byteLength=a.nbytes)); data.extend(a.tobytes())
 accessors.append(dict(bufferView=len(views)-1,componentType=5126,count=len(a),type='VEC'+str(a.shape[1])))
 return len(accessors)-1
mesh=[dict(attributes=dict(POSITION=attr(p+[0,y,0]),NORMAL=attr([n]*3),TANGENT=attr(tangent),TEXCOORD_0=attr([[0,0],[.5,1],[1,0]]))) for y,n in layers]
scene=dict(asset=dict(version='2.0'),scene=0,scenes=[dict(nodes=[0])],nodes=[dict(mesh=0,scale=[-1,1,1])],
 meshes=[dict(primitives=mesh)],bufferViews=views,accessors=accessors,buffers=[dict(byteLength=len(data))])
with tempfile.TemporaryDirectory() as d:
 file=Path(d)/'stack.glb';write_glb(file,scene,data);model=Model(file);high=HighSurface(model)
 geometry=surface(model)
 low=SimpleNamespace(target_triangles=geometry.points[:1],uv_shape=(1,3),ids=np.arange(3,dtype=np.int32),
                     owner=np.zeros(3,np.int32),xyz=np.array([[0,0,.4],[0,0,.15],[0,0,-.1]]))
 frames=authored_frames(file,(),geometry.objects,geometry.polygons)
 np.testing.assert_array_equal(frames,np.broadcast_to([0,-1,0,1],frames.shape))
 rows=np.array([2,0])
 np.testing.assert_array_equal(authored_frames(file,(),geometry.objects[rows],geometry.polygons[rows]),frames[rows])
 pixels,hits=high.bake(low,geometry.shading[:1],geometry.uv[:1],frames[:1],0.,.6)
 assert hits==2
 # Mirroring flips the authored tangent's handedness. The first texel
 # selects the .2 plane; the closer .3 plane faces away from the ray.
 np.testing.assert_allclose(pixels[0,0],[173,66,229.5],atol=.5)
 np.testing.assert_array_equal(pixels[0,1:],[[128,128,255],[128,128,255]])
 assert high.bake(low,geometry.shading[:1],geometry.uv[:1],frames[:1],0.,.05)[1]==0
`],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});
