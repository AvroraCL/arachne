// Serializable schema shared by the workbench, modifier stack and mesh worker.
const geom=['几何','geometry'],mask=['选择','field'],count=['数量',6,1,1000000,1],seed=['种子',1,0,4294967295,1];
const move={x:['X (mm)',0],y:['Y (mm)',0],z:['Z (mm)',0]};
const scale=axis=>['缩放 '+axis,1,.00001];
export const columns=['位置 X','位置 Y','位置 Z','法线 X','法线 Y','法线 Z','UV 横向','UV 纵向','索引'];
function node(label,params={},inputs={geometry:geom},output='geometry'){return {label,params,inputs,output};}
export const zoneParams={
  repeat:{iterations:['循环次数',3,0,4096,1]},
  simulation:{start:['起始帧',1,0,1000000,1],frame:['模拟到帧',2,0,1000000,1],fps:['帧率',24,1,240],substeps:['每帧步数',1,1,32,1]}
};
export function zoneCount(n){
  if(!n.zone)return 1;
  if(!Object.hasOwn(zoneParams,n.zone))throw Error('未知节点区域');
  for(const [key,[label,,min,max,step]] of Object.entries(zoneParams[n.zone])){
    const v=n[key];
    if(!Number.isFinite(v)||v<min||v>max||step===1&&!Number.isInteger(v))throw Error(label+'无效');
  }
  return n.zone==='repeat'?n.iterations:Math.max(0,n.frame-n.start)*n.substeps;
}
export const types={
  group:node('节点组',{name:['组名','节点组']}),
  source:node('组输入',{},{}),
  line:node('线性阵列',{count,...move,x:['X (mm)',100]}),
  ring:node('环形阵列',{count,radius:['半径 (mm)',100,.001]}),
  scatter:node('表面散布',{count,seed,minDistance:['最小间距 (mm)',0,0],align:['对齐法线',false]},{geometry:geom,density:['密度','field']}),
  transform:node('变换',{...move,rx:['旋转 X (°)',0],ry:['旋转 Y (°)',0],angle:['旋转 Z (°)',0],scale:['整体缩放',1,.00001],sx:scale('X'),sy:scale('Y'),sz:scale('Z')},{geometry:geom,selection:mask,factor:['缩放倍率','field']}),
  randomize:node('随机变化',{seed,angle:['旋转 ±°',30,0],scale:['缩放 ±',.2,0,.999]}),
  material:node('分配材质',{material:['目标材质','']},{geometry:geom,selection:mask}),
  transfer:node('表面数据传递',{channel:['传递','normal',{normal:'法线',uv:'UV',color:'顶点色',named:'命名属性'}],name:['属性名','weight'],mix:['混合',1,0,1]},{geometry:geom,reference:['来源','geometry']}),
  store:node('写入命名属性',{name:['属性名','weight'],domain:['范围','face',{vertex:'顶点',face:'面',corner:'面角'}]},{geometry:geom,value:['值','field']}),
  zoneValue:node('区域输入',{source:['读取','index',{index:'迭代索引',frame:'帧',time:'经过秒数',delta:'步长 (秒)'}]}, {},'field'),
  exists:node('属性存在',{name:['属性名','weight']},{},'field'),
  removeAttribute:node('移除命名属性',{name:['属性名','weight']}),
  renameAttribute:node('重命名属性',{name:['属性名','weight'],destination:['新名称','mask']}),
  named:node('读取命名属性',{name:['属性名','weight'],fallback:['默认值',0]}, {},'field'),
  uv:node('生成 UV',{plane:['投影','box',{xy:'XY',xz:'XZ',yz:'YZ',box:'盒式'}],size:['尺寸 (mm)',500,.00001],u:['偏移 U',0],v:['偏移 V',0]},{geometry:geom,u:['U','field'],v:['V','field']}),
  offset:node('沿法线偏移',{mm:['距离 (mm)',1]},{geometry:geom,factor:['顶点权重','field']}),
  extrude:node('挤出面',{mm:['距离 (mm)',1],method:['方式','normals',{normals:'沿法线',individual:'独立面',region:'区域'}]},{geometry:geom,selection:mask}),
  boolean:node('网格布尔',{mode:['运算','difference',{difference:'差集',union:'并集',intersection:'交集'}]},{geometry:geom,tool:['切割体','geometry']}),
  subdivide:node('细分曲面',{count:['级别',1,1,3,1]}),
  join:node('合并几何',{}, {geometry:['几何 A','geometry'],other:['几何 B','geometry']}),
  attribute:node('读取属性',{column:['属性',8,Object.fromEntries(columns.entries())]}, {},'field'),
  value:node('数值',{value:['值',1]}, {},'field'),
  vector:node('向量',{source:['来源','constant',{constant:'常量',position:'位置',normal:'法线',uv:'UV'}],x:['X',0],y:['Y',0],z:['Z',1]}, {},'vector'),
  vectorMath:node('向量运算',{operation:['运算','add',{add:'加',subtract:'减',multiply:'相乘',dot:'点积',cross:'叉积',normalize:'归一化'}]},{a:['A','vector'],b:['B','vector']},'vector'),
  component:node('分离向量',{component:['分量','x',{x:'X',y:'Y',z:'Z',length:'长度'}]},{input:['向量','vector']},'field'),
  noise:node('三维噪声',{frequency:['频率',.01,0],seed},{input:['坐标','vector']},'field'),
  remap:node('映射范围',{low:['原最小值',0],high:['原最大值',1],start:['新最小值',0],end:['新最大值',1],clamp:['钳制',true]},{input:['输入','field']},'field'),
  switch:node('条件切换',{}, {condition:['条件','field'],yes:['真','field'],no:['假','field']},'field'),
  curve:node('路径曲线',{mode:['类型','bezier',{poly:'折线',bezier:'三次贝塞尔'}],points:['控制点 (mm)','-200,0,0; -100,0,150; 100,0,150; 200,0,0']},{},'curve'),
  resample:node('重采样曲线',{count:['点数',16,2,65536,1]},{curve:['曲线','curve']},'curve'),
  profile:node('生成截面',{shape:['截面','ellipse',{ellipse:'椭圆',rectangle:'矩形'}],width:['宽 (mm)',15,.001],height:['高 (mm)',15,.001],sides:['分段',12,3,256,1],roll:['扭转角 (°)',0]},{},'profile'),
  curveArray:node('沿曲线排列',{align:['对齐切线',true]},{geometry:geom,curve:['曲线','curve']}),
  curveMesh:node('曲线转网格',{caps:['封口',true]},{geometry:['材质来源','geometry'],curve:['曲线','curve'],profile:['截面','profile']}),
  math:node('数学运算',{operation:['运算','multiply',{add:'加',subtract:'减',multiply:'乘',divide:'除',greater:'大于',less:'小于',min:'最小值',max:'最大值',power:'幂',equal:'等于',notEqual:'不等于',greaterEqual:'大于等于',lessEqual:'小于等于',and:'与',or:'或'}]},{a:['A','field'],b:['B','field']},'field'),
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
  return graph.nodes.some(n=>n.type==='group'&&externalTarget(n.graph)||n.type==='transfer'&&!graph.links.some(l=>l.to===n.id&&l.input==='reference')||n.type==='scatter'||n.type==='boolean'&&!graph.links.some(l=>l.to===n.id&&l.input==='tool'));
}
export function graphPlan(graph,viewer,editing=false,depth=0,budget={remaining:1024,steps:0},multiple=1){
  if(graph?.version!==2||!Array.isArray(graph.nodes)||graph.nodes.length>130||!Array.isArray(graph.links)||graph.links.length>390)throw Error('几何节点图无效或超过 128 个运算节点');
  if(depth>8||(budget.remaining-=graph.nodes.length)<0)throw Error('节点组最多嵌套 8 层，总计 1024 个节点');
  const nodes=new Map(),inputs=new Map(),ends={};
  for(const n of graph.nodes){
    if(!n||typeof n.id!=='string'||!/^[\w-]{1,64}$/.test(n.id)||nodes.has(n.id)||!Object.hasOwn(types,n.type))throw Error('几何节点类型或编号无效');
    if(!Array.isArray(n.position)||n.position.length!==2||!n.position.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7))throw Error('节点位置无效');
    if(['source','output'].includes(n.type)){
      if(ends[n.type])throw Error('组输入和输出必须唯一');
      ends[n.type]=n.id;
    }
    if(n.type==='group'){
      if(!Array.isArray(n.published)||n.published.length>1024||n.published.some(p=>typeof p!=='string'||p.length>600))
        throw Error('节点组公开参数无效');
      const steps=multiple*zoneCount(n);
      if((budget.steps+=steps)>8192)throw Error('嵌套区域计算超过 8192 步，请减少循环次数或模拟帧数');
      graphPlan(n.graph,null,false,depth+1,budget,steps);
    }
    const {params,label}=types[n.type];
    for(const [k,[name,def,min=-1e7,max=1e7,step]] of Object.entries(params)){
      const v=n[k];
      if(typeof v!==typeof def||typeof v==='string'&&v.length>4096||(typeof min==='object'?!Object.hasOwn(min,v):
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
      else if(active&&!editing&&(kind==='geometry'&&port!=='tool'&&port!=='reference'||kind==='curve'||kind==='profile'||n.type==='store'||['field','vector'].includes(spec.output)&&!(n.type==='vectorMath'&&n.operation==='normalize'&&port==='b')))throw Error(spec.label+'未连接'+label);
    }
    pending.delete(id);seen.add(id);if(active)order.push(n);
  }
  const root=viewer??ends.output;
  if(!nodes.has(root)||!['geometry',null].includes(types[nodes.get(root).type].output))throw Error('请选择要预览的几何节点');
  visit(root,true);
  for(const id of nodes.keys())visit(id,false);
  return {nodes,inputs,order,root};
}
export function fieldCode(plan,id,clock){
  const code=[],indices=new Map();
  function emit(key){
    if(indices.has(key))return indices.get(key);
    const n=plan.nodes.get(key),spec=types[n.type],ports=plan.inputs.get(key);
    if(n.type==='zoneValue'){
      const value=clock?.[n.source]??0;
      indices.set(key,code.push({type:'value',value})-1);return indices.get(key);
    }
    const item={type:n.type};
    for(const param of Object.keys(spec.params))item[param]=n[param];
    for(const name of Object.keys(spec.inputs))item[name]=emit(ports.get(name)??ports.get('a'));
    indices.set(key,code.push(item)-1);return indices.get(key);
  }
  if(id)emit(id);
  return code;
}
