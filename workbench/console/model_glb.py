"""Read the static triangle geometry used by the viewport and UV workers."""
import hashlib
import math
from pathlib import Path

import numpy as np

from paint_glb import glb_binary, glb_parts, write_glb
from paint_kernel import glb_scene_kernel


def checksum(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def names(items, prefix):
    used = set()
    for index, item in enumerate(items):
        value = item.get('name')
        value = ''.join(c for c in value if ord(c) >= 32 and ord(c) != 127).strip()[:220] if isinstance(value,str) else ''
        base = value if value and value not in ('constructor','prototype','__proto__') else f'{prefix} {index+1}'
        value = base
        counter = 1
        while value in used:
            counter += 1
            value = f'{base} ({counter})'
        used.add(value)
        item['name'] = value
        if prefix == '材质':
            item.setdefault('extras', {})['sourceMaterial'] = value


def normalize(vector):
    return vector / np.maximum(np.linalg.norm(vector,axis=-1,keepdims=True),1e-20)


def rotation_matrix(x,y,z,w):
    return np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
                     [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                     [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])


def local_trs(matrix):
    # The viewport decomposes each edited local matrix to position, rotation and scale.
    # This also handles the shear produced by world-space rotation under a scaled parent.
    basis = matrix[:3,:3]
    scale = np.linalg.norm(basis,axis=0)
    if np.linalg.det(basis)<0:
        scale[0] = -scale[0]
    r = basis/scale
    trace = np.trace(r)
    if trace>0:
        size = 2*math.sqrt(trace+1)
        quaternion = [(r[2,1]-r[1,2])/size,(r[0,2]-r[2,0])/size,(r[1,0]-r[0,1])/size,size/4]
    else:
        diagonal = r.diagonal()
        i = 2-int(np.argmax(diagonal[::-1]))
        j,k = (i+1)%3,(i+2)%3
        size = 2*math.sqrt(1+diagonal[i]-diagonal[j]-diagonal[k])
        quaternion = [0,0,0,(r[k,j]-r[j,k])/size]
        quaternion[i],quaternion[j],quaternion[k] = size/4,(r[j,i]+r[i,j])/size,(r[k,i]+r[i,k])/size
    result = matrix.copy()
    result[:3,:3] = rotation_matrix(*quaternion)*scale
    return result


def index(items, key):
    if type(key) is not int or not 0 <= key < len(items):
        raise ValueError('GLB 引用超出范围')
    return items[key]


def authored_groups(entry, key, count):
    extras = entry.get('extras')
    groups = extras.get(key) if isinstance(extras,dict) else None
    if groups is not None and (not isinstance(groups,list) or len(groups)!=count or
            any(type(value) is not int or not 0<=value<count for value in groups)):
        raise ValueError('GLB 建模拓扑标记无效')
    return groups


class Model:
    def __init__(self, file, registration=False):
        self.scene,self.binary,metadata = glb_parts(Path(file).read_bytes())
        plan = glb_scene_kernel()
        if plan is None:
            raise ValueError('读取 GLB 场景需要新版 Rust 内核，请重新构建原生库或更新桌面版')
        nodes,primitives,self.root_ids,fallback,self.triangle_count = plan(metadata,registration)
        scene = self.scene
        self.default_material_index = fallback if fallback>=0 else None
        if registration:
            names(scene['nodes'],'物体')
            names(scene.setdefault('materials',[]),'材质')
            if fallback>=0:
                scene['materials'].append({})
                names(scene['materials'],'材质')
                for mesh in scene['meshes']:
                    for primitive in mesh['primitives']:
                        primitive.setdefault('material',fallback)

        self.nodes = {key:dict(parent=parent if parent>=0 else None,local=local,
                               name=scene['nodes'][key].get('name') or f'Node {key}')
                      for key,parent,local in nodes}
        self.primitives = []
        self.accessors = {}
        for node,mesh,part,position,indices,uv,normal,material in primitives:
            positions = self.accessor(position,'VEC3')
            raw = self.accessor(indices,'SCALAR').ravel() if indices>=0 else np.arange(len(positions))
            if raw.dtype.kind not in 'iu' or raw.min()<0 or raw.max()>=len(positions):
                raise ValueError('GLB 三角形索引无效')
            texcoords = self.accessor(uv,'VEC2') if uv>=0 else None
            normals = self.accessor(normal,'VEC3') if normal>=0 else None
            if any(values is not None and len(values)!=len(positions) for values in (texcoords,normals)):
                raise ValueError('GLB 顶点、法线或 UV 数量不一致')
            slot = scene['materials'][material] if material>=0 else {}
            label = slot.get('extras',{}).get('sourceMaterial') or slot.get('name','(none)')
            self.primitives.append(dict(node=node,key=f'{mesh}:{part}',positions=positions.astype(float),
                indices=raw.reshape(-1,3),uv=texcoords,normals=normals,label=label,material=slot,
                position_accessor=position))

    def accessor(self, key, kind):
        if (key,kind) in self.accessors:
            return self.accessors[key,kind]
        entry = index(self.scene['accessors'],key)
        if entry['type'] != kind or 'sparse' in entry:
            raise ValueError('GLB 顶点数据格式无效或使用了稀疏访问器')
        view = index(self.scene['bufferViews'],entry['bufferView'])
        if view.get('buffer',0) != 0 or view.get('extensions',{}).get('EXT_meshopt_compression'):
            raise ValueError('请使用内嵌未压缩的 GLB 网格')
        columns = {'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}[kind]
        values = glb_binary()[2](self.binary,entry,view,columns)
        self.accessors[key,kind] = values
        return values

    def uv_digest(self):
        digest = hashlib.sha256()
        for primitive in self.primitives:
            digest.update(np.asarray([primitive['node']],dtype='<u4').tobytes())
            digest.update(primitive['indices'].astype('<u4').tobytes())
            if primitive['uv'] is not None:
                digest.update(primitive['uv'].astype('<f4').tobytes())
        return digest.hexdigest()

    def topology(self):
        entries,starts,polygon,vertex = {},{},0,0
        for primitive in self.primitives:
            key = primitive['key']
            if key in entries:
                continue
            mesh, primitive_id = map(int,key.split(':'))
            accessor = (mesh,primitive['position_accessor'])
            count,faces = len(primitive['positions']),len(primitive['indices'])
            if accessor not in starts:
                starts[accessor] = vertex
                vertex += count
            start = starts[accessor]
            shared = authored_groups(self.scene['accessors'][accessor[1]],'arachneVertexGroups',count)
            positions = primitive['positions']
            if shared is not None and not np.array_equal(positions,positions[shared]):
                raise ValueError('GLB 建模顶点组包含不同位置的顶点')
            mesh_primitive = self.scene['meshes'][mesh]['primitives'][primitive_id]
            groups = authored_groups(mesh_primitive,'arachneFaceGroups',faces)
            entries[key] = dict(vertices=[start+i for i in shared] if shared is not None else list(range(start,start+count)),
                                polygons=[polygon+i for i in groups] if groups is not None else list(range(polygon,polygon+faces)))
            polygon += faces
        return entries

    def worlds(self):
        world = {}
        for key,node in self.nodes.items():
            world[key] = world[node['parent']] @ node['local'] if node['parent'] is not None else node['local']
        return world

    def edit(self, steps):
        for step in steps:
            if step.get('type') == 'vertexPositions':
                for target in step['targets']:
                    primitive = self.primitives[target['mesh']]
                    primitive['positions'][target['vertices']] = np.asarray(
                        target['positions'],dtype=np.float32).reshape(-1,3)
                    primitive['normals'] = None
                continue
            delta = np.asarray(step['matrix'],dtype=float).reshape(4,4).T
            worlds = self.worlds()
            for target in step['targets']:
                if 'id' in target:
                    key = target['id']
                    node = self.nodes[key]
                    parent = worlds.get(node['parent'],np.eye(4))
                    node['local'] = local_trs(np.linalg.solve(parent,delta @ worlds[key]))
                else:
                    primitive = self.primitives[target['mesh']]
                    positions = primitive['positions']
                    ids = target['vertices']
                    world = worlds[primitive['node']]
                    matrix = np.linalg.solve(world,delta @ world)
                    positions[ids] = (positions[ids] @ matrix[:3,:3].T + matrix[:3,3]).astype(np.float32)
                    primitive['normals'] = None

    def save(self, file):
        write_glb(file,self.scene,self.binary)
