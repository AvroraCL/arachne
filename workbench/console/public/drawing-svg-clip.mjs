// SVG's clipPath is a union of silhouettes in the clipped element's local
// coordinates. Reuse native selection masks so the source paths, their
// opacity and their gradient endpoints stay fully editable after clipping.
import {SVGLoader} from 'three/addons/loaders/SVGLoader.js';
import {planDrawingVector} from './uv-selection-geometry.mjs';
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

export function clipPlanner({definitions,paths,viewport,segments,projector}){
  const {cx,cy,sx,sy,scale,offset}=viewport;
  let budget=0;
  return owner=>{
    const id=clipId(owner),def=definitions.get(id);
    if(!def)throw Error('SVG 找不到本地裁剪路径 #'+id.slice(0,72));
    const matrix=localMatrix(owner);
    if(def.object){
      if(owner.localName==='image'||owner.querySelector('image'))throw Error('请先展开按图片边界裁剪的 SVG 蒙版');
      if(owner.localName==='text'||owner.querySelector('text'))throw Error('请先展开按文字边界裁剪的 SVG 蒙版');
      const members=paths.filter(p=>owner.contains(p.userData.node));
      const projection=projector(members,matrix);
      if(!projection)return null;
      const [[left],[right]]=projection(0),[[,top],[,bottom]]=projection(90);
      if(right<=left||bottom<=top)return null;
      matrix.translateSelf(left,top).scaleSelf(right-left,bottom-top);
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
