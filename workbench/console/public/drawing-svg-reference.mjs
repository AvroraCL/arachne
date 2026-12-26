// SVGLoader handles shape geometry and presentation but does not model the
// instance tree. Expand references in an inert XML tree first, so each copy
// inherits its own transform, paint, opacity and label. No external fetches.
import {imageLayerLimit} from './image-layer-batch.mjs';

const xlink='http://www.w3.org/1999/xlink';
const svg='http://www.w3.org/2000/svg';
const inkscape='http://www.inkscape.org/namespaces/inkscape';
const graphics=new Set(['g','use','rect','path','line','polygon','polyline','circle','ellipse']);
const invalid='SVG 实例只能引用本文件内的图形或图层组';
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

function coordinate(node,key,extent){
  const value=node.getAttribute(key);
  if(value===null)return 0;
  const match=/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|px|pt|pc|mm|cm|in)?$/i.exec(value.trim());
  if(!match)throw Error('SVG 实例偏移请使用绝对长度或百分比');
  const n=match[2]==='%'?Number(match[1])*extent/100:node[key].baseVal.value;
  if(!Number.isFinite(n))throw Error('SVG 实例偏移无效');
  return n;
}

export function expandSVGReferences(root,width,height){
  if(!root.querySelector('use'))return root;
  const ids=new Map(),doc=root.ownerDocument;
  for(const node of root.querySelectorAll('[id]')){
    if(ids.has(node.id))throw Error('SVG 图形标识重复，请在导出前整理 ID');
    ids.set(node.id,node);
  }
  for(const node of root.querySelectorAll('use'))reference(node);
  let nodes=0,bytes=0,shapes=0;
  const stack=new Set();
  const copy=(node,depth,instance)=>{
    if(depth>64||++nodes>imageLayerLimit*8)throw Error(limit);
    for(const a of node.attributes){
      bytes+=a.name.length+a.value.length;
      if(bytes>24*1024*1024)throw Error(limit);
    }
    const isUse=node.localName==='use';
    const result=isUse?doc.createElementNS(svg,'g'):node.cloneNode(false);
    if(isUse){
      for(const a of node.attributes){
        if(['x','y','width','height','href'].includes(a.localName))continue;
        result.setAttributeNS(a.namespaceURI,a.name,a.value);
      }
      if(node.style.x||node.style.y)throw Error('请将 SVG 实例样式中的偏移改为 x 和 y 属性');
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
      if(!source||!graphics.has(source.localName))throw Error(invalid+' (#'+id.slice(0,72)+')');
      if(stack.has(id))throw Error('SVG 实例存在循环引用');
      stack.add(id);
      result.append(copy(source,depth+1,true));
      stack.delete(id);
    }else if(node.localName==='g'){
      for(const child of node.children){
        if(graphics.has(child.localName))result.append(copy(child,depth+1,instance));
      }
    }else if(++shapes>imageLayerLimit)throw Error(limit);
    return result;
  };
  const scene=root.cloneNode(true);
  scene.setAttributeNS('http://www.w3.org/2000/xmlns/','xmlns:inkscape',inkscape);
  for(const use of scene.querySelectorAll('use')){
    if(use.closest('defs')&&!use.closest('clipPath'))continue;
    let depth=1;
    for(let parent=use.parentElement;parent;parent=parent.parentElement)depth++;
    use.replaceWith(copy(use,depth,false));
  }
  return scene;
}
