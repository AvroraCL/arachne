// Serializable schema shared by the workbench, modifier stack and mesh worker.
const geom=['几何','geometry'],mask=['选择','field'],count=['数量',6,1,1000000,1],seed=['种子',1,0,4294967295,1];
const move={x:['X (mm)',0],y:['Y (mm)',0],z:['Z (mm)',0]};
const scale=axis=>['缩放 '+axis,1,.00001];
export const columns=['位置 X','位置 Y','位置 Z','法线 X','法线 Y','法线 Z','UV 横向','UV 纵向','索引'];
function node(label,params={},inputs={geometry:geom},output='geometry'){return {label,params,inputs,output};}
export const types={
  source:node('组输入',{},{}),
  line:node('线性阵列',{count,...move,x:['X (mm)',100]}),
  ring:node('环形阵列',{count,radius:['半径 (mm)',100,.001]}),
  scatter:node('表面散布',{count,seed,minDistance:['最小间距 (mm)',0,0],align:['对齐法线',false]},{geometry:geom,density:['密度','field']}),
  transform:node('变换',{...move,rx:['旋转 X (°)',0],ry:['旋转 Y (°)',0],angle:['旋转 Z (°)',0],scale:['整体缩放',1,.00001],sx:scale('X'),sy:scale('Y'),sz:scale('Z')},{geometry:geom,selection:mask,factor:['缩放倍率','field']}),
  randomize:node('随机变化',{seed,angle:['旋转 ±°',30,0],scale:['缩放 ±',.2,0,.999]}),
  offset:node('沿法线偏移',{mm:['距离 (mm)',1]},{geometry:geom,factor:['顶点权重','field']}),
  extrude:node('挤出面',{mm:['距离 (mm)',1],method:['方式','normals',{normals:'沿法线',individual:'独立面',region:'区域'}]},{geometry:geom,selection:mask}),
  boolean:node('网格布尔',{mode:['运算','difference',{difference:'差集',union:'并集',intersection:'交集'}]},{geometry:geom,tool:['切割体','geometry']}),
  subdivide:node('细分曲面',{count:['级别',1,1,3,1]}),
  join:node('合并几何',{}, {geometry:['几何 A','geometry'],other:['几何 B','geometry']}),
  attribute:node('读取属性',{column:['属性',8,Object.fromEntries(columns.entries())]}, {},'field'),
  value:node('数值',{value:['值',1]}, {},'field'),
  math:node('数学运算',{operation:['运算','multiply',{add:'加',subtract:'减',multiply:'乘',divide:'除',greater:'大于',less:'小于',min:'最小值',max:'最大值',power:'幂'}]},{a:['A','field'],b:['B','field']},'field'),
  output:node('组输出',{}, {geometry:geom},null)
};
export function makeNode(type,id,position){
  if(!Object.hasOwn(types,type))throw Error('未知几何节点');
  return {id,type,position,...Object.fromEntries(Object.entries(types[type].params).map(([k,v])=>[k,v[1]]))};
}
export function fromChain(rows=[{type:'line',count:3}]){
  const nodes=[{type:'source'},...rows,{type:'output'}].map((row,i)=>({...makeNode(row.type,'n'+i,[i*292,0]),...row}));
  return {version:2,nodes,links:nodes.slice(1).map(({id},i)=>({from:nodes[i].id,to:id,input:'geometry'}))};
}
export function externalTarget(graph){
  return graph.nodes.some(n=>n.type==='scatter'||n.type==='boolean'&&!graph.links.some(l=>l.to===n.id&&l.input==='tool'));
}
export function graphPlan(graph,viewer,editing=false){
  if(graph?.version!==2||!Array.isArray(graph.nodes)||graph.nodes.length>130||!Array.isArray(graph.links)||graph.links.length>390)throw Error('几何节点图无效或超过 128 个运算节点');
  const nodes=new Map(),inputs=new Map(),ends={};
  for(const n of graph.nodes){
    if(!n||typeof n.id!=='string'||!/^[\w-]{1,64}$/.test(n.id)||nodes.has(n.id)||!Object.hasOwn(types,n.type))throw Error('几何节点类型或编号无效');
    if(!Array.isArray(n.position)||n.position.length!==2||!n.position.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7))throw Error('节点位置无效');
    if(['source','output'].includes(n.type)){
      if(ends[n.type])throw Error('组输入和输出必须唯一');
      ends[n.type]=n.id;
    }
    const {params,label}=types[n.type];
    for(const [k,[name,def,min=-1e7,max=1e7,step]] of Object.entries(params)){
      const v=n[k];
      if(typeof v!==typeof def||(typeof min==='object'?!Object.hasOwn(min,v):
        typeof def==='number'&&(!Number.isFinite(v)||v<min||v>max||step===1&&!Number.isInteger(v))))throw Error(label+'的'+name+'无效');
    }
    nodes.set(n.id,n);inputs.set(n.id,new Map());
  }
  if(!ends.source||!ends.output)throw Error('缺少组输入或输出');
  for(const {from,to,input} of graph.links){
    const a=nodes.get(from),b=nodes.get(to),ports=b&&types[b.type].inputs;
    if(!a||!ports||!Object.hasOwn(ports,input)||ports[input][1]!==types[a.type].output||inputs.get(to).has(input))
      throw Error('插槽类型不匹配或重复连接');
    inputs.get(to).set(input,from);
  }
  const seen=new Set(),pending=new Set(),order=[];
  function visit(id,active){
    if(seen.has(id))return;
    if(pending.has(id))throw Error('几何节点不能循环连线');
    pending.add(id);
    const n=nodes.get(id),spec=types[n.type];
    for(const [port,[label,kind]] of Object.entries(spec.inputs)){
      const next=inputs.get(id).get(port);
      if(next)visit(next,active);
      else if(active&&!editing&&(kind==='geometry'&&port!=='tool'||n.type==='math'))throw Error(spec.label+'未连接'+label);
    }
    pending.delete(id);seen.add(id);if(active)order.push(n);
  }
  const root=viewer??ends.output;
  if(!nodes.has(root)||types[nodes.get(root).type].output==='field')throw Error('请选择要预览的几何节点');
  visit(root,true);
  for(const id of nodes.keys())visit(id,false);
  return {nodes,inputs,order,root};
}
export function fieldCode(plan,id){
  const code=[],indices=new Map();
  function emit(key){
    if(indices.has(key))return indices.get(key);
    const {type,value,column,operation}=plan.nodes.get(key),ports=plan.inputs.get(key);
    const item=type==='math'?{type,operation,a:emit(ports.get('a')),b:emit(ports.get('b'))}:{type,value,column};
    indices.set(key,code.push(item)-1);return indices.get(key);
  }
  if(id)emit(id);
  return code;
}
