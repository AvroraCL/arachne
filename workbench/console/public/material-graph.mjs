import {materialGraphSchema,processMaterialGraph,processPaintMaterials,processProjectLibrary} from './uv-selection-geometry.mjs';
import {effectiveBaseValues,paintChannels,legacyChannels} from './paint-channels.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';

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
function defaultGraph(preset,values,channels){
  return processMaterialGraph({domain:material,action:'edit',operation:{kind:'defaultGraph',preset,values,channels}});
}
export const defaultMaterialGraph=()=>defaultGraph('material');
export function importedMaterialGraph(source,overrides){
  const values=Object.fromEntries(legacyChannels.map(key=>[key,overrides?.[key]??source[key]]));
  return defaultGraph('material',values,source.shaderInputs);
}
export function defaultPaintStackGraph(paint){
  const visible=paint.layers.filter(layer=>layer.opacity!==0);
  const inputs=visible.filter(layer=>layer.kind!=='group'&&
    (layer.kind!=='paint'||layer.strokes?.length)&&layerIsVisible(visible,layer));
  const channels=paintChannels.filter(key=>inputs.some(layer=>layer.channels?.[key]&&(layer.channelOpacity?.[key]??1)>0));
  return defaultGraph('material',effectiveBaseValues(paint),channels);
}
export const defaultLibraryMaterial=values=>defaultGraph('libraryMaterial',values??{});
export const defaultBrushGraph=settings=>defaultGraph('brush',settings??{});

export function compileMaterialGraph(graph,assets={}){
  if(graph==null)return null;
  return processMaterialGraph({domain:material,graph,action:'compile'},assets);
}
// Only the reachable surface affects optics. The Rust compiler follows
// reroutes, muted wires and constant math just as it does for baking.
export function glassSurfaces(doc,draft){
  const surfaces=new Map(),primary=doc.source.material;
  const inspect=(name,stack,edit)=>{
    const graph=edit?.op==='shader'?edit.graph:stack?.materialGraph;
    if(!graph?.nodes.some(node=>node.type==='glass'))return;
    const {nodes,glassIor,glassIorMap}=compileMaterialGraph(graph,doc.paint.assets);
    const node=nodes.find(n=>n.type==='glass');
    if(!node)return;
    const {ior,anisotropy=0,anisotropyRotation=0,filmThickness=0,filmIor=1.33}=node.params;
    surfaces.set(name,{ior:glassIor??ior,iorMap:!!glassIorMap,anisotropy,anisotropyRotation,filmThickness,filmIor});
  };
  inspect(primary,doc.paint,draft);
  for(const [name,stack] of Object.entries(doc.paint.textureSets??{})){
    inspect(name,stack,draft?.op==='textureSet'&&draft.name===name?draft.edit:null);
  }
  return surfaces;
}
export function compileLibraryMaterial(graph,assets={}){
  return processMaterialGraph({domain:material,graph,action:'compileLibrary'},assets);
}
export function compilePaintMaterials(paint){
  const fills=Object.create(null);
  const layers=paint.layers.map(({id,materialId,channels,documentMaps})=>{
    if(materialId&&!Object.hasOwn(fills,materialId))fills[materialId]=paint.materials?.[materialId]?.graph;
    return {id,materialId,channels,documentMaps:documentMaps??undefined};
  });
  const graph=paint.materialGraph;
  return processPaintMaterials({graph,layers,fills,base:paint.base,baseChannels:paint.baseChannels},paint.assets);
}
export function assetMetadata(assets){
  return Object.fromEntries(Object.entries(assets??{}).map(([id,asset])=>[id,{
    width:Number(asset?.width)||0,height:Number(asset?.height)||0,selection:asset?.purpose==='selection'
  }]));
}
export function compileBrushGraph(graph){
  return graph==null?null:processMaterialGraph({domain:brush,graph,action:'compile'});
}
export function evaluateBrushGraph(graph){
  return processMaterialGraph({domain:brush,graph:graph??null,action:'evaluateBrush'});
}
export function projectLibrary(operation,assets={}){
  return processProjectLibrary({...operation,assets:assetMetadata(assets)});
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
  return processMaterialGraph({domain:domainOf(graph),action:'edit',graph,operation},assets);
}

export function buildMaterialMapGraph(options,assets){
  return processMaterialGraph({domain:material,action:'edit',operation:{kind:'buildMappedMaterial',...options}},assets);
}
