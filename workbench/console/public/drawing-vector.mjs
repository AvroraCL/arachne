// Geometry and boolean operations run in the same Rust kernel used by the pen.
// Keep source layers intact so a failed operation or undo never loses a curve.
import {drawingLayerLimit,planDrawingVector} from './uv-selection-geometry.mjs';
import {pathPatch,readPath,editAnchor} from './chromove-vector.mjs';
import {imageLayerInsertion} from './image-layer-tree.mjs';
import {mapImageMaskPoints} from './image-warp.mjs';
import {layerLockOwner,layerIsVisible} from './paint-layer-tree.mjs';

export const booleanActions=[['union','并集'],['difference','下层减上层'],['intersect','交集'],['xor','排除重叠']];
export function addVectors(documentId,layers,selectedId,patches){
  if(!patches.length)throw Error('没有可见的矢量轮廓');
  if(layers.length+patches.length>drawingLayerLimit())throw Error('矢量图层超过当前工程上限，请先拆分文件');
  const insertion=imageLayerInsertion(layers,selectedId);
  const ids=patches.map(()=>crypto.randomUUID());
  return patches.map(({kind='shape',parentIndex,...patch},i)=>{
    const base={op:'image',documentId,layerId:ids[i]};
    const layer={...base,action:'addLayer',kind,patch,...insertion,
      ...(parentIndex!==undefined&&{parentId:ids[parentIndex]}),
      ...(insertion.index!==undefined&&{index:insertion.index+i})};
    return layer;
  });
}

// Old vector imports used one hard, fully opaque, subtractive selection stroke.
// Never flatten other masks or delete them from their original shape layer.
export function vectorCutouts(layer){
  if(!layer.maskEnabled)return [];
  const s=layer.maskStrokes?.[0];
  if(layer.maskBase!==1||layer.maskLinked===false||layer.maskGradient||layer.maskRaster||layer.maskWarpSteps?.length||
     layer.maskFeather||(layer.maskDensity??1)!==1||layer.maskStrokes?.length!==1||
     s?.uv!==true||s.opacity!==1||s.value!==0||s.rect?.join(',')!=='0,0,1,1'||
     !s.regions?.length||s.regions.some(r=>r.length!==1)||
     Object.keys(s).some(k=>!['rect','regions','uv','opacity','value'].includes(k)))
    throw Error('该图层含绘制蒙版或蒙版效果，请先复制图层并处理蒙版');
  return s.regions.map(([ring])=>mapImageMaskPoints(layer,s,ring));
}

export function vectorPaths(layer,options){
  const {shape}=layer;
  if(!shape||shape.mirror||layer.warp)throw Error('请选择未变形、未镜像的形状层');
  const geometry=shape.kind==='path'?shape.geometry:primitiveContour(shape);
  return [geometry,...shape.contours??[]].map(path=>readPath(layer,path,options));
}

// Elliptic arcs use the same cubic approximation as the SVG importer.
function primitiveContour({kind,width,height,cornerRadius,stroke,strokeWidth}){
  const oval=kind==='ellipse',inset=stroke?strokeWidth/2:0;
  const w=width/2-inset,h=height/2-inset;
  if(w<=0||h<=0)throw Error('请先减小形状描边宽度');
  const radius=Math.max(0,Math.min(w,h,cornerRadius-inset));
  const rx=oval?w:radius,ry=oval?h:radius;
  const anchors=[];
  const normalize=([x,y])=>[x/width,y/height];
  const add=([x,y])=>anchors.push({point:[.5+x/width,.5+y/height]});
  for(const [sx,sy] of [[1,-1],[1,1],[-1,1],[-1,-1]]){
    if(!rx||!ry){add([sx*w,sy*h]);continue;}
    const cx=sx*(w-rx),cy=sy*(h-ry);
    const start=sx===sy?0:-Math.PI/2;
    const a=start+(sx<0?Math.PI:0);
    const point=t=>[cx+rx*Math.cos(t),cy+ry*Math.sin(t)];
    const tangent=(t,k)=>normalize([-rx*Math.sin(t)*k,ry*Math.cos(t)*k]);
    if(!anchors.length||Math.abs(anchors.at(-1).point[0]-(.5+point(a)[0]/width))>1e-10||
       Math.abs(anchors.at(-1).point[1]-(.5+point(a)[1]/height))>1e-10)add(point(a));
    const k=4/3*Math.tan(Math.PI/16);
    for(let i=0;i<2;i++){
      const t=a+i*Math.PI/4;
      anchors.at(-1).outgoing=tangent(t,k);
      add(point(t+Math.PI/4));
      anchors.at(-1).incoming=tangent(t+Math.PI/4,-k);
    }
  }
  if(Math.hypot(...anchors[0].point.map((n,i)=>n-anchors.at(-1).point[i]))<1e-10)
    anchors[0].incoming=anchors.pop().incoming;
  return {closed:true,anchors};
}

