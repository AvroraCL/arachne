import {alignImageBounds} from './image-layout.mjs';
import {imagePlacement,quadPoints} from './image-warp.mjs';
import {pathInkBounds} from './image-path-bounds.mjs';
import {documentClip} from './image-document-size.mjs';

const alignment=[
  ['startX','左对齐'],['centerX','水平居中对齐'],['endX','右对齐'],
  ['startY','顶对齐'],['centerY','垂直居中对齐'],['endY','底对齐']
];
const centers=['center','水平垂直居中','focus'];
const distribution=[
  ['spaceX','水平等距分布'],['spaceY','垂直等距分布'],
  ['centersX','水平中心分布','centerX'],['centersY','垂直中心分布','centerY']
];

// Only measure curves on opening the menu, never on pointer move or canvas redraw.
export function alignmentBounds(layer,fallback){
  if(layer.shape?.geometry&&!layer.warp){
    const corners=imagePlacement(layer,{}).toCanvasPoints(quadPoints);
    return pathInkBounds(layer.shape,corners);
  }
  return fallback(layer);
}

// Preserve multi-layer arrangements when positioning on the board or in a
// marquee. The existing six commands still align the selected roots to each other.
export function alignmentActions({items,image,activeId,clip,preview,apply,fixed,spacing}){
  const board={kind:'board',bounds:documentClip(image)};
  const multi=items.length>1;
  const active=items.some(item=>item.id===activeId)&&image.layers.find(layer=>layer.id===activeId);
  function action([mode,label,icon=mode],reference){
    const distribute=mode.startsWith('space')||mode.startsWith('centers');
    const plan=()=>alignImageBounds(items,mode,reference);
    return {label,icon,enabled:!distribute||items.length>=3,
      onFocusPreview:()=>preview(plan()),run:()=>apply(plan())};
  }
  const targeted=ref=>[centers,...alignment].map(item=>action(item,ref));
  const custom={label:'自定义间距…',icon:'spaceX',run:spacing};
  if(fixed)return [custom,null,...targeted({kind:'active',id:fixed.id})];
  const rows=multi?alignment.map(item=>action(item)):targeted(board);
  if(multi){
    rows.push(null,...distribution.map(item=>action(item)),custom,null,
      {label:'整体对齐画板',icon:'fit',children:targeted(board)},
      {label:'对齐活动图层',icon:'layers',enabled:!!active,
        shortcut:active?Array.from(active.name).slice(0,12).join(''):'',
        title:active?'固定「'+active.name+'」，只移动其他图层':'请选中一个独立图层或组作为活动图层',
        children:targeted({kind:'active',id:activeId})});
  }else if(clip)rows.push(null);
  if(clip)rows.push({label:multi?'整体对齐选区':'对齐选区',icon:'marquee',
    title:'以当前像素选区的外接矩形为基准，不改变选区',children:targeted({kind:'selection',bounds:clip})});
  return rows;
}

// One transient SVG path regardless of layer count. No raster preview or
// server request while the pointer or keyboard moves through the menu.
export function previewAlignment(host,bounds,transforms,project){
  if(!transforms.length)return;
  const contours=[];
  for(const {layerIds,offset:[x,y]} of transforms){
    for(const id of layerIds){
      const [l,t,r,b]=bounds.get(id);
      const corners=[[l+x,t+y],[r+x,t+y],[r+x,b+y],[l+x,b+y]];
      contours.push('M'+corners.map(project).join('L')+'Z');
    }
  }
  const node=document.createElementNS('http://www.w3.org/2000/svg','path');
  node.setAttribute('class','layout-hover layout-align-preview');
  node.setAttribute('d',contours.join(''));
  host.append(node);
  return ()=>node.remove();
}
