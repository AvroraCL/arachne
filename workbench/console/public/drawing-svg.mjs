// Never place untrusted XML in the live DOM. Shape outlines are editable
// cubic paths. Text and embedded PNGs retain their separate source assets.
import {clipBitmaps,detachBitmaps,svgBitmap,svgBytes} from './drawing-svg-bitmap.mjs';
import {SVGLoader} from 'three/addons/loaders/SVGLoader.js';
import {planDrawingVector} from './uv-selection-geometry.mjs';
import {pathPatch} from './chromove-vector.mjs';
import {documentFrame,validDimensions} from './image-document-size.mjs';
import {addVectors} from './drawing-vector.mjs';
import {uvWireSheet} from './drawing-svg-wire.mjs';
export {chooseUVLayers} from './drawing-svg-wire.mjs';
import {svgItems,svgType} from './drawing-svg-text.mjs';
import {resolveSVGStyles} from './drawing-svg-style.mjs';
import {expandSVGReferences} from './drawing-svg-reference.mjs';
import {clipId,clipPlanner,collectClips,placedCrop} from './drawing-svg-clip.mjs';
import {imageCompositionSpace} from './image-color-spaces.mjs';
import {workingHexToLab,labToWorkingHex} from './image-display-rgb.mjs';

const unsupported='请导出静态 SVG，先展开复杂文字和滤镜，并将图片嵌入为 PNG';
const point=p=>[p.x,p.y];
function segments(curve){
  if(curve.isLineCurve)return [[point(curve.v1),point(curve.v2)]];
  if(curve.isQuadraticBezierCurve)return [[point(curve.v0),point(curve.v1),point(curve.v2)]];
  if(curve.isCubicBezierCurve)return [[point(curve.v0),point(curve.v1),point(curve.v2),point(curve.v3)]];
  if(!curve.isEllipseCurve)throw Error('不支持此类 SVG 曲线');
  // At most 45 degrees per cubic. Elliptical tangents include rotation and radii.
  const {aEndAngle:end,aStartAngle:start,aClockwise:reverse,aRotation:rotation,xRadius:rx,yRadius:ry}=curve;
  const tau=Math.PI*2;
  let delta=((end-start)%tau+tau)%tau;
  if(!delta&&start!==end)delta=tau;
  if(reverse&&delta)delta=delta===tau?-tau:delta-tau;
  const count=Math.ceil(Math.abs(delta)/(Math.PI/4)),step=delta/count,k=4/3*Math.tan(step/4);
  const handle=(p,a,d)=>{
    const x=-rx*Math.sin(a)*d,y=ry*Math.cos(a)*d;
    return [p.x+x*Math.cos(rotation)-y*Math.sin(rotation),p.y+x*Math.sin(rotation)+y*Math.cos(rotation)];
  };
  return Array.from({length:count},(_,i)=>{
    const a=curve.getPoint(i/count),b=curve.getPoint((i+1)/count);
    return [point(a),handle(a,start+i*step,k),handle(b,start+(i+1)*step,-k),point(b)];
  });
}

// Reuse a 1-pixel scratch context for CSS colour normalization across all paths.
let scratch;
function color(value,node){
  if(/^currentcolor$/i.test(value)){
    value='#000000';
    for(let n=node;n;n=n.parentElement){
      const ink=n.style.color||n.getAttribute('color');
      if(!ink||/^(?:currentcolor|inherit|unset)$/i.test(ink))continue;
      value=ink;
      break;
    }
  }
  if(!value||value==='none')return null;
  if(!CSS.supports('color',value)||/var\(|currentColor|inherit/i.test(value))throw Error('SVG 颜色无效，请使用不透明 RGB 颜色');
  if(!scratch){
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=1;
    scratch=canvas.getContext('2d');
  }
  const ctx=scratch;
  ctx.fillStyle=value;
  if(!/^#[0-9a-f]{6}$/i.test(ctx.fillStyle))throw Error('请把颜色透明度改为图层不透明度');
  return ctx.fillStyle;
}

// A shape layer can only span the projected extrema of its ink. Axis-aligned
// full ramps are exact even on curves. On polygonal paths, also allow oblique
// ramps whose projection reaches exactly 0 and 1 in objectBoundingBox space.
function gradientNormal(path,matrix,x1,y1,x2,y2){
  const x=x2-x1,y=y2-y1;
  const spans=(a,b)=>a===0&&b===1||a===1&&b===0;
  if(y===0&&spans(x1,x2)||x===0&&spans(y1,y2))return [x,y];
  if(x&&y&&Number.isFinite(x+y)){
    const inverse=matrix.inverse(),points=[];
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const sub of path.subPaths)for(const curve of sub.curves){
      if(!curve.isLineCurve)return;
      for(const point of [curve.v1,curve.v2]){
        const p=inverse.transformPoint(point);
        points.push(p);
        left=Math.min(left,p.x);right=Math.max(right,p.x);
        top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);
      }
    }
    const width=right-left,height=bottom-top;
    let low=Infinity,high=-Infinity;
    for(const p of points){
      const t=(((p.x-left)/width-x1)*x+((p.y-top)/height-y1)*y)/(x*x+y*y);
      low=Math.min(low,t);high=Math.max(high,t);
    }
    if(Math.abs(low)<1e-7&&Math.abs(high-1)<1e-7)return [x/width,y/height];
  }
}

