import {checkedProjectColorSpace,imageLabelForRust} from './image-color-spaces.mjs';
import {editingSide,initialFrame,validDimensions} from './image-document-size.mjs';
import {imageBlendModes} from './image-adjustments.mjs';
import {imageLayerLimit} from './image-layer-batch.mjs';

// Both codecs supply absolute pixel offsets and siblings in bottom-to-top order.
// Keep the original bitmap intact, including pixels beyond the board edges.
function placement({x,y},asset,[left,top,width,height],stack){
  if(!asset||typeof asset.id!=='string'||!asset.id||!validDimensions(asset.width,asset.height))
    throw Error('分层图像缺少有效的图层素材');
  if(!Number.isSafeInteger(x)||!Number.isSafeInteger(y))throw Error('分层图像的像素偏移无效');
  const dx=width/stack.width,dy=height/stack.height;
  const cx=(left+(x+asset.width/2)*dx)/editingSide,cy=(top+(y+asset.height/2)*dy)/editingSide;
  if(Math.max(Math.abs(cx),Math.abs(cy))>8)throw Error('图层超出可编辑范围，请在原稿中将其移近画板');
  // The scale field starts at one editing pixel. A single output pixel can
  // cover half a grid cell on an 8K board, so keep the residual in stretch.
  const edge=Math.max(asset.width,asset.height),side=Math.max(1,edge*Math.max(dx,dy));
  return {asset:asset.id,x:cx,y:cy,scale:side/editingSide,stretch:[edge*dx/side,edge*dy/side]};
}

function maskFields(mask,assets,[left,top,w,h],{width,height}){
  const asset=Object.hasOwn(assets,mask.file)?assets[mask.file]:undefined;
  const {enabled,base,density,feather,x,y}=mask;
  if(!asset||!validDimensions(asset.width,asset.height)||typeof enabled!=='boolean'||
    ![x,y].every(Number.isSafeInteger)||![base,density].every(v=>Number.isFinite(v)&&v>=0&&v<=1)||
    !Number.isFinite(feather)||feather<0)throw Error('分层图像的位图蒙版无效');
  const u=px=>(left+px*w/width)/editingSide,v=py=>(top+py*h/height)/editingSide;
  const rect=[u(x),v(y),u(x+asset.width),v(y+asset.height)];
  const maskFeather=feather*w/width;
  if(maskFeather>256||rect.some(v=>Math.abs(v)>32))
    throw Error('PSD 蒙版羽化或位置超出画板可编辑范围，请在副本中应用该蒙版');
  return {maskRaster:{asset:asset.id,rect},maskBase:base,maskEnabled:enabled,
    ...(mask.unlinked===true?{maskLinked:false}:{}),...(density===1?{}:{maskDensity:density}),...(maskFeather?{maskFeather}:{})};
}

export function layeredImagePlan({stack,assets,documentId,name,working='srgb',makeId=()=>crypto.randomUUID()}){
  if(!validDimensions(stack?.width,stack?.height))throw Error('分层图像的画板尺寸无效');
  if(stack.bitDepth!==undefined&&![8,16].includes(stack.bitDepth))throw Error('分层图像的位深无效');
  if(!Array.isArray(stack.layers)||!stack.layers.length)throw Error('分层图像不含图层');
  const {width,height}=stack,frame=initialFrame(width,height);
  const ids=new Set(),warnings=[];
  let shortened=0,empty=0,outside=0,topImage,topVisible;
  function label(value,fallback){
    if(typeof value!=='string'||!value.trim())return fallback;
    const text=imageLabelForRust(value);
    if(text.length<=100)return text;
    shortened++;
    return text.trim().slice(0,100).replace(/[\uD800-\uDBFF]$/,'');
  }
  const ops=[{op:'image',action:'create',documentId,patch:{
    name:label(name,'分层图像'),width,height,colorSpace:checkedProjectColorSpace(working),
    ...(stack.bitDepth===16?{bitDepth:16}:{})
  }}];
  function append(siblings,parentId,shown,depth){
    if(depth>32)throw Error('分层图像的图层组嵌套过深');
    let canClip=false,baseShown=false;
    for(const layer of siblings){
      if(ids.size>=imageLayerLimit)throw Error('分层图像超出当前画板的 '+imageLayerLimit+' 层上限');
      const group=Array.isArray(layer?.children);
      if(!layer||(group?layer.file!=null:layer.children!=null||typeof layer.file!=='string'))
        throw Error('分层图像的图层结构无效');
      const {blend,opacity,visible,clipped=false}=layer;
      if(typeof visible!=='boolean'||typeof clipped!=='boolean'||!Number.isFinite(opacity)||opacity<0||opacity>1)
        throw Error('分层图像的可见性或不透明度无效');
      if(!imageBlendModes.includes(blend)&&!(group&&blend==='passThrough'))throw Error('分层图像包含不支持的混合模式');
      if(clipped&&(group||!canClip))throw Error('剪贴蒙版需要同组下方的图像底层');
      const id=makeId(),patch={name:label(layer.name,group?'图层组':'图层'),blend,opacity,visible};
      const {locked=false,positionLocked=false,colorTag}=layer.editing??{};
      if(typeof locked!=='boolean'||typeof positionLocked!=='boolean')throw Error('分层图像的锁定属性无效');
      if(positionLocked)patch.positionLocked=true;
      if(colorTag)patch.colorTag=colorTag;
      if(locked&&!group)patch.locked=true;
      if(layer.srgbBlend===true&&working==='srgb')patch.blendSpace='srgb';
      if(layer.mask)Object.assign(patch,maskFields(layer.mask,assets,frame,stack));
      if(typeof id!=='string'||!id||ids.has(id))throw Error('分层图像的图层编号无效或重复');
      ids.add(id);
      const contributing=shown&&visible&&opacity>0;
      ops.push({op:'image',action:'addLayer',documentId,layerId:id,kind:group?'group':'image',...(parentId?{parentId}:{}),patch});
      if(group){
        canClip=false;
        if(!layer.children.length)empty++;
        append(layer.children,id,contributing,depth+1);
        // Do not lock a group before inserting its children. This runs in
        // the import transaction and observes the normal ancestor guards.
        if(locked)ops.push({op:'image',action:'updateLayer',documentId,layerId:id,patch:{locked:true}});
      }else{
        const asset=assets&&Object.hasOwn(assets,layer.file)?assets[layer.file]:null;
        Object.assign(patch,placement(layer,asset,frame,stack));
        if(clipped)patch.clipped=true;
        const off=layer.x>=width||layer.y>=height||layer.x+asset.width<=0||layer.y+asset.height<=0;
        if(off)outside++;
        if(!clipped){canClip=true;baseShown=contributing&&!off;}
        if(contributing&&!off&&baseShown)topVisible=id;
        topImage=id;
      }
    }
  }
  append(stack.layers,null,true,0);
  if(!topImage)warnings.push('原稿只有图层组，已保留分组结构，画板暂时为空。');
  else if(empty)warnings.push('已保留 '+empty+' 个空图层组。');
  if(outside)warnings.push(outside+' 个图层完全位于画板外，已保留原始位置和像素。');
  if(shortened)warnings.push(shortened+' 个名称过长，已缩短到 100 个字符以内。');
  return {ops,layerId:topVisible??topImage??ops.at(-1).layerId,warnings};
}
