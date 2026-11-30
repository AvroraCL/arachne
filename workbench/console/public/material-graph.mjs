import {materialGraphSchema,processMaterialGraph,processPaintMaterials,processProjectLibrary} from './uv-selection-geometry.mjs';

export const {
  nodeTypes,brushNodeTypes,libraryNodeTypes:materialLibraryNodeTypes,portNames,
  wavePatterns,waveProfiles,brushParamRanges,brushImageFields,brushImageMaxSize
}=materialGraphSchema();
export const brushTipDefaults=Object.freeze(materialGraphSchema().brushTipDefaults);
const material='f_16xl',brush='brush';
const domainOf=graph=>graph?.material===brush?brush:material;

function newNode(domain,type,x,y,id){
  return processMaterialGraph({domain,action:'edit',operation:{kind:'createNode',nodeType:type,id,x,y}});
}
export function makeNode(type,x=40,y=40,id=globalThis.crypto.randomUUID()){
  return newNode(material,type,x,y,id);
}
export function makeGraphNode(graph,type,x=40,y=40,id=globalThis.crypto.randomUUID()){
  return newNode(domainOf(graph),type,x,y,id);
}
function defaultGraph(preset,values){
  return processMaterialGraph({domain:material,action:'edit',operation:{kind:'defaultGraph',preset,values}});
}
export const defaultMaterialGraph=()=>defaultGraph('material');
export const defaultLibraryMaterial=values=>defaultGraph('libraryMaterial',values??{});
export const defaultBrushGraph=settings=>defaultGraph('brush',settings??{});

export function compileMaterialGraph(graph,assets={}){
  if(graph==null)return null;
  return processMaterialGraph({domain:material,graph,action:'compile',assets:imageAreas(assets,graph)});
}
export function compileLibraryMaterial(graph,assets={}){
  return processMaterialGraph({domain:material,graph,action:'compileLibrary',assets:imageAreas(assets,graph)});
}
export function compilePaintMaterials(paint){
  const fills=Object.create(null);
  const layers=paint.layers.map(({id,materialId,channels,documentMaps})=>{
    if(materialId&&!Object.hasOwn(fills,materialId))fills[materialId]=paint.materials?.[materialId]?.graph;
    return {id,materialId,channels,documentMaps:documentMaps??undefined};
  });
  const graph=paint.materialGraph;
  return processPaintMaterials({graph,layers,fills,base:paint.base,baseChannels:paint.baseChannels,
    assets:imageAreas(paint.assets,graph,...Object.values(fills))});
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
  return graph==null?null:processMaterialGraph({domain:brush,graph,action:'compile'});
}
export function evaluateBrushGraph(graph){
  return processMaterialGraph({domain:brush,graph:graph??null,action:'evaluateBrush'});
}
export function projectLibrary(operation,assets={}){
  const dimensions=Object.fromEntries(Object.entries(assets).map(([id,asset])=>[id,{
    width:Number(asset?.width)||0,height:Number(asset?.height)||0,selection:asset?.purpose==='selection'
  }]));
  return processProjectLibrary({...operation,assets:dimensions});
}
export function graphNodeTypes(graph){return domainOf(graph)===brush?brushNodeTypes:nodeTypes;}
export function compileNodeGraph(graph,assets={}){return domainOf(graph)===brush?compileBrushGraph(graph):compileMaterialGraph(graph,assets);}

export function resolveGraphSockets(graph){
  const types=graphNodeTypes(graph);
  const reroutes=processMaterialGraph({action:'sockets',domain:domainOf(graph),graph});
  return new Map(graph.nodes.map(({id,type})=>[id,type==='reroute'?{
    ...types.reroute,inputs:{input:reroutes[id]},outputs:{output:reroutes[id]}
  }:types[type]]));
}

export function editNodeGraph(graph,operation,assets={}){
  return processMaterialGraph({domain:domainOf(graph),action:'edit',graph,operation,assets:imageAreas(assets,graph,operation.fragment)});
}

export function buildMaterialMapGraph(options,assets){
  const ids=[...Object.values(options.maps),options.packed?.asset];
  return processMaterialGraph({domain:material,action:'edit',operation:{kind:'buildMappedMaterial',...options},
    assets:assetAreas(assets,ids)});
}