// Project in the owner's user space with the same Rust curve extrema
// used by editable gradients, including for transformed object-box clips.
function projector(paths,matrix){
  const inv=matrix.inverse();
  const parts=paths.flatMap(path=>path.subPaths.map(sub=>sub.curves.flatMap(segments).map(curve=>curve.map(([x,y])=>{
    const p=inv.transformPoint({x,y});
    return [p.x,p.y];
  })))).filter(part=>part.length);
  if(!parts.length)return;
  const min=[Infinity,Infinity],max=[-Infinity,-Infinity];
  for(const part of parts)for(const seg of part)for(const point of seg)for(let i=0;i<2;i++){
    min[i]=Math.min(min[i],point[i]);max[i]=Math.max(max[i],point[i]);
  }
  const side=Math.max(max[0]-min[0],max[1]-min[1]);
  if(!side)return;
  const normalized=parts.map(segments=>planDrawingVector({action:'convert',segments,closed:true,
    offset:min.map(v=>-v/side),scale:1/side}));
  return angle=>planDrawingVector({action:'project',paths:normalized,size:[side,side],angle})
    .map(([x,y])=>[x+min[0],y+min[1]]);
}

// A user-space gradient is representable when both endpoints coincide with
// the ink extrema along its axis.
function userNormal(path,matrix,x1,y1,x2,y2){
  const dx=x2-x1,dy=y2-y1,length=Math.hypot(dx,dy);
  if(!Number.isFinite(length)||!length)return;
  const projection=projector([path],matrix);
  if(!projection)return;
  const points=projection(Math.atan2(dy,dx)*180/Math.PI);
  const position=([x,y])=>((x-x1)*dx+(y-y1)*dy)/(length*length);
  if(Math.abs(position(points[0]))<.0001&&Math.abs(position(points[1])-1)<.0001)return [dx,dy];
}

function usesLinearRGB(element){
  for(let node=element;node;node=node.parentElement){
    const mode=(node.style.getPropertyValue('color-interpolation')||node.getAttribute('color-interpolation'))?.trim().toLowerCase();
    if(!mode||mode==='inherit'||mode==='unset')continue;
    return mode==='linearrgb';
  }
  return false;
}

function gradient(root,value,matrix,path){
  const id=/^url\(\s*["']?#([^"'\s)]+)["']?\s*\)$/.exec(value)?.[1];
  if(!id)return {fill:color(value,path.userData.node)};
  const source=root.getElementById(id),stops=source?.children;
  const length=(attribute,fallback)=>{
    const v=source.getAttribute(attribute);
    if(v===null)return fallback;
    const text=v.trim();
    if(!text)return NaN;
    return text.endsWith('%')?Number(text.slice(0,-1))/100:Number(text);
  };
  if(source?.localName!=='linearGradient'||stops.length!==2||source.hasAttribute('gradientTransform')||
     [...stops].some((stop,i)=>stop.localName!=='stop'||stop.offset.baseVal!==i||
       (alpha(stop,'stop-opacity')??1)!==1))
    throw Error('仅支持从 0% 到 100% 的不透明双色线性渐变');
  const user=source.getAttribute('gradientUnits')==='userSpaceOnUse';
  if(user&&(!source.hasAttribute('x2')||['x1','x2','y1','y2'].some(k=>source.getAttribute(k)?.includes('%'))))
    throw Error('SVG 用户空间渐变需要绝对坐标');
  const normal=(user?userNormal:gradientNormal)(path,matrix,length('x1',0),length('y1',0),length('x2',1),length('y2',0));
  if(!normal)throw Error('此 SVG 渐变无法覆盖整个轮廓，请调整渐变起止位置，或转为 PNG 后导入');
  const [x,y]=normal;
  const ink=node=>color(node.style.stopColor||node.getAttribute('stop-color')||'#000',node);
  // Map the gradient's normal with the inverse transpose, including reflections.
  const sign=Math.sign(matrix.a*matrix.d-matrix.b*matrix.c);
  const angle=Math.atan2(sign*(matrix.a*y-matrix.c*x),sign*(matrix.d*x-matrix.b*y));
  // SVG gradients inherit color-interpolation from the paint server's
  // ancestors, not from the path referencing that paint server.
  return {fill:ink(stops[0]),fillEnd:ink(stops[1]),fillAngle:angle*180/Math.PI,
    ...(!usesLinearRGB(source)&&{fillInterpolation:'sRGB'})};
}

