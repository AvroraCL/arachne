import json,struct,numpy as np
from pathlib import Path
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
p=Path(__file__).resolve().parent
def parse(file,names):
 b=file.read_bytes(); l=struct.unpack_from('<I',b,12)[0]; d=json.loads(b[20:20+l]); pos=[];tris=0; detail={}
 for n in d['nodes']:
  if n.get('name') not in names:continue
  for prim in d['meshes'][n['mesh']]['primitives']:
   a=d['accessors'][prim['attributes']['POSITION']];v=d['bufferViews'][a['bufferView']]; off=28+l+v.get('byteOffset',0)+a.get('byteOffset',0)
   xyz=np.ndarray((a['count'],3),dtype='<f4',buffer=b,offset=off,strides=(v.get('byteStride',12),4)).astype(float)
   xyz=Rotation.from_quat(n.get('rotation',[0,0,0,1])).apply(xyz*np.array(n.get('scale',[1,1,1])))+np.array(n.get('translation',[0,0,0]))
   pos.append(xyz); tris+=d['accessors'][prim['indices']]['count']//3
   detail[n['name']]=[xyz.min(0).tolist(),xyz.max(0).tolist()]
 return np.concatenate(pos),tris,detail
a,at,ad=parse(p/'11.glb',{'ButtonCoral1','ButtonCoral2','ButtonCoral3'})
b,bt,bd=parse(p/'array-coral.glb',{'ButtonCoral1'})
d1=cKDTree(a).query(b)[0];d2=cKDTree(b).query(a)[0]
res=dict(split=dict(vertices=len(a),triangles=at,nodes=len(ad),bounds=ad),array=dict(vertices=len(b),triangles=bt,nodes=len(bd),bounds=bd),split_to_array_max_mm=float(d2.max()*1000),array_to_split_max_mm=float(d1.max()*1000),split_to_array_nonzero=int((d2>1e-6).sum()),array_to_split_nonzero=int((d1>1e-6).sum()))
print(json.dumps(res,indent=2));(p/'array-comparison.json').write_text(json.dumps(res,indent=2))
def getmesh(file,names):
 b=file.read_bytes();l=struct.unpack_from('<I',b,12)[0];d=json.loads(b[20:20+l]); points=[]; triangles=[]
 for n in d['nodes']:
  if n.get('name') not in names:continue
  for prim in d['meshes'][n['mesh']]['primitives']:
   def accessor(i):
    a=d['accessors'][i];v=d['bufferViews'][a['bufferView']]; off=28+l+v.get('byteOffset',0)+a.get('byteOffset',0)
    dt={5126:'<f4',5123:'<u2',5125:'<u4',5121:'u1'}[a['componentType']]
    cols={'VEC3':3,'SCALAR':1}[a['type']];width=np.dtype(dt).itemsize
    return np.ndarray((a['count'],cols),dtype=dt,buffer=b,offset=off,strides=(v.get('byteStride',cols*width),width)).copy()
   xyz=accessor(prim['attributes']['POSITION']).astype(float)
   xyz=Rotation.from_quat(n.get('rotation',[0,0,0,1])).apply(xyz*np.array(n.get('scale',[1,1,1])))+np.array(n.get('translation',[0,0,0]))
   points.append(xyz); triangles.append(xyz[accessor(prim['indices']).reshape(-1,3)])
 return np.concatenate(points),np.concatenate(triangles)
def distance(points,t):
 u=t[:,1]-t[:,0];v=t[:,2]-t[:,0];n=np.cross(u,v); nn=(n*n).sum(1); uv=(u*v).sum(1);uu=(u*u).sum(1);vv=(v*v).sum(1);den=uu*vv-uv**2
 out=[]
 for q in points:
  w=q-t[:,0]; d=(w*n).sum(1);proj=w-n*(d/np.maximum(nn,1e-100))[:,None];wu=(proj*u).sum(1);wv=(proj*v).sum(1)
  s=(vv*wu-uv*wv)/np.maximum(den,1e-100); t0=(uu*wv-uv*wu)/np.maximum(den,1e-100)
  ds=np.where((s>=-1e-10)&(t0>=-1e-10)&(s+t0<=1+1e-10)&(nn>1e-25),d*d/np.maximum(nn,1e-100),np.inf)
  for k in range(3):
   q0=t[:,k];edge=t[:,(k+1)%3]-q0;w=q-q0;param=np.clip((w*edge).sum(1)/np.maximum((edge*edge).sum(1),1e-100),0,1)
   ds=np.minimum(ds,((w-edge*param[:,None])**2).sum(1))
  out.append(np.sqrt(ds.min()))
 return np.array(out)
av,aa=getmesh(p/'11.glb',{'ButtonCoral1','ButtonCoral2','ButtonCoral3'});bv,bb=getmesh(p/'array-coral.glb',{'ButtonCoral1'})
for name,pp,tt,other in [('split_to_array',av,aa,bb),('array_to_split',bv,bb,aa)]:
 vals=distance(np.concatenate([pp,tt.mean(1),(tt+np.roll(tt,1,axis=1)).reshape(-1,3)/2]),other)
 res[name+'_sample_to_surface_max_mm']=float(vals.max()*1000);res[name+'_sample_count']=len(vals)
res['split_area_m2']=float(np.linalg.norm(np.cross(aa[:,1]-aa[:,0],aa[:,2]-aa[:,0]),axis=1).sum()/2)
res['array_area_m2']=float(np.linalg.norm(np.cross(bb[:,1]-bb[:,0],bb[:,2]-bb[:,0]),axis=1).sum()/2)
(p/'array-comparison.json').write_text(json.dumps(res,indent=2));print(json.dumps({k:v for k,v in res.items() if 'sample' in k or 'area' in k},indent=2))