// Fill and boolean operations require polygon rings. Only strokes can
// contain independent open subpaths or exceed the closed contour budget.
export function fillableShape(shape){
  if(!shape)return false;
  if(shape.kind!=='path')return true;
  const parts=shape.contours??[];
  return !!shape.geometry.closed&&parts.length<=64&&parts.every(p=>p.closed)&&
    parts.reduce((n,p)=>n+p.anchors.length,0)<=2048;
}

export function booleanPlan(documentId,layers,ids,rule){
  const pair=layers.filter(layer=>ids.includes(layer.id)),[bottom,top]=pair;
  if(pair.length!==2||pair.some(layer=>!fillableShape(layer.shape)||layer.shape.mirror||
      layer.warp||layer.clipped||!layerIsVisible(layers,layer)||layerLockOwner(layers,layer)||layer.parentId!==bottom.parentId))
    throw Error('请选中同组的两条可见闭合路径，先解除锁定、镜像、变形和蒙版');
  if(layers.some((item,index)=>item.clipped&&pair.includes(layers[index-1])))throw Error('请先解除剪贴关系');
  const inputs=pair.map(layer=>vectorPaths(layer));
  const paths=planDrawingVector({action:'combine',paths:inputs.map(p=>p[0]),contours:inputs.map(p=>p.slice(1)),
    cutouts:pair.map(vectorCutouts),rule});
  const name=booleanActions.find(a=>a[0]===rule)[1];
  const patches=paths.map(({path,holes})=>({name,
    ...(bottom.blendSpace&&{blendSpace:bottom.blendSpace}),
    ...pathPatch(path,{fill:bottom.shape.fill??bottom.shape.stroke??'#000000',
    fillEnd:bottom.shape.fillEnd,fillInterpolation:bottom.shape.fillInterpolation,
    fillAngle:bottom.shape.fillAngle,stroke:null,strokeWidth:1},null,undefined,holes)}));
  const added=addVectors(documentId,layers,top.id,patches);
  return {operations:[...pair.map(layer=>({op:'image',action:'updateLayer',documentId,layerId:layer.id,patch:{visible:false}})),
    ...added],ids:added.filter(item=>item.kind==='shape').map(item=>item.layerId)};
}

// UI and CLI share normalized drawing coordinates. Handles are specified by
// endpoint, while stored incoming/outgoing vectors remain relative to the node.
export function editVectorNode(path,{index,action,point,down,snap=false,independent=true}){
  if(!Number.isInteger(index)||!path?.anchors[index])throw Error('请选择有效的路径节点');
  if(['split','smooth','corner'].includes(action))return editAnchor(path,index,action);
  const anchors=path.anchors.slice();
  if(action==='delete'){
    if(anchors.length<=2)throw Error('路径至少保留两个节点');
    anchors.splice(index,1);
    index=Math.min(index,anchors.length-1);
  }else{
    if(!['move','incoming','outgoing'].includes(action))throw Error('不支持的节点操作');
    if(!Array.isArray(point)||point.length!==2||!point.every(Number.isFinite)||
        (action==='move'&&!down&&point.some(x=>x<0||x>1)))throw Error('请提供有效的节点坐标');
    anchors[index]=planDrawingVector({action:'anchor',mutator:action,node:anchors[index],point,down,snap,independent});
  }
  return {geometry:{...path,anchors},selected:index};
}

export function editableContour(layers,layer){
  const s=layer?.shape;
  return !!s&&!s.mirror&&!layer.warp&&!layer.maskEnabled&&!layer.maskGradient&&!layer.maskRaster&&!layer.maskStrokes&&
    (s.kind==='path'||!s.stroke||s.strokeWidth<Math.min(s.width,s.height))&&
    layerIsVisible(layers,layer)&&!layerLockOwner(layers,layer)&&!layerLockOwner(layers,layer,'positionLocked');
}

export function anchorPlan(documentId,layers,layerId,edit){
  const layer=layers.find(item=>item.id===layerId);
  if(!layer?.shape||!layerIsVisible(layers,layer)||layerLockOwner(layers,layer)||layerLockOwner(layers,layer,'positionLocked'))
    throw Error('请选择可见且未锁定的形状层');
  if(layer.maskEnabled||layer.maskGradient||layer.maskRaster||layer.maskStrokes)
    throw Error('请先处理图层蒙版，避免移动节点时修改蒙版位置');
  const paths=vectorPaths(layer,{outside:true}),contour=edit.contour??0;
  if(!Number.isInteger(contour)||!paths[contour])throw Error('轮廓不存在');
  const {geometry,selected}=editVectorNode(paths[contour],edit);
  paths[contour]=geometry;
  const patch=pathPatch(paths[0],layer.shape,layer,undefined,paths.slice(1));
  return {operations:[{op:'image',action:'updateLayer',documentId,layerId,patch}],selected};
}