// SVG opacity acts on the composited element. Fill and stroke opacity inherit
// separately and can be overridden with either a number or a percentage.
function alpha(node,key){
  const value=(node.style.getPropertyValue(key)||node.getAttribute(key))?.trim();
  if(!value)return;
  if(key==='fill-opacity'||key==='stroke-opacity'){
    if(value==='inherit'||value==='unset')return;
    if(value==='initial')return 1;
  }
  if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i.test(value))
    throw Error('请将 SVG 不透明度设为数值或百分比');
  return Math.min(1,Math.max(0,parseFloat(value)/(value.endsWith('%')?100:1)));
}

function paintAlpha(node,key){
  for(let n=node;n;n=n.parentElement){
    const value=alpha(n,key);
    if(value!==undefined)return value;
  }
  return 1;
}

function parseSVG(text){
  if(typeof text!=='string'||text.length>svgBytes||new TextEncoder().encode(text).length>svgBytes)
    throw Error('SVG 文件不能超过 24 MiB');
  if(/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text))throw Error(unsupported);
  const xml=new DOMParser().parseFromString(text,'image/svg+xml'),root=xml.documentElement;
  if(root.nodeName!=='svg'||root.namespaceURI!=='http://www.w3.org/2000/svg'||xml.querySelector('parsererror'))
    throw Error('SVG 格式无效');
  const allowed=new Set(['svg','style','text','image','title','desc','g','use','symbol','defs','clipPath','linearGradient','stop','rect','path','line','polygon','polyline','circle','ellipse']);
  let normalized=false;
  // Inkscape's editor state and RDF metadata have no painting semantics.
  // Remove the subtrees before SVGLoader sees them. No external resources.
  for(const node of [...root.children]){
    if(node.namespaceURI===root.namespaceURI&&node.localName==='metadata'||
       node.namespaceURI==='http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd'&&node.localName==='namedview'){
      node.remove();normalized=true;
    }
  }
  // Reject active content and excessive nesting before matching CSS selectors.
  for(const node of xml.querySelectorAll('*')){
    if(['tspan','textPath'].includes(node.localName)||node.localName==='text'&&(node.children.length||node.closest('clipPath')))
      throw Error('SVG 分段、沿路径或参与裁剪定义的文字请先转换为路径');
    if(!allowed.has(node.nodeName)||node!==root&&node.localName==='svg'||node.namespaceURI!==root.namespaceURI||
       [...node.attributes].some(a=>/^(on|filter$|mask$)/i.test(a.localName)||a.name==='xml:base'||
         a.localName==='href'&&!['use','image'].includes(node.localName)))throw Error(unsupported);
    let depth=0;
    for(let p=node;p;p=p.parentElement)if(++depth>64)throw Error('SVG 嵌套层数过多');
  }
  const images=detachBitmaps(root);
  if(resolveSVGStyles(root)||images.length)normalized=true;
  const neutral={'mix-blend-mode':'normal','vector-effect':'none','marker-start':'none','marker-mid':'none',
    'marker-end':'none',marker:'none','paint-order':'normal','stroke-dasharray':'none'};
  for(const node of xml.querySelectorAll('*')){
    if(node.parentElement?.localName==='clipPath'&&node.localName==='g')
      throw Error('请展开 SVG 裁剪定义中的图层组');
    clipId(node);
    const styles=node.style;
    // SVGLoader reads presentation attributes only. A CSS transform replaces
    // the attribute, so normalize it once in this detached, inert XML document.
    if([styles?.translate,styles?.rotate,styles?.scale].some(v=>v&&v!=='none'))
      throw Error('请先将 SVG 变换原点和独立变换展开为二维矩阵');
    if(styles?.transform){
      let matrix;
      try{matrix=styles.transform==='none'?new DOMMatrix():new DOMMatrix(styles.transform);}catch{}
      if(!matrix?.is2D||!node.transform||node===root)
        throw Error('请将 SVG 样式变换改为绝对长度的二维变换');
      const {a,b,c,d,e,f}=matrix;
      node.setAttribute('transform','matrix('+[a,b,c,d,e,f].join(' ')+')');
      styles.removeProperty('transform');
      normalized=true;
    }
    // Origin and reference box declarations have no effect on translations
    // or untransformed artwork. Many exporters write them on every group.
    const origin=styles?.transformOrigin||node.getAttribute('transform-origin');
    if(node.hasAttribute('transform')&&(origin||styles?.transformBox)){
      const m=node.transform?.baseVal.consolidate()?.matrix;
      const zero=!origin||/^(?:0(?:px|%)?\s+){1,2}0(?:px|%)?$/.test(origin.trim());
      const view=!styles?.transformBox||styles.transformBox==='view-box';
      if(m&&(m.a!==1||m.b!==0||m.c!==0||m.d!==1)&&!(zero&&view))
        throw Error('请先将 SVG 变换原点和独立变换展开为二维矩阵');
    }
    if(Object.entries(neutral).some(([prop,initial])=>{
      const value=styles?.getPropertyValue(prop)||node.getAttribute(prop);
      return value&&value.trim()!==initial;
    }))
      throw Error('暂不支持此 SVG 外观，请先展开变换、混合模式、标记与描边效果');
    if(node.style?.mask||node.style?.filter)throw Error(unsupported);
  }
  const view=root.viewBox.baseVal;
  const size=(attr,fallback)=>{
    const v=root.getAttribute(attr);
    return Math.round(!v||v.endsWith('%')?fallback:root[attr].baseVal.value);
  };
  const width=size('width',view.width),height=size('height',view.height);
  if(!validDimensions(width,height))throw Error('请在 SVG 中设置有效的宽高或 viewBox，最长边不超过 8192');
  if(root.hasAttribute('viewBox')&&(!view.width||!view.height))throw Error('SVG viewBox 无效');
  const scene=expandSVGReferences(root,view.width||width,view.height||height);
  if(images.length)clipBitmaps(scene,images,view.width||width,view.height||height);
  if(scene.querySelector('clipPath'))normalized=true;
  const definitions=collectClips(scene,view.width||width,view.height||height);
  return {source:normalized||scene!==root?new XMLSerializer().serializeToString(scene):text,width,height,definitions,images,
    aspect:root.getAttribute('preserveAspectRatio'),view:view.width?[view.x,view.y,view.width,view.height]:[0,0,width,height]};
}

