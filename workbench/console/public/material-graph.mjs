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
function sourceLayer(paint){
  return paint.layers.find(layer=>layer.kind==='fill'&&layer.name==='源材质贴图'&&
    !layer.materialId&&Object.keys(layer.maps??{}).length);
}
const sourceBinding=({id,maps})=>({id,maps});
function importedGraph(values,channels,layer){
  return processMaterialGraph({domain:material,action:'edit',operation:{
    kind:'importedGraph',values,channels,layer:layer&&sourceBinding(layer)
  }});
}
export function bindImportedGraph(graph,paint){
  const stack=graph?.nodes?.find(node=>node.type==='sourceStack');
  // A first edit can bypass or remove the stack and wire an embedded map directly.
  if(stack?stack.params?.layerId!=='':!graph?.nodes?.some(n=>n.type==='image'&&n.id?.startsWith('source-')&&n.params?.asset===''))return graph;
  const layer=sourceLayer(paint);
  if(!layer){
    if(stack)throw Error('未找到此材质槽的源贴图层');
    return graph;
  }
  return editNodeGraph(graph,{kind:'bindSource',layer:sourceBinding(layer)},paint.assets);
}
export function importedMaterialGraph(source,overrides){
  const values=Object.fromEntries(legacyChannels.map(key=>[key,overrides?.[key]??source[key]]));
  for(const key of ['alpha','emission'])if(source[key]!==undefined)values[key]=source[key];
  return importedGraph(values,source.shaderInputs??[]);
}
// Only an untouched source fill plus empty paint layers is a transparent
// boundary. Never hide a mask, an opacity change or a user-authored stack.
export function sourceNodeView(graph,paint,source){
  if(!graph?.nodes.some(n=>n.id==='source-mapping'))return null;
  const id=graph.nodes.find(n=>n.type==='sourceStack')?.params.layerId;
  const layer=paint?.layers?.find(n=>n.id===id);
  if(!source&&(!layer||layer.visible===false||layer.opacity!==1||layer.blend!=='normal'||
     layer.mask||layer.maskStrokes?.length||layer.maskEffects?.length||layer.layerEffects?.length||
     layer.documentMaps||layer.maskEnabled||layer.parentId||layer.channelOpacity||
     paint.layers.some(n=>n!==layer&&(n.kind!=='paint'||n.strokes?.length))))return null;
  const view=editNodeGraph(graph,{kind:'directSource'});
  return view&&{...view,channels:source?.shaderInputs??Object.keys(layer.maps??{})};
}
export function restoreSourceStack(graph,view){
  return graph&&view?editNodeGraph(graph,{kind:'layeredSource',stack:view.stack,channels:view.channels}):graph;
}
export function defaultPaintStackGraph(paint){
  const visible=paint.layers.filter(layer=>layer.opacity!==0);
  const inputs=visible.filter(layer=>layer.kind!=='group'&&
    (layer.kind!=='paint'||layer.strokes?.length)&&layerIsVisible(visible,layer));
  const channels=paintChannels.filter(key=>inputs.some(layer=>layer.channels?.[key]&&(layer.channelOpacity?.[key]??1)>0));
  const layer=sourceLayer(paint);
  return layer?importedGraph(effectiveBaseValues(paint),channels,layer):defaultGraph('material',effectiveBaseValues(paint),channels);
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
    if(!graph?.nodes.some(node=>node.type==='glass'||node.type==='principled'))return;
    const {nodes,glassIor,glassIorMap}=compileMaterialGraph(graph,doc.paint.assets);
    const physical=nodes.some(n=>n.type==='principled');
    const mixed=nodes.some(n=>['mixSurface','addSurface'].includes(n.type));
    if(!physical&&!nodes.some(n=>n.type==='glass'))return;
    if(physical||mixed){
      // Physical lobes use renderer uniforms. Textured mixes are baked for
      // PBR channels, while their optical weights use the authored factor.
      const recipes=new Map(),constants=new Map();
      const base={coat:0,coatRoughness:.1,transmission:0,sheen:0,sheenRoughness:.5,ior:1.5};
      for(const n of nodes){
        const p=n.params,source=key=>recipes.get(n.inputs[key]?.node)??base;
        if(n.type==='value')constants.set(n.id,p.value);
        if(n.type==='reroute'){
          recipes.set(n.id,source('input'));
          constants.set(n.id,constants.get(n.inputs.input?.node));
        }
        if(n.type==='principled')recipes.set(n.id,Object.fromEntries(Object.keys(base).map(k=>[k,p[k]])));
        if(n.type==='glass')recipes.set(n.id,{...base,transmission:1,ior:glassIor??p.ior});
        if(n.type==='mixSurface'||n.type==='addSurface'){
          const a=source('first'),b=source('second');
          const t=Math.min(1,Math.max(0,constants.get(n.inputs.factor?.node)??p.factor??.5));
          recipes.set(n.id,Object.fromEntries(Object.keys(base).map(k=>[k,a[k]*(1-t)+b[k]*t])));
        }
        if(n.type==='output')surfaces.set(name,{...source('surface'),principled:true,iorMap:false,
          anisotropy:0,anisotropyRotation:0,filmThickness:0,filmIor:1.33});
      }
      return;
    }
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
  const layers=paint.layers.map(({id,materialId,channels,documentMaps,maps,values})=>{
    if(materialId&&!Object.hasOwn(fills,materialId))fills[materialId]=paint.materials?.[materialId]?.graph;
    return {id,materialId,channels,documentMaps:documentMaps??undefined,maps:maps??undefined,values};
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
