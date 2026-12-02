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

export function imageCompositionDocuments(documents){
  if(!documents||!Object.values(documents).some(doc=>doc.compositionColorSpace))return documents;
  return Object.fromEntries(Object.entries(documents).map(([id,{compositionColorSpace,...doc}])=>
    [id,compositionColorSpace?{...doc,colorSpace:compositionColorSpace}:documents[id]]));
}

export function unifyProjectImageColors(paint,working=paint.workingColorSpace){
  const documents=Object.values(paint.imageDocuments??{});
  working??=processWorkingColor({action:'projectSpace',spaces:documents.map(doc=>doc.colorSpace)});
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