// A stroke's direction and width depend on the complete transform, not its
// average scale. Rebase the nodes onto the ellipse axes computed by Rust.
function strokePatch(path,holes,ink,stroke,axes,{cx,cy,sx,sy}){
  const point=([x,y])=>[cx+(x-.5)*sx,cy+(y-.5)*sy];
  const vector=([x,y])=>[x*sx,y*sy];
  const map=part=>({...part,anchors:part.anchors.map(a=>({
    point:point(a.point),...(a.incoming&&{incoming:vector(a.incoming)}),...(a.outgoing&&{outgoing:vector(a.outgoing)})
  }))});
  const {angle,rotation,stretch}=axes;
  let {strokeWidth,scale}=axes;
  // A 1.5 px stroke normally uses a 2-unit brush at 75% scale. Fitting
  // a full sheet into 4096 units would enlarge it again and round a
  // second time. Use a coarser local unit; keep the product unchanged.
  if(holes?.length&&!ink.fill&&strokeWidth>1&&scale*4096<1){
    const units=Math.max(1,Math.floor(strokeWidth*scale*4096));
    scale*=strokeWidth/units;
    strokeWidth=units;
  }
  const layer={rotation,stretch,scale,shape:{width:1,height:1}};
  const patch=pathPatch(map(path),{...ink,fillAngle:angle,stroke,strokeWidth},layer,undefined,holes?.map(map));
  if(rotation)patch.rotation=rotation;
  if(stretch.some(k=>Math.abs(k-1)>1e-10))patch.stretch=stretch;
  return patch;
}

