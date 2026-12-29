import {graphPlan} from './public/geometry-graph.mjs';
import {BufferGeometry,Float32BufferAttribute,Vector3,CatmullRomCurve3} from 'three';
import {MeshBVH} from 'three-mesh-bvh';
import {modelTools} from './public/uv-selection-geometry.mjs';
import {blendData} from './mesh-corner-data.mjs';
import {edgeKey,polygonNormal,triangles,worldMatrix} from './mesh-glb.mjs';
import {editMesh} from './mesh-operators.mjs';

import {generateInstances} from './geometry-nodes.mjs';

export const surfaceModifiers=['geometryNodes','autoBevel','shrinkwrap','decimate','curveDeform'];

export function modifierParameters(op,viewer){
  const {type}=op;
  if(type==='geometryNodes'){
    if(op.graph?.version===2)graphPlan(op.graph,viewer);
    else if(!Array.isArray(op.graph)||!op.graph.length||op.graph.length>128)throw Error('几何节点无效');
    return {graph:structuredClone(op.graph),shared:op.shared===true};
  }
  if(['difference','union','intersection'].includes(type)){
    const cutters=op.cutters??[op.cutter];
    if(!Array.isArray(cutters)||!cutters.length||cutters[0]!==op.cutter||new Set(cutters).size!==cutters.length||
       cutters.some(n=>!Number.isSafeInteger(n)||n<0||n===op.node))throw Error('请选择不重复的切割物体');
    return {repair:op.repair===true,cutters,tolerant:op.tolerant===true};
  }
  if(type==='subdivide'){
    const levels=op.viewportLevels??op.count;
    if(!Number.isInteger(op.count)||op.count<1||op.count>3||!Number.isInteger(levels)||levels<0||levels>3)
      throw Error('视口细分应为 0 至 3 级，渲染细分应为 1 至 3 级');
    return op.viewportLevels==null?{}:{viewportLevels:levels};
  }
  if(type==='mirror')return {clip:op.clip===true,flip:op.flip===true};
  if(type==='autoBevel'){
    const angle=op.angle??30,profile=op.profile??.5;
    if(!Number.isFinite(angle)||angle<0||angle>180||!(Number.isFinite(op.mm)&&op.mm>0)||
      !Number.isFinite(profile)||profile<.01||profile>.99)throw Error('倒角参数无效');
    return {angle,profile,clampOverlap:op.clampOverlap!==false};
  }
  if(type==='curveDeform'){
    const angle=op.angle??45,control=op.control??null;
    if(!['X','Y','Z'].includes(op.axis)||!Number.isFinite(angle)||Math.abs(angle)>360||
      control!==null&&(!Array.isArray(control)||control.length!==2||!control.every(Number.isFinite)))throw Error('曲线参数无效');
    return {angle,control};
  }
  if(type==='decimate'&&!(Number.isFinite(op.factor)&&op.factor>0&&op.factor<=1))throw Error('简化比例无效');
  if(type==='shrinkwrap'&&(!Number.isFinite(op.mm??0)||!Number.isSafeInteger(op.cutter)||op.node===op.cutter))throw Error('请选择其他物体作为缩裹目标');
  return {};
}

// Bisect first, sharing cut vertex IDs while retaining independent UV corners.
export function clipMirror(mesh,axis,origin,flip,keepAttributes=false,record){
  const intersections=new Map(),onPlane=new Set();
  const side=c=>(c.p[axis]-origin)*(flip?-1:1);
  for(const [id,f] of mesh.faces){
    if(f.every(c=>side(c)<=1e-10)){mesh.faces.delete(id);continue;}
    if(f.every(c=>side(c)>1e-10))continue;
    const out=[];
    f.forEach((a,i)=>{
      const b=f[(i+1)%f.length],x=side(a),y=side(b);
      if(Math.abs(x)<=1e-10){
        const p=a.p.clone();p[axis]=origin;onPlane.add(a.id);out.push({...a,p});
      }else if(x>0)out.push(a);
      if(x>1e-10&&y< -1e-10||x< -1e-10&&y>1e-10){
        const key=edgeKey(a.id,b.id),t=x/(x-y);
        if(!intersections.has(key)){
          const p=a.p.clone().lerp(b.p,t);p[axis]=origin;
          intersections.set(key,{id:mesh.nextVertex++,p});
        }
        const cut=intersections.get(key);onPlane.add(cut.id);
        // Interpolate per face corner, including across split normal seams.
        const n=keepAttributes&&a.n&&b.n?a.n.clone().lerp(b.n,t):null;
        out.push({...cut,uv:a.uv.clone().lerp(b.uv,t),n:n&&n.lengthSq()>1e-20?n.normalize():null,
          extra:a.extra&&blendData([a.extra,b.extra],[1-t,t])});
        if(record)record(out.at(-1),a,b,t);
      }
    });
    // Snapping existing plane vertices alone leaves the original loop intact.
    if(keepAttributes&&f.sourceTriangles&&f.every(c=>side(c)>=-1e-10))out.sourceTriangles=f.sourceTriangles;
    triangles(out);mesh.faces.set(id,out);
  }
  if(!mesh.faces.size)throw Error('裁切会清空材质分区，请翻转方向或调整平面');
  for(const field of ['seams','sharpEdges'])if(mesh[field]?.length){
    const live=new Set();
    for(const face of mesh.faces.values())for(const c of face)live.add(c.id);
    mesh[field]=mesh[field].flatMap(([a,b])=>{
      if(live.has(a)&&live.has(b))return [[a,b]];
      const cut=intersections.get(edgeKey(a,b));
      return cut?[[live.has(a)?a:b,cut.id]]:[];
    });
  }
  return onPlane;
}

