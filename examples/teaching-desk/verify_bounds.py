#!/usr/bin/env python3
"""Independently verify final native GLB vertex positions in world space."""
import argparse, math, json, struct
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('stages',type=Path,nargs='?',default=Path(__file__).resolve().parent/'stages')
a=p.parse_args();d=a.stages
eps=2e-6
def parse(path):
    raw=path.read_bytes();n,t=struct.unpack_from('<II',raw,12);assert t==0x4e4f534a
    doc=json.loads(raw[20:20+n]);n2,t2=struct.unpack_from('<II',raw,20+n);assert t2==0x004e4942
    binary=raw[28+n:28+n+n2]
    bounds={}
    for node in doc['nodes']:
        assert 'children' not in node or not node['children']
        if 'mesh' not in node: continue
        assert 'matrix' not in node
        r=node.get('rotation',[0,0,0,1]);assert all(abs(r[i])<eps for i in range(3)) and abs(r[3]-1)<eps
        scale=node.get('scale',[1,1,1]);pos=node.get('translation',[0,0,0]);pts=[]
        for prim in doc['meshes'][node['mesh']]['primitives']:
            acc=doc['accessors'][prim['attributes']['POSITION']]
            v=doc['bufferViews'][acc['bufferView']]
            assert acc['componentType']==5126 and acc['type']=='VEC3'
            base=v.get('byteOffset',0)+acc.get('byteOffset',0);stride=v.get('byteStride',12)
            for i in range(acc['count']):
                local=struct.unpack_from('<fff',binary,base+i*stride)
                pts.append([local[j]*scale[j]+pos[j] for j in range(3)])
        bounds[node['name']]=[[min(v[j] for v in pts) for j in range(3)],[max(v[j] for v in pts) for j in range(3)]]
    return bounds
def near(a,b): assert abs(a-b)<eps,(a,b)
stages=json.loads((d/'trajectory.json').read_text())
all_stages={}
for st in stages:
    if not st['glb']:continue
    b=parse(d/st['glb']);assert len(b)==st['partCount']
    all_stages[st['glb']]=b
    source=json.loads((d/st['source']).read_text())
    for piece in source['parts']:
        lo,hi=b[piece['name']]
        for j in range(3):
            near(lo[j],piece['position'][j]-piece['size'][j]/2)
            near(hi[j],piece['position'][j]+piece['size'][j]/2)
b=all_stages['07.glb']; top=b['Top']; near(top[0][1],.72); near(top[1][1],.765)
contacts={}
for name,(lo,hi) in b.items():
    if name.startswith('Leg-'):
        near(lo[1],0);near(hi[1],top[0][1])
        assert all(top[0][axis] < lo[axis] and hi[axis] < top[1][axis] for axis in [0,2])
        contacts[name]={'bottomM':lo[1],'topM':hi[1],'tabletopGapM':top[0][1]-hi[1]}
for name,leg_names,axis in [('Apron-Front',['Leg-FL','Leg-FR'],0),('Apron-Rear',['Leg-RL','Leg-RR'],0),
                          ('Apron-Left',['Leg-RL','Leg-FL'],2),('Apron-Right',['Leg-RR','Leg-FR'],2)]:
    lo,hi=b[name]; near(hi[1],top[0][1]); overlaps=[]
    for leg in leg_names:
        l,h=b[leg]; overlap=min(hi[axis],h[axis])-max(lo[axis],l[axis]); near(overlap,.005)
        overlaps.append(overlap)
    contacts[name]={'intentionalAxialOverlapM':overlaps,'tabletopGapM':top[0][1]-hi[1]}
for t in stages[2].get('transition',[]):
    lo,hi=parse(d/t['glb'])['Top']
    for j in range(3):
        near(hi[j]-lo[j],t['size'][j]);near((lo[j]+hi[j])/2,t['position'][j])
report={'status':'PASS','maxToleranceM':eps,'stages':all_stages,'assemblyContactAabb':contacts,
        'transitionsChecked':len(stages[2].get('transition',[])),
        'scope':'Computed true binary POSITION vertex extrema transformed by native node translation/scale; identity rotations asserted. AABB contact/overlap only, not complete triangle intersection test.'}
(d/'geometry-verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print('PASS:',len(all_stages),'native stages; final 9 components; all four feet and top; 5mm apron contact; transitions',report['transitionsChecked'])