export function svgPlan(text,name,{image,documentId=crypto.randomUUID(),selectedId,position,workingSpace,fonts={}}={}){
  // CLI imports have no dialog. Preserve island boundaries by default.
  // A materialized sheet from the editor already carries explicit subpaths.
  const wire=uvWireSheet(text);
  const {source,width,height,view,aspect,definitions,images}=parseSVG(wire?wire.materialize(false):text),used=new Map();
  const {paths,xml}=new SVGLoader().parse(source);
  const layout={action:'viewport',size:[width,height],view,aspect,
    output:[image?.width??width,image?.height??height],frame:documentFrame(image??{width,height}),
    position:position&&[position.x,position.y]};
  const viewport=planDrawingVector(layout);
  const {zoom,scale,offset,cx,cy,sx,sy}=viewport;
  const space=imageCompositionSpace(image)??workingSpace??'srgb';
  const convert=hex=>hex&&!['srgb','linear'].includes(space)?labToWorkingHex(workingHexToLab(hex,'srgb'),space).hex:hex;
  // Keep full layer opacity editable. Normal layers and isolated groups
  // imported from SVG composite in encoded sRGB when the document is sRGB.
  const composition=node=>usesLinearRGB(node)?{}:{blendSpace:'srgb'};
  const clipFor=clipPlanner({definitions,paths,viewport,segments,projector,images,view});
  const patches=[],groups=new Map(),masks=new Map();
  // Insert each translucent group once, immediately before its first visible
  // child. Applying its opacity to each path would darken overlapping shapes.
  function parentOf(ancestors){
    let parentIndex;
    for(const [node,opacity] of ancestors.reverse()){
      if(!groups.has(node)){
        const clipped=clipId(node);
        if(clipped)masks.set(patches.length,clipFor(node));
        const name=Array.from(node.getAttribute('inkscape:label')||node.id||(clipped?'SVG 裁剪':'SVG 组')).slice(0,50).join('');
        groups.set(node,patches.length);
        patches.push({kind:'group',parentIndex,name,opacity,blend:'normal',...composition(node)});
      }
      parentIndex=groups.get(node);
    }
    return parentIndex;
  }
  for(const path of svgItems(xml,paths)){
    const {node,style}=path.userData;
    let hidden=style.visibility==='hidden'||style.visibility==='collapse';
    const transform=new DOMMatrix(),ancestors=[];
    let opacity=1;
    for(let n=node;n;n=n.parentElement){
      if((n.style.display||n.getAttribute('display'))==='none')hidden=true;
      const amount=alpha(n,'opacity')??1;
      if(!amount)hidden=true;
      else if(n===node){
        opacity=amount;
        if(clipId(n))ancestors.push([n,1]);
      }
      else if(clipId(n)||amount<1||n.localName==='g'&&(n.hasAttribute('inkscape:label')||n.id))ancestors.push([n,amount]);
      const matrix=n.transform?.baseVal.consolidate()?.matrix;
      if(matrix)transform.preMultiplySelf(matrix);
    }
    const area=Math.abs(transform.a*transform.d-transform.b*transform.c);
    if(hidden||area===0)continue;
    if(node.localName==='image'){
      const picture=svgBitmap(node,transform,viewport,images,view,used);
      if(picture)patches.push({parentIndex:parentOf(ancestors),opacity,...composition(node),...picture});
      continue;
    }
    if(node.localName==='text'){
      const label=svgType(node,transform,viewport,fonts,(value,owner)=>convert(color(value,owner)));
      opacity*=paintAlpha(node,'fill-opacity');
      if(label&&opacity)patches.push({parentIndex:parentOf(ancestors),opacity,...composition(node),...label});
      continue;
    }
    const ink=node.localName==='line'?{fill:null}:gradient(xml,style.fill,transform,path);
    ink.fill=convert(ink.fill);
    if(ink.fillEnd)ink.fillEnd=convert(ink.fillEnd);
    const stroke=style.strokeWidth?convert(color(style.stroke,node)):null;
    if(!stroke&&!ink.fill)continue;
    const fillAlpha=ink.fill?paintAlpha(node,'fill-opacity'):1;
    const strokeAlpha=stroke?paintAlpha(node,'stroke-opacity'):1;
    if(stroke&&ink.fill&&strokeAlpha!==fillAlpha)throw Error('请将不同透明度的描边和填充分离');
    opacity*=stroke?strokeAlpha:fillAlpha;
    if(!opacity)continue;
    const axes=stroke&&planDrawingVector({action:'strokeAxes',axes:[sx,sy],
      matrix:[transform.a,transform.b,transform.c,transform.d],thickness:style.strokeWidth*zoom,angle:ink.fillAngle});
    const contours=[];
    for(const sub of path.subPaths){
      if(!sub.curves.length)continue;
      const closed=sub.autoClose||['rect','ellipse','circle','polygon'].includes(node.localName)||
        sub.curves[0].getPoint(0).distanceTo(sub.curves.at(-1).getPoint(1))<1e-7;
      if(!closed&&ink.fill&&stroke)throw Error('开放路径同时带有描边与填充，请先闭合或分离');
      contours.push(planDrawingVector({action:'convert',segments:sub.curves.flatMap(segments),closed:!!(closed||ink.fill),offset,scale}));
    }
    const label=node.getAttribute('inkscape:label')||node.id||node.closest('g[id]')?.id||'轮廓 '+(patches.length+1);
    // Keep independently stroked subpaths in one editable layer. A new
    // move-to starts a new subpath and is never a connector or a fill.
    if(!ink.fill&&stroke&&contours.length&&node.getAttribute('data-arachne-strokes')==='1'){
      const [first,...rest]=contours;
      if(contours.length>1024||contours.reduce((n,c)=>n+c.anchors.length,0)>16384)
        throw Error('复合线稿过于复杂，请先拆分路径');
      const patch=strokePatch(first,rest,ink,stroke,axes,viewport);
      patches.push({parentIndex:parentOf(ancestors),name:Array.from(label).slice(0,50).join(''),opacity,...composition(node),...patch});
      continue;
    }
    const compound=ink.fill&&contours.length>1;

    const regions=compound?planDrawingVector({action:'decompose',paths:contours,evenodd:style.fillRule==='evenodd'}):
      contours.map(path=>({path}));
    if(compound&&stroke&&regions.length+regions.reduce((n,r)=>n+r.holes.length,0)!==contours.length)
      throw Error('请先拆分重叠路径的填充和描边，以保留所有内圈的描边');
    if(ink.fillEnd&&regions.length>1)throw Error('暂不支持跨多个独立轮廓的连续渐变，请分离渐变');
    if(!regions.length)continue;
    const parentIndex=parentOf(ancestors);
    for(const [index,{path:geometry,holes}] of regions.entries()){
      const suffix=regions.length>1?' '+(index+1):'';
      const patch=stroke?strokePatch(geometry,holes,ink,stroke,axes,viewport):
        pathPatch(geometry,{...ink,stroke:null,strokeWidth:1},null,undefined,holes);
      if(!stroke){
        patch.x=cx+(patch.x-.5)*sx;
        patch.y=cy+(patch.y-.5)*sy;
        const base=Math.max(1/4096,Math.min(4,patch.scale*Math.min(Math.max(sx,sy),Math.min(sx,sy)/.05)));
        const stretch=[sx,sy].map(k=>k*patch.scale/base);
        if(stretch.some(k=>k<.05||k>8))throw Error('SVG 超出图层变换范围，请作为新图像打开');
        patch.scale=base;
        if(stretch.some(k=>Math.abs(k-1)>1e-10))patch.stretch=stretch;
      }
      patches.push({parentIndex,name:Array.from(label).slice(0,50-suffix.length).join('')+suffix,opacity,...composition(node),...patch});
    }
  }
  if(image)placedCrop(layout,patches,masks,images,used,composition(xml));
  const added=addVectors(documentId,image?.layers??[],selectedId,patches);
  const create={op:'image',action:'create',documentId,patch:{name:Array.from(name).slice(0,50).join(''),width,height}};
  const layerId=added.at(-1).layerId;
  for(const [index,selection] of masks){
    added.push({op:'image',action:'createMask',documentId,layerId:added[index].layerId,reveal:!!selection,
      ...(selection&&{rect:[0,0,1,1],regions:selection.regions})});
  }
  // Keep ordinary plans portable. A larger sprite sheet needs one atomic
  // import instead of independently committed chunks of 128 commands.
  const steps=image?added:[create,...added];
  const operations=used.size||steps.length>128||added.some(s=>s.kind==='text')?
    [{op:'image',action:'importSvg',documentId,steps,...(used.size&&{images:[...used.keys()]})}]:steps;
  return {documentId,layerId,operations};
}