export function reduce(mesh,ratio,curvature=0,features=false){
  if(ratio===1)return;
  const points=[],ids=new Map(),refs=[],rows=[],locked=new Set();
  const protect=new Set([...(mesh.seams??[]),...(mesh.sharpEdges??[])].flat());
  const slots=mesh.slots&&[];
  for(const [id,f] of mesh.faces){
    const face=f.map(c=>{
      if(!ids.has(c.id)){
        ids.set(c.id,points.push(c.p.toArray())-1);refs.push(c);
      }
      const i=ids.get(c.id),other=refs[i];
      if(protect.has(c.id)||!other.uv.equals(c.uv)||other.n&&c.n&&other.n.dot(c.n)<.9999||
        JSON.stringify(other.extra)!==JSON.stringify(c.extra))locked.add(i);
      return i;
    });
    for(const t of triangles(f)){rows.push(t.map(i=>face[i]));slots?.push(mesh.slots.get(id));}
  }
  if(features){
    const normals=new Map();
    for(const f of mesh.faces.values()){
      const normal=polygonNormal(f);
      f.forEach((c,j)=>{
        const b=f[(j+1)%f.length],key=edgeKey(c.id,b.id),prev=normals.get(key);
        if(prev&&prev.dot(normal)<.707107){locked.add(ids.get(c.id));locked.add(ids.get(b.id));}
        else normals.set(key,normal);
      });
    }
  }
  const result=modelTools({mode:'simplify',points,triangles:rows,slots,ratio,curvature,locked:[...locked]});
  if(result.faces===rows.length)return;
  const faces=new Map();
  for(const [id,f] of mesh.faces){
    for(const t of triangles(f)){
      const tri=t.map(j=>{
        const c=f[j],i=ids.get(c.id),parent=result.parent[i];
        return i===parent?c:{...refs[parent],n:null};
      });
      if(new Set(tri.map(c=>c.id)).size!==3)continue;
      const child=faces.has(id)?mesh.nextFace++:id;
      mesh.slots?.set(child,mesh.slots.get(id));
      polygonNormal(tri);faces.set(child,tri);
    }
  }
  mesh.faces=faces;
}

function angleEdges(mesh,angle){
  const edges=new Map(),rows=new Map(),selected=[];
  mesh.renderIds.forEach((id,i)=>rows.set(id,i));
  const limit=Math.cos(angle*Math.PI/180);
  for(const f of mesh.faces.values()){
    const n=polygonNormal(f);
    f.forEach((a,i)=>{
      const b=f[(i+1)%f.length],key=edgeKey(a.id,b.id),prev=edges.get(key);
      if(prev&&prev.dot(n)<limit-1e-10)selected.push(rows.get(a.id),rows.get(b.id));
      edges.set(key,n);
    });
  }
  // Give each incident strip its own triangle when several selected
  // edges meet on the same imported triangle. Preserve its outside edges.
  const keys=new Set();
  for(let i=0;i<selected.length;i+=2)keys.add(edgeKey(mesh.renderIds[selected[i]],mesh.renderIds[selected[i+1]]));
  for(const [id,f] of mesh.faces){
    if(f.length!==3||f.filter((c,j)=>keys.has(edgeKey(c.id,f[(j+1)%3].id))).length<2)continue;
    const weights=[1/3,1/3,1/3];
    const center={id:mesh.nextVertex++,n:null,p:f[0].p.clone().add(f[1].p).add(f[2].p).divideScalar(3),
      uv:f[0].uv.clone().add(f[1].uv).add(f[2].uv).divideScalar(3),
      extra:f[0].extra&&blendData(f.map(c=>c.extra),weights)};
    f.forEach((c,j)=>mesh.faces.set(j?mesh.nextFace++:id,[c,f[(j+1)%3],center]));
  }
  return selected;
}

