// SVG's clipPath is a union of silhouettes in the clipped element's local
// coordinates. Reuse native selection masks so the source paths, their
// opacity and their gradient endpoints stay fully editable after clipping.
import {SVGLoader} from 'three/addons/loaders/SVGLoader.js';
import {imagePlacementGeometry,planDrawingVector} from './uv-selection-geometry.mjs';
import {bitmapBounds} from './drawing-svg-bitmap.mjs';
import {resolvePercentages} from './drawing-svg-reference.mjs';

const svg='http://www.w3.org/2000/svg';
const property=(node,name)=>(node.style?.getPropertyValue(name)||node.getAttribute(name))?.trim();
const nested='请先展开 SVG 裁剪定义内的嵌套裁剪和图层组';
export function clipId(node){
  const value=property(node,'clip-path');
  if(!value||value==='none')return null;
  const id=/^url\(\s*(["']?)#([^"'\s#()]+)\1\s*\)$/i.exec(value)?.[2];
  if(!id)throw Error('SVG 裁剪仅支持本地 clipPath 引用');
  return id;
}

function clipRule(node){
  for(let n=node;n;n=n.parentElement){
    const value=property(n,'clip-rule');
    if(value&&value!=='inherit'&&value!=='unset')return value==='evenodd';
  }
  return false;
}

export function collectClips(root,width,height){
  const definitions=new Map();
  for(const clip of root.querySelectorAll('clipPath')){
    if(clip.querySelector('image'))throw Error('请将 SVG 裁剪中的图片转为路径');
    if(clip.querySelector('text'))throw Error('请将 SVG 裁剪文字转为路径');
    const units=clip.getAttribute('clipPathUnits')||'userSpaceOnUse';
    if(!['objectBoundingBox','userSpaceOnUse'].includes(units))throw Error('SVG 裁剪单位无效');
    if(clipId(clip)||clip.querySelector('clipPath'))throw Error(nested);
    const object=units==='objectBoundingBox';
    const doc=root.ownerDocument,wrapper=doc.createElementNS(svg,'svg'),g=doc.createElementNS(svg,'g');
    wrapper.append(g);
    for(const attr of ['transform','visibility','style','display']){
      if(clip.hasAttribute(attr))g.setAttribute(attr,clip.getAttribute(attr));
    }
    if(clipRule(clip))g.setAttribute('clip-rule','evenodd');
    while(clip.firstElementChild)g.append(clip.firstElementChild);
    for(const node of g.querySelectorAll('*')){
      if(clipId(node))throw Error(nested);
      resolvePercentages(node,object?1:width,object?1:height);
    }
    if(clip.id){
      if(definitions.has(clip.id))throw Error('SVG 裁剪标识重复');
      definitions.set(clip.id,{object,wrapper,evenodd:clipRule(clip)});
    }
    // Never let SVGLoader paint clip geometry outside <defs>.
    clip.remove();
  }
  return definitions;
}

function localMatrix(node){
  const matrix=new DOMMatrix();
  for(let n=node;n;n=n.parentElement){
    const next=n.transform?.baseVal.consolidate()?.matrix;
    if(next)matrix.preMultiplySelf(next);
  }
  return matrix;
}

const corners=[[0,0],[1,0],[1,1],[0,1]];

// Object bounding boxes include the image viewport (including letterboxing),
// in the clipped element's local space, before its own transform is applied.
function objectBox(owner,matrix,projection,images,view){
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  if(projection){
    [[left],[right]]=projection(0);
    [[,top],[,bottom]]=projection(90);
  }
  const bitmaps=owner.localName==='image'?[owner]:owner.querySelectorAll('image');
  const inverse=matrix.inverse();
  for(const node of bitmaps){
    if(node.closest('defs,symbol'))continue;
    let hidden=false;
    for(let n=node;n&&n!==owner;n=n.parentElement)if(property(n,'display')==='none')hidden=true;
    if(hidden)continue;
    const box=bitmapBounds(node,images,view);
    const local=inverse.multiply(localMatrix(node));
    for(const [u,v] of corners){
      const {x,y}=local.transformPoint({x:box.x+u*box.width,y:box.y+v*box.height});
      left=Math.min(left,x);right=Math.max(right,x);
      top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
  }
  if(right>left&&bottom>top)return [left,top,right-left,bottom-top];
}

export function clipPlanner({definitions,paths,viewport,segments,projector,images,view}){
  const {cx,cy,sx,sy,scale,offset}=viewport;
  let budget=0;
  return owner=>{
    const id=clipId(owner),def=definitions.get(id);
    if(!def)throw Error('SVG 找不到本地裁剪路径 #'+id.slice(0,72));
    const matrix=localMatrix(owner);
    if(def.object){
      if(owner.localName==='text'||owner.querySelector('text'))throw Error('请先展开按文字边界裁剪的 SVG 蒙版');
      const members=paths.filter(p=>owner.contains(p.userData.node));
      const box=objectBox(owner,matrix,projector(members,matrix),images,view);
      if(!box)return null;
      matrix.translateSelf(box[0],box[1]).scaleSelf(box[2],box[3]);
    }
    const point=([x,y])=>[
      cx+(offset[0]-.5+(matrix.a*x+matrix.c*y+matrix.e)*scale)*sx,
      cy+(offset[1]-.5+(matrix.b*x+matrix.d*y+matrix.f)*scale)*sy
    ];
    def.paths??=new SVGLoader().parse(new XMLSerializer().serializeToString(def.wrapper)).paths;
    const shapes=[];
    if(def.paths.length>64)throw Error('SVG 裁剪路径过于复杂，请先简化轮廓');
    for(const geometry of def.paths){
      const {node,style}=geometry.userData;
      let hidden=style.visibility==='hidden'||style.visibility==='collapse';
      for(let n=node;n&&!hidden;n=n.parentElement)hidden=property(n,'display')==='none';
      if(hidden||node.localName==='line')continue;
      const rings=geometry.subPaths.filter(s=>s.curves.length).map(s=>{
        budget+=s.curves.length;
        if(budget>131072)throw Error('SVG 裁剪实例过多，请先简化轮廓');
        return s.curves.flatMap(segments).map(curve=>curve.map(point));
      });
      if(rings.length)shapes.push({paths:rings,evenodd:clipRule(node)});
    }
    // Chromium and librsvg apply a common even-odd rule to the combined
    // outline when all children inherit it from the clip definition.
    // With separate rules use SVG's union of individual silhouettes.
    if(def.evenodd&&shapes.length>1&&shapes.every(shape=>shape.evenodd)){
      return planDrawingVector({action:'clip',shapes:[{paths:shapes.flatMap(s=>s.paths),evenodd:true}]});
    }
    return planDrawingVector({action:'clip',shapes});
  };
}

// An SVG opened on its own board already has a hard viewport. When placed
// inside a larger board, keep out-of-frame ink behind a removable group mask.
export function placedCrop(layout,patches,masks,images,used,composition){
  const {size:[w,h],frame:[x,y,fw,fh]}=layout;
  const fit=planDrawingVector({...layout,view:[0,0,w,h],aspect:'none'});
  const dx=fit.sx*fit.scale*w,dy=fit.sy*fit.scale*h;
  const left=fit.cx-dx/2,top=fit.cy-dy/2,right=left+dx,bottom=top+dy;
  const eps=1e-8;
  const outside=([u,v])=>u<left-eps||u>right+eps||v<top-eps||v>bottom+eps;
  if(!outside([x/4096,y/4096])&&!outside([(x+fw)/4096,(y+fh)/4096]))return;
  const sizes=[];
  for(const png of images)if(used.has(png.data))sizes[used.get(png.data)]=png;
  const clips=patches.some(item=>{
    if(item.kind==='group')return false;
    // Exact glyph extents aren't known until the project font is rendered.
    if(item.kind==='text')return true;
    const bounds=imagePlacementGeometry(item.shape??sizes[item.png],{stretch:[1,1],rotation:0,...item});
    const points=bounds.toCanvasPoints(corners);
    if(!points.some(outside))return false;
    if(!item.shape)return true;
    // Editable path bitmaps include a small padding margin. Only actual ink
    // crossing the edge should introduce a new group around ordinary paths.
    const {width,height,geometry,contours=[],stroke,strokeWidth}=item.shape;
    return [0,1].some(i=>{
      const x=(points[1][i]-points[0][i])/width,y=(points[3][i]-points[0][i])/height;
      const angle=Math.atan2(y,x)*180/Math.PI;
      const [low,high]=planDrawingVector({action:'project',paths:[geometry,...contours],size:[width,height],angle})
        .map(([u,v])=>points[0][i]+u*x+v*y);
      const padding=stroke?Math.hypot(x,y)*strokeWidth/2:0;
      return low-padding<(i?top:left)-eps||high+padding>(i?bottom:right)+eps;
    });
  });
  if(!clips)return;
  const rect=corners.map(([u,v])=>[left+dx*u,top+dy*v]);
  const path=rect.map((p,i)=>[p,rect[(i+1)%4]]);
  const selection=planDrawingVector({action:'clip',shapes:[{paths:[path],evenodd:false}]});
  for(const patch of patches)patch.parentIndex=(patch.parentIndex??-1)+1;
  patches.unshift({kind:'group',opacity:1,blend:'normal',name:'SVG 画框',...composition});
  for(const [index,value] of [...masks].reverse()){
    masks.delete(index);
    masks.set(index+1,value);
  }
  masks.set(0,selection);
}
