import {Vector2,Vector3} from 'three';

export function appendRetopology(doc,op,changed){
  const {node,points,quads}=op;
  if(node!==doc.nodes.length||!Array.isArray(points)||!Array.isArray(quads)||!quads.length||
    points.length>100000||quads.length>25000||points.some(p=>!Array.isArray(p)||p.length!==3||!p.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7)))
    throw Error('重拓扑顶点或面无效');
  const faces=new Map(),edges=new Set(),n=Math.ceil(Math.sqrt(quads.length));
  for(const [i,q] of quads.entries()){
    if(!Array.isArray(q)||q.length!==4||new Set(q).size!==4||q.some(v=>!Number.isInteger(v)||!points[v]))throw Error('四边面顶点无效');
    const face=q.map((id,j)=>{
      const key=id+':'+q[(j+1)%4];
      if(edges.has(key))throw Error('请检查重叠面、边方向和非流形边');
      edges.add(key);
      const uv=new Vector2((i%n+([1,2].includes(j)?.96:.04))/n,(Math.floor(i/n)+(j>=2?.96:.04))/n);
      return {id,p:new Vector3(...points[id]),uv};
    });
    const [a,b,c,d]=face.map(v=>v.p);
    const diagonal=c.clone().sub(a);
    if(b.clone().sub(a).cross(diagonal).dot(diagonal.clone().cross(d.clone().sub(a)))<=0)
      throw Error('四边面发生交叉或退化，请按轮廓顺序绘制');
    faces.set(i,face);
  }
  return appendGenerated(doc,node,changed,'重拓扑 '+node,{faces,nextVertex:points.length,nextFace:faces.size});
}

export function appendGenerated(doc,node,changed,name,mesh){
  if(node!==doc.nodes.length)throw Error('生成网格的编号与工程不一致');
  const unique=(items,base)=>{
    const names=new Set(items.map(item=>item.name));
    let label=base;
    for(let i=2;names.has(label);i++)label=base+' ('+i+')';
    return label;
  };
  name=unique(doc.nodes,name);
  let parts;
  if(Array.isArray(mesh))parts=mesh;
  else{
    const materials=doc.materials??=[],label=unique(materials,name+' 材质');
    const material=materials.push({name:label,extras:{sourceMaterial:label},doubleSided:true,pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:.68}})-1;
    parts=[{...mesh,material}];
  }
  const index=doc.meshes.push({name,primitives:parts.map(({material})=>({material}))})-1;
  doc.nodes.push({name,mesh:index});
  (doc.scenes[doc.scene??0].nodes??=[]).push(node);
  parts.forEach((mesh,i)=>changed.set(node+':'+i,{node,i,mesh}));
  return name;
}
