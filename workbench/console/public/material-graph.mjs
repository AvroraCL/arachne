import {processMaterialGraph,processProjectLibrary} from './uv-selection-geometry.mjs';
import {textureColorSpaces} from './image-color-spaces.mjs';
import {paintChannels,legacyChannels,channelSpecs,channelDefaults} from './paint-channels.mjs';
// Data-only, typed PBR graph. Shared by browser, command validation and workers.
const scalar={value:'scalar'}, color={color:'color'};
const rgb={red:'scalar',green:'scalar',blue:'scalar'};
export const wavePatterns={'bands-x':'条纹 · 沿 U','bands-y':'条纹 · 沿 V','diagonal':'条纹 · 对角','rings':'同心环'};
export const waveProfiles={sine:'正弦',triangle:'三角',saw:'锯齿'};
export const nodeTypes={
  reroute:{name:'重定向',inputs:{input:'any'},outputs:{output:'any'},defaults:{}},
  paint:{name:'涂装结果',inputs:{},outputs:Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].type==='color'?'color':'scalar'])),defaults:{}},
  color:{name:'颜色',inputs:{},outputs:color,defaults:{color:'#808080'}},
  value:{name:'数值',inputs:{},outputs:scalar,defaults:{value:.5}},
  uv:{name:'UV 坐标',inputs:{},outputs:{uv:'vector'},defaults:{}},
  mapping:{name:'映射',inputs:{uv:'vector'},outputs:{uv:'vector'},defaults:{x:0,y:0,scale:1,rotation:0}},
  wave:{name:'波纹纹理',inputs:{uv:'vector',scale:'scalar',phase:'scalar'},outputs:{value:'scalar',color:'color'},
    defaults:{pattern:'bands-x',profile:'sine',scale:5,phase:0}},
  noise:{name:'噪声纹理',inputs:{uv:'vector',scale:'scalar'},outputs:scalar,defaults:{scale:5,detail:2,roughness:.5}},
  image:{name:'图像纹理',inputs:{uv:'vector'},outputs:{color:'color',alpha:'scalar',value:'scalar'},defaults:{asset:'',colorSpace:'srgb'}},
  separateColor:{name:'分离 RGB',inputs:color,outputs:rgb,defaults:{color:'#000000'}},
  combineColor:{name:'合并 RGB',inputs:rgb,outputs:color,defaults:{red:0,green:0,blue:0}},
  mix:{name:'混合颜色',inputs:{a:'color',b:'color',factor:'scalar'},outputs:color,defaults:{a:'#000000',b:'#ffffff',factor:.5}},
  math:{name:'数学',inputs:{a:'scalar',b:'scalar'},outputs:scalar,defaults:{operation:'multiply',a:1,b:.5}},
  ramp:{name:'颜色渐变',inputs:scalar,outputs:color,defaults:{low:'#000000',high:'#ffffff',value:.5}},
  pbr:{name:'基础 PBR',inputs:Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].type==='color'?'color':'scalar'])),outputs:{surface:'surface'},defaults:{...channelDefaults,color:'#808080',roughness:.5}},
  output:{name:'材质输出',inputs:{surface:'surface'},outputs:{},defaults:{}}
};
export const portNames={input:'输入',output:'输出',...Object.fromEntries(paintChannels.map(k=>[k,channelSpecs[k].name])),color:'颜色',metallic:'金属度',roughness:'粗糙度',value:'数值',uv:'UV',scale:'缩放',phase:'相位',a:'A',b:'B',factor:'系数',alpha:'透明度',surface:'表面',red:'红色',green:'绿色',blue:'蓝色'};
export function makeNode(type,x=40,y=40,id=globalThis.crypto.randomUUID()){
  if(!Object.hasOwn(nodeTypes,type))throw Error('不支持的材质节点');
  return {id,type,x,y,params:{...nodeTypes[type].defaults,...(type==='image'?{colorSpace:'auto'}:{})}};
}
export function defaultMaterialGraph(){
  const nodes=[makeNode('paint',40,90,'paint'),makeNode('pbr',360,60,'pbr'),makeNode('output',680,80,'output')];
  return {version:1,material:'f_16xl',nodes,links:[...paintChannels.map(port=>({from:{node:'paint',port},to:{node:'pbr',port}})),{from:{node:'pbr',port:'surface'},to:{node:'output',port:'surface'}}]};
}
export const brushTipDefaults=Object.freeze({tipAngle:0,roundness:100,scatter:0,grain:0});
export const brushImageFields=['tipAsset','textureAsset'];
export const brushImageMaxSize=1024;
export const brushParamRanges={worldRadius:[.02,.65],uvRadius:[2,256],hardness:[0,1],opacity:[0,1],flow:[.01,1],spacing:[.05,2],smoothing:[0,100],
  tipAngle:[-180,180],roundness:[10,100],scatter:[0,100],grain:[0,100]};