function wrap(op,{doc,part,primitiveCount,hidden}){
  const node=op.cutter;
  if(doc.nodes[node]?.mesh==null||hidden.has(node)||node===op.node)throw Error('缩裹目标无效');
  const world=worldMatrix(doc,op.node),toWorld=worldMatrix(doc,node);
  // The BVH uses float32 positions. Remove the common origin before
  // conversion while keeping both meshes in the same world-space metric.
  if(op.targetRelative){
    const origin=new Vector3().setFromMatrixPosition(toWorld);
    world.setPosition(new Vector3().setFromMatrixPosition(world).sub(origin));
    toWorld.setPosition(0,0,0);
  }
  const inverse=world.clone().invert();
  // Mirroring reverses triangle winding, but not the outside of the solid.
  const offset=(op.targetRelative&&toWorld.determinant()<0?-1:1)*(op.mm??0)/1000;
  const positions=[];
  for(let i=0;i<primitiveCount(node);i++){
    for(const f of part(node,i).faces.values())for(const tri of triangles(f))for(const j of tri)
      positions.push(...f[j].p.clone().applyMatrix4(toWorld).toArray());
  }
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
  const bvh=new MeshBVH(geometry,{indirect:true});
  return p=>{
    const hit=bvh.closestPointToPoint(p.clone().applyMatrix4(world));
    if(!hit)throw Error('缩裹未找到目标表面');
    const q=hit.point;
    if(op.mm){
      const v=i=>new Vector3().fromArray(positions,9*hit.faceIndex+3*i),a=v(0);
      q.addScaledVector(v(1).sub(a).cross(v(2).sub(a)).normalize(),offset);
    }
    return q.applyMatrix4(inverse);
  };
}

function deform(inputs,op,context){
  if(op.copyTriangles&&op.type==='curveDeform'&&(op.control?op.control.every(v=>v===0):op.angle===0))return;
  const points=[],ids=new Map();
  for(const mesh of inputs)for(const face of mesh.faces.values())for(const c of face)
    if(!ids.has(c.p))ids.set(c.p,points.push(c.p.toArray())-1);
  const axis=['X','Y','Z'].indexOf(op.axis),b=(axis+1)%3;
  // Both a circular bend and the spline arc length depend on physical
  // dimensions. Keep axis signs local, like the array and mirror controls.
  const scale=op.metricBend&&new Vector3().setFromMatrixScale(worldMatrix(context.doc,op.node));
  if(scale)for(const p of points){
    p[axis]*=scale.getComponent(axis);
    p[b]*=scale.getComponent(b);
  }
  let result;
  if(op.type==='shrinkwrap'){
    const project=wrap(op,context);
    result=points.map(q=>project(new Vector3(...q)));
  }else if(op.control){
    const lo=points.reduce((m,q)=>Math.min(m,q[axis]),Infinity),hi=points.reduce((m,q)=>Math.max(m,q[axis]),-Infinity);
    if(hi-lo<1e-12)throw Error('变形轴上没有跨度');
    const curve=new CatmullRomCurve3([0,...op.control,0].map((d,i)=>new Vector3(lo+(hi-lo)*i/3,d/1000,0)));
    result=points.map(q=>{
      const u=(q[axis]-lo)/(hi-lo),p=curve.getPointAt(u),t=curve.getTangentAt(u);
      const r=q.slice();r[axis]=p.x-t.y*q[b];r[b]=p.y+t.x*q[b];return new Vector3(...r);
    });
  }else result=modelTools({mode:'bend',points,axis,angle:op.angle,legacy_bend:!op.metricBend}).map(q=>new Vector3(...q));
  if(scale)for(const p of result){
    p.setComponent(axis,p.getComponent(axis)/scale.getComponent(axis));
    p.setComponent(b,p.getComponent(b)/scale.getComponent(b));
  }
  const offset=new Vector3(),delta=new Vector3(),moved=c=>result[ids.get(c.p)];
  for(const mesh of inputs)for(const [id,face] of mesh.faces){
    // Projection can be a pure translation. Flattening its authored split
    // normals, or changing its diagonal, alters shading on an unchanged face.
    offset.subVectors(moved(face[0]),face[0].p);
    const translated=op.copyTriangles&&face.every(c=>delta.subVectors(moved(c),c.p).equals(offset));
    const f=face.map(c=>({...c,p:moved(c),n:translated?c.n:null}));
    polygonNormal(f);
    if(op.copyTriangles&&face.length>3){
      f.sourceTriangles=face.sourceTriangles??triangles(face);
      if(!translated)for(const tri of f.sourceTriangles)polygonNormal(tri.map(i=>f[i]));
    }else triangles(f);
    mesh.faces.set(id,f);
  }
}

export function applySurfaceModifier(op,context){
  const {doc,primitiveCount,part,reserveAtlas,indexSelection,transform}=context;
  const inputs=Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
  let width;
  if(op.type==='geometryNodes')generateInstances(inputs,op,context);
  else if(op.type==='curveDeform'||op.type==='shrinkwrap')deform(inputs,op,context);
  else for(const [i,mesh] of inputs.entries()){
    if(op.type==='decimate'){reduce(mesh,op.factor);continue;}
    const metric=worldMatrix(doc,op.node).setPosition(0,0,0);
    transform(mesh,metric);
    const edge=angleEdges(mesh,op.angle);
    if(edge.length){
      reserveAtlas(op.node,i,mesh);
      const value=editMesh(mesh,{...op,type:'bevel',edge,localStrip:true,openStrip:true,angleStrip:true});
      width=Math.min(width??Infinity,value);
    }
    transform(mesh,metric.invert());
  }
  if(op.type==='autoBevel'&&width===undefined)throw Error('没有达到指定夹角的边，请减小最小夹角');
  for(const mesh of inputs)indexSelection(mesh);
  return width;
}
