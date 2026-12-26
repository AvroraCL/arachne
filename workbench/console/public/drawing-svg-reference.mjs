// SVGLoader handles shape geometry and presentation but does not model the
// instance tree. Expand references in an inert XML tree first, so each copy
// inherits its own transform, paint, opacity and label. No external fetches.
import {drawingLayerLimit,planDrawingVector} from './uv-selection-geometry.mjs';

const xlink='http://www.w3.org/1999/xlink';
const svg='http://www.w3.org/2000/svg';
const inkscape='http://www.inkscape.org/namespaces/inkscape';
const graphics=new Set(['g','use','text','image','rect','path','line','polygon','polyline','circle','ellipse']);
const invalid='SVG 实例只能引用本文件内的图形、图层组或符号';
const limit='SVG 实例展开后过于复杂，请拆分文件';
const reference=node=>{
  const links=[...node.attributes].filter(a=>a.localName==='href');
  for(const attr of links){
    if(attr.namespaceURI&&attr.namespaceURI!==xlink||!/^#[^\s#]+$/.test(attr.value.trim()))throw Error(invalid);
  }
  const value=(node.getAttribute('href')??node.getAttributeNS(xlink,'href'))?.trim();
  if(!value)throw Error(invalid);
  return value.slice(1);
};

export function coordinate(node,key,extent){
  const value=node.getAttribute(key);
  if(value===null)return 0;
  const match=/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|px|pt|pc|mm|cm|in)?$/i.exec(value.trim());
  if(!match)throw Error('SVG 实例偏移请使用绝对长度或百分比');
  if(match[2]==='%')return Number(match[1])*extent/100;
  const length=node.ownerDocument.documentElement.createSVGLength();
  length.valueAsString=value.trim();
  const n=length.value;
  if(!Number.isFinite(n))throw Error('SVG 实例偏移无效');
  return n;
}

// SVG symbol viewports use the same aspect policy as standalone files.
// Re-express the Rust normalized mapping as an affine in the host user space.
function symbolFrame(node,width,height){
  const box=node.viewBox?.baseVal;
  if(!node.hasAttribute('viewBox'))return {width,height};
  if(!box?.width||!box.height)throw Error('SVG 符号 viewBox 无效');
  const size=[width,height];
  const {cx,cy,offset,scale,sx,sy}=planDrawingVector({action:'viewport',size,
    view:[box.x,box.y,box.width,box.height],aspect:node.getAttribute('preserveAspectRatio'),
    output:size,frame:[0,0,width,height]});
  const matrix=[sx*scale,0,0,sy*scale,cx+(offset[0]-.5)*sx,cy+(offset[1]-.5)*sy];
  return {width:box.width,height:box.height,transform:'matrix('+matrix.map(v=>v*4096).join(' ')+')'};
}

function symbolInstance(node,source,width,height,defs,copy){
  const dimension=(key,extent)=>node.hasAttribute(key)?coordinate(node,key,extent):
    source.hasAttribute(key)?coordinate(source,key,extent):extent;
  const w=dimension('width',width),h=dimension('height',height);
  const doc=node.ownerDocument,group=doc.createElementNS(svg,'g');
  if(w<0||h<0||!Number.isFinite(w+h))throw Error('SVG 符号尺寸无效');
  if(!w||!h)return group;
  if(source.hasAttribute('refX')||source.hasAttribute('refY')||source.hasAttribute('transform'))
    throw Error('请先将 SVG 符号参考点和变换展开到内部路径');
  const x=coordinate(source,'x',width),y=coordinate(source,'y',height);
  if(x||y)group.setAttribute('transform','translate('+x+' '+y+')');
  const frame=symbolFrame(source,w,h);
  const content=copy(frame.width,frame.height);
  if(frame.transform)content.setAttribute('transform',frame.transform);
  // A symbol normally clips overflowing content to its instance viewport.
  // Keep that boundary separate from any clip on the use itself.
  if((source.style.overflow||source.getAttribute('overflow'))!=='visible'){
    const clip=doc.createElementNS(svg,'clipPath'),box=doc.createElementNS(svg,'rect');
    clip.id='viewport-'+crypto.randomUUID();
    box.setAttribute('width',String(w));
    box.setAttribute('height',String(h));
    clip.append(box);defs.append(clip);
    group.setAttribute('clip-path','url(#'+clip.id+')');
    group.setAttributeNS(inkscape,'inkscape:label',source.getAttributeNS(inkscape,'label')||source.id);
    content.removeAttributeNS(inkscape,'label');
  }
  group.append(content);
  return group;
}