const optionalBrushParams=['flow','spacing','smoothing','pressureSize',...Object.keys(brushTipDefaults),...brushImageFields];
const materialRules={
  types:nodeTypes,
  domain:'f_16xl',
  optionalPbr:Object.fromEntries(paintChannels.filter(key=>!legacyChannels.includes(key)).map(key=>[key,channelDefaults[key]])),
  textureSpaces:textureColorSpaces.map(([id])=>id),
  wavePatterns:Object.keys(wavePatterns),
  waveProfiles:Object.keys(waveProfiles)
};
export function compileMaterialGraph(graph,assets={}){
  if(graph==null)return null;
  return processMaterialGraph({...materialRules,graph,action:'compile',assets:imageAreas(assets,graph)});
}
export function compileLibraryMaterial(graph,assets={}){
  return processMaterialGraph({...materialRules,graph,action:'compileLibrary',assets:imageAreas(assets,graph)});
}
function imageAreas(assets,...sources){
  const ids=[];
  for(const source of sources)if(Array.isArray(source?.nodes)){
    for(const node of source.nodes){
      if(node?.type==='image')ids.push(node.params?.asset);
    }
  }
  return assetAreas(assets,ids);
}
function assetAreas(assets,ids){
  const areas=Object.create(null);
  for(const id of ids)if(typeof id==='string'&&id&&Object.hasOwn(assets,id)){
    areas[id]=(assets[id]?.width||0)*(assets[id]?.height||0);
  }
  return areas;
}
export function compileBrushGraph(graph){
  return graph==null?null:processMaterialGraph({...brushRules,graph,action:'compile'});
}
export function evaluateBrushGraph(graph){
  return processMaterialGraph({...brushRules,graph:graph??null,action:'evaluateBrush'});
}

export const brushNodeTypes={
  reroute:nodeTypes.reroute,
  value:nodeTypes.value,math:nodeTypes.math,
  brush:{name:'笔刷参数',inputs:Object.fromEntries(Object.keys(brushParamRanges).map(key=>[key,'scalar'])),outputs:{brush:'brush'},
    defaults:{worldRadius:.14,uvRadius:32,hardness:1,opacity:1,flow:1,spacing:.18,smoothing:0,pressure:true,pressureSize:false,mirror:false,
      ...brushTipDefaults,tipAsset:'',textureAsset:''}},
  output:{name:'笔刷输出',inputs:{brush:'brush'},outputs:{},defaults:{}}
};
const brushRules={
  domain:'brush',types:brushNodeTypes,brushRanges:brushParamRanges,
  optionalBrush:optionalBrushParams,brushImages:brushImageFields
};
export function projectLibrary(operation,assets={}){
  const dimensions=Object.fromEntries(Object.entries(assets).map(([id,asset])=>[id,{
    width:Number(asset?.width)||0,height:Number(asset?.height)||0,selection:asset?.purpose==='selection'
  }]));
  return processProjectLibrary({...operation,assets:dimensions,brushImageMaxSize,
    material:{...materialRules,action:'edit'},brush:{...brushRules,action:'evaluateBrush'}});
}
export function graphNodeTypes(graph){return graph?.material==='brush'?brushNodeTypes:nodeTypes;}
export function compileNodeGraph(graph,assets={}){return graph?.material==='brush'?compileBrushGraph(graph):compileMaterialGraph(graph,assets);}
export function makeGraphNode(graph,type,x=40,y=40,id=globalThis.crypto.randomUUID()){
  if(graph?.material!=='brush')return makeNode(type,x,y,id);
  const spec=brushNodeTypes[type];if(!spec)throw Error('不支持的节点');return {id,type,x,y,params:{...spec.defaults}};
}

export function resolveGraphSockets(graph){
  const types=graphNodeTypes(graph);
  const reroutes=processMaterialGraph({action:'sockets',domain:graph.material??'f_16xl',graph,types});
  return new Map(graph.nodes.map(({id,type})=>[id,type==='reroute'?{
    ...types.reroute,inputs:{input:reroutes[id]},outputs:{output:reroutes[id]}
  }:types[type]]));
}

export function editNodeGraph(graph,operation,assets={}){
  const rules=graph?.material==='brush'?brushRules:materialRules;
  return processMaterialGraph({...rules,action:'edit',graph,operation,assets:imageAreas(assets,graph,operation.fragment)});
}

export function buildMaterialMapGraph(options,assets){
  const ids=[...Object.values(options.maps),options.packed?.asset];
  return processMaterialGraph({...materialRules,action:'edit',operation:{kind:'buildMappedMaterial',...options},
    assets:assetAreas(assets,ids)});
}
