import {materialGraphSchema,processWorkingColor} from './uv-selection-geometry.mjs';

const {colorGroups:workingGroups,textureColorSpaces}=materialGraphSchema();
export const imageColorSpaces=workingGroups.flatMap(([,spaces])=>spaces);
export const isGraySpace=space=>space==='gray-g22'||space==='gray-linear';
export {textureColorSpaces};

export function checkedProjectColorSpace(space){
  if(space!==undefined&&(space==='linear'||!imageColorSpaces.some(([id])=>id===space)))
    throw Error('工程工作色彩空间无效');
  return space;
}

// Legacy layers remain editable in the composition space they were authored in.
export const imageCompositionSpace=image=>image?.compositionColorSpace??image?.colorSpace;

// Saved labels may contain a lone UTF-16 surrogate from earlier length limits.
// Rust receives a Unicode string for validation or rasterization. The saved label stays in the document.
export const imageLabelForRust=name=>typeof name==='string'?name.replace(/[\uD800-\uDFFF]/gu,'\uFFFD'):name;

export function imageCompositionLayers(layers){
  let projected;
  layers.forEach((layer,index)=>{
    const name=imageLabelForRust(layer.name);
    if(name!==layer.name)(projected??=layers.slice())[index]={...layer,name};
  });
  return projected??layers;
}

export function imageCompositionDocuments(documents){
  let projected;
  for(const [id,doc] of Object.entries(documents??{})){
    const name=imageLabelForRust(doc.name),layers=imageCompositionLayers(doc.layers);
    if(doc.compositionColorSpace||name!==doc.name||layers!==doc.layers){
      const {compositionColorSpace,...input}=doc;
      (projected??={...documents})[id]={...input,name,layers,colorSpace:compositionColorSpace??doc.colorSpace};
    }
  }
  return projected??documents;
}

export function projectWorkingSpace(paint){
  return paint.workingColorSpace??processWorkingColor({action:'projectSpace',
    spaces:Object.values(paint.imageDocuments??{}).map(doc=>doc.colorSpace)});
}

export function unifyProjectImageColors(paint,working){
  const documents=Object.values(paint.imageDocuments??{});
  working??=projectWorkingSpace(paint);
  checkedProjectColorSpace(working);
  paint.workingColorSpace=working;
  for(const doc of documents){
    if(doc.colorSpace==='linear'||doc.colorSpace===working)continue;
    doc.compositionColorSpace=imageCompositionSpace(doc);
    doc.colorSpace=working;
    if(doc.compositionColorSpace===working)delete doc.compositionColorSpace;
  }
}

export function fillProjectImageSpaces(select,working){
  const label=imageColorSpaces.find(([id])=>id===working)[1];
  select.replaceChildren(new Option('工程颜色 · '+label,working),new Option('通道数据（线性）','linear'));
}

export function fillWorkingSpaces(select,selected='srgb',include=()=>true){
  select.replaceChildren(...workingGroups.flatMap(([label,choices])=>{
    const group=document.createElement('optgroup');
    group.label=label;
    for(const [id,name] of choices)if(include(id))group.append(new Option(name,id));
    return group.children.length?[group]:[];
  }));
  select.value=selected;
}