export function resolvePercentages(node,width,height){
  for(const attr of node.attributes){
    if(!/^(?:x|y|width|height|cx|cy|rx|ry|r)$/.test(attr.name)||!attr.value.endsWith('%'))continue;
    const extent=attr.name==='r'?Math.hypot(width,height)/Math.SQRT2:/^(?:height|y|cy|ry)$/.test(attr.name)?height:width;
    const value=Number(attr.value.slice(0,-1))*extent/100;
    if(!Number.isFinite(value))throw Error('SVG 百分比长度无效');
    attr.value=String(value);
  }
}

export function expandSVGReferences(root,width,height){
  if(!root.querySelector('use,symbol'))return root;
  const ids=new Map(),doc=root.ownerDocument,imageLayerLimit=drawingLayerLimit();
  for(const node of root.querySelectorAll('[id]')){
    if(ids.has(node.id))throw Error('SVG 图形标识重复，请在导出前整理 ID');
    ids.set(node.id,node);
  }
  for(const node of root.querySelectorAll('use'))reference(node);
  let nodes=0,bytes=0,shapes=0;
  const stack=new Set();
  const defs=doc.createElementNS(svg,'defs');
  const copy=(node,depth,instance,width,height)=>{
    if(depth>64||++nodes>imageLayerLimit*8)throw Error(limit);
    if(node.localName==='text'&&(bytes+=node.textContent.length)>24*1024*1024)throw Error(limit);
    for(const a of node.attributes){
      bytes+=a.name.length+a.value.length;
      if(bytes>24*1024*1024)throw Error(limit);
    }
    const isUse=node.localName==='use',isSymbol=node.localName==='symbol';
    const result=isUse||isSymbol?doc.createElementNS(svg,'g'):node.cloneNode(node.localName==='text');
    if(isUse||isSymbol){
      for(const a of node.attributes){
        if(['x','y','width','height','href','viewBox','preserveAspectRatio','overflow'].includes(a.localName))continue;
        result.setAttributeNS(a.namespaceURI,a.name,a.value);
      }
      if(node.style.x||node.style.y||node.style.width||node.style.height)
        throw Error('请将 SVG 实例样式中的偏移和尺寸改为属性');
    }
    if(isUse){
      const x=coordinate(node,'x',width),y=coordinate(node,'y',height);
      if(x||y)result.setAttribute('transform',(node.getAttribute('transform')??'')+' translate('+x+' '+y+')');
    }
    // A referenced ID belongs to the definition. Avoid duplicate IDs in the
    // resulting document, while keeping useful layer names on each copy.
    if(instance&&node.id){
      if(!node.hasAttributeNS(inkscape,'label'))result.setAttributeNS(inkscape,'inkscape:label',node.id);
      result.removeAttribute('id');
    }
    if(isUse){
      const id=reference(node),source=ids.get(id);
      if(!source||!graphics.has(source.localName)&&source.localName!=='symbol')throw Error(invalid+' (#'+id.slice(0,72)+')');
      if(stack.has(id))throw Error('SVG 实例存在循环引用');
      stack.add(id);
      if(node.closest('clipPath')&&source.localName==='text')throw Error('请将裁剪文字转为路径');
      // A bare PNG definition has no paint or transform of its own. Keep
      // the instance as one editable layer, even with a label or opacity.
      if(source.localName==='image'&&[...source.attributes].every(a=>
        ['id','width','height','preserveAspectRatio','href'].includes(a.name))){
        const image=copy(source,depth+1,true,width,height);
        for(const attr of result.attributes)image.setAttributeNS(attr.namespaceURI,attr.name,attr.value);
        stack.delete(id);
        return image;
      }
      if(source.localName==='symbol'){
        if(node.closest('clipPath'))throw Error('请将 SVG 裁剪定义中的符号实例转为普通路径');
        result.append(symbolInstance(node,source,width,height,defs,
          (w,h)=>copy(source,depth+2,true,w,h)));
      }else result.append(copy(source,depth+1,true,width,height));
      stack.delete(id);
    }else if(node.localName==='g'||isSymbol){
      for(const child of node.children){
        if(graphics.has(child.localName))result.append(copy(child,depth+1,instance,width,height));
      }
    }else{
      if(++shapes>imageLayerLimit)throw Error(limit);
      resolvePercentages(result,width,height);
    }
    return result;
  };
  const scene=root.cloneNode(true);
  scene.setAttributeNS('http://www.w3.org/2000/xmlns/','xmlns:inkscape',inkscape);
  for(const symbol of scene.querySelectorAll('symbol')){
    if(!symbol.closest('defs'))defs.append(symbol);
  }
  scene.append(defs);
  for(const use of scene.querySelectorAll('use')){
    if(use.closest('defs')&&!use.closest('clipPath'))continue;
    let depth=1;
    for(let parent=use.parentElement;parent;parent=parent.parentElement)depth++;
    use.replaceWith(copy(use,depth,false,width,height));
  }
  return scene;
}
