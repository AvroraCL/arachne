// SVGLoader returns geometry only. Traverse the same inert XML tree when it
// also contains labels, keeping the original stacking order with the paths.
import {checkedText,textDefaults,textFonts,textLayerName} from './image-text-style.mjs';
const outline='SVG 文字仅支持水平单行和纯色填充，请先将复杂文字转为路径';
const property=(node,name)=>node.style.getPropertyValue(name)||node.getAttribute(name);
function inherited(node,name,fallback){
  for(let n=node;n;n=n.parentElement){
    const raw=property(n,name)?.trim();
    if(!raw||raw==='inherit'||raw==='unset')continue;
    return raw==='initial'?fallback:raw;
  }
  return fallback;
}

export function svgItems(root,paths){
  if(!root.querySelector('text,image'))return paths;
  const byNode=new Map(paths.map(path=>[path.userData.node,path]));
  const items=[];
  for(const node of root.querySelectorAll('*')){
    const path=byNode.get(node);
    if(path)items.push(path);
    else if(['text','image'].includes(node.localName)&&!node.closest('defs,symbol')){
      items.push({userData:{node,style:{visibility:inherited(node,'visibility','visible')}}});
    }
  }
  return items;
}

const px=/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt)?$/i;
function length(value){
  const match=px.exec(value.trim());
  if(!match)throw Error('请将 SVG 文字位置和字号改为单个数值、px 或 pt');
  const n=Number(match[1])*(match[2]?.toLowerCase()==='pt'?96/72:1);
  if(!Number.isFinite(n))throw Error(outline);
  return n;
}
const typefaces={sourceHan:'Source Han Sans SC',plexMono:'IBM Plex Mono'};
export const svgFamily=(font,fonts)=>Object.hasOwn(typefaces,font)?typefaces[font]:fonts?.[font]?.family;

function fontFor(node,fonts){
  const list=inherited(node,'font-family','');
  const family=list.split(',')[0].trim().replace(/^(["'])(.*)\1$/,'$2');
  const weight=inherited(node,'font-weight','400');
  const value=weight==='normal'?400:weight==='bold'?700:Number(weight);
  const variant=inherited(node,'font-style','normal');
  const normalize=s=>s.toLowerCase().replace(/[ -]/g,'');
  const key=normalize(family);
  const options={...textFonts,...fonts};
  for(const [id,entry] of Object.entries(options)){
    const match=normalize(svgFamily(id,fonts))===key||id==='sourceHan'&&['思源黑体','思源黑体sc'].includes(key);
    if(match&&entry.weights.some(([n])=>n===value)&&variant===(entry.italic?'italic':'normal'))
      return {font:id,weight:value};
  }
  throw Error('SVG 文字找不到匹配的字体和字重（'+(family.slice(0,80)||'未指定字体')+' '+weight.slice(0,12)+
    '），请先添加工程字体，或指定 Source Han Sans SC、IBM Plex Mono 后再导入');
}

export function svgType(node,matrix,viewport,fonts,color){
  const content=node.textContent.replace(/[ \t\r\n]+/g,' ').replace(/^ | $/g,'');
  if(!content)return;
  // The native line shaper is left-to-right. Avoid silently substituting
  // glyphs or discarding per-character positions, shaping or bidi runs.
  if(node.children.length||node.hasAttribute('textLength')||node.hasAttribute('rotate')||
    /[\u0590-\u0dff\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufb1d-\ufeff]|\p{Mark}/u.test(content)||
    (node.closest('[xml\\:space]')?.getAttribute('xml:space')==='preserve'&&content!==node.textContent)||
    inherited(node,'stroke','none')!=='none'||inherited(node,'direction','ltr')!=='ltr'||
    inherited(node,'writing-mode','horizontal-tb')!=='horizontal-tb'||
    !['auto','alphabetic'].includes(inherited(node,'dominant-baseline','auto'))||
    !['auto','baseline','alphabetic'].includes(inherited(node,'alignment-baseline','auto'))||
    ['letter-spacing','word-spacing','baseline-shift'].some(prop=>!['normal','baseline','0','0px'].includes(inherited(node,prop,'0'))))
    throw Error(outline);
  const fill=inherited(node,'fill','black');
  if(fill==='none')return;
  if(/^url/i.test(fill))throw Error(outline);
  const align=new Map([['start','left'],['middle','center'],['end','right']]).get(inherited(node,'text-anchor','start'));
  if(!align)throw Error(outline);
  const size=length(inherited(node,'font-size','16'));
  if(size===0)return;
  if(size<0)throw Error('SVG 文字字号无效');
  // Preserve the input size where possible. The residual scale covers
  // fractional sizes and source artwork outside the native 16–512 px range.
  const fontSize=Math.min(512,Math.max(16,Math.round(size)));
  const text=checkedText({...textDefaults,...fontFor(node,fonts),content,fontSize,align,color:color(fill,node)},fonts);
  const [x,y]=['x','y'].map(k=>length(node.getAttribute(k)||'0')+length(node.getAttribute('d'+k)||'0'));
  const p=matrix.transformPoint({x,y});
  const {scale,offset,cx,cy,sx,sy}=viewport;
  const anchor=[cx+(offset[0]+p.x*scale-.5)*sx,cy+(offset[1]+p.y*scale-.5)*sy];
  const a=matrix.a*sx,b=matrix.b*sy,c=matrix.c*sx,d=matrix.d*sy;
  const w=Math.hypot(a,b),h=Math.hypot(c,d);
  if(a*d-b*c<=0||Math.abs(a*c+b*d)>1e-7*w*h)
    throw Error('暂不支持镜像或斜切的 SVG 文字，请先转为路径');
  const units=[w,h].map(k=>k*scale*size/fontSize);
  return {kind:'text',text,anchor,units,rotation:Math.atan2(b,a)*180/Math.PI,
    name:Array.from(node.getAttribute('inkscape:label')||node.id||textLayerName(text)).slice(0,50).join('')};
}
