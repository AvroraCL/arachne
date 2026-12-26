// Never fetch an SVG image or put it into the page. Keep a single encoded copy
// per bitmap while expanding <use>. Only the Rust asset intake decodes pixels.
import {capacity,drawingLayerLimit,planDrawingVector} from './uv-selection-geometry.mjs';
import {coordinate} from './drawing-svg-reference.mjs';

const xlink='http://www.w3.org/1999/xlink';
const svg='http://www.w3.org/2000/svg';
const invalid='SVG 图片仅支持内嵌的静态 PNG，请先嵌入图片并移除外部链接';
export const svgBytes=24*1024*1024;
const tooLarge='SVG 内嵌图片超过当前容量，请缩小图片或拆分文件';
const maxPixels=()=>Math.min(512,Math.max(64,Math.floor(capacity.memoryMiB/8)))*1024*1024;

// This is an admission estimate, never a replacement for PNG validation.
export function pngSize(data){
  if(typeof data!=='string'||data.length<32||data.length>svgBytes||!data.startsWith('iVBORw0KGgoAAAANSUhEUg')||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error(invalid);
  const bytes=Uint8Array.from(atob(data.slice(0,32)),c=>c.charCodeAt(0));
  if(bytes.length!==24)throw Error(invalid);
  const view=new DataView(bytes.buffer),width=view.getUint32(16),height=view.getUint32(20);
  if(!width||!height||width>8192||height>8192)throw Error('SVG 内嵌 PNG 宽高必须为 1 至 8192 像素');
  return {width,height};
}

export function checkSvgPngs(images){
  if(!Array.isArray(images)||images.length>drawingLayerLimit())throw Error(tooLarge);
  let remaining=svgBytes,pixels=maxPixels();
  return images.map(data=>{
    if(typeof data!=='string'||(remaining-=data.length)<0)throw Error(tooLarge);
    const size=pngSize(data);
    if((pixels-=size.width*size.height)<0)throw Error(tooLarge);
    return size;
  });
}

export function detachBitmaps(root){
  const store=new Map();
  for(const node of root.querySelectorAll('image')){
    const hrefs=[...node.attributes].filter(a=>a.localName==='href');
    if(!hrefs.length||node.children.length||node.closest('clipPath'))throw Error(invalid);
    let png;
    for(const attr of hrefs){
      const link=attr.value.trim();
      if(attr.namespaceURI&&attr.namespaceURI!==xlink||!/^data:image\/png;base64,/i.test(link))throw Error(invalid);
      const data=link.slice(22).replace(/[ \r\t\n]/g,'');
      if(png!==undefined&&data!==png)throw Error(invalid);
      png=data;node.removeAttributeNode(attr);
    }
    if(!store.has(png))store.set(png,store.size);
    node.setAttribute('href','#png-'+store.get(png));
  }
  const images=[...store.keys()];
  return checkSvgPngs(images).map((size,i)=>({...size,data:images[i]}));
}

const source=(node,images)=>images[Number(node.getAttribute('href').slice(5))];
function imageFrame(node,png,w,h){
  if(node.style.width||node.style.height||node.style.x||node.style.y)
    throw Error('请将 SVG 图片的位置和尺寸改为属性');
  const dim=(name,size)=>!node.hasAttribute(name)||node.getAttribute(name)==='auto'?null:coordinate(node,name,size);
  const a=dim('width',w),b=dim('height',h);
  const width=a??(b===null?png.width:b*png.width/png.height),height=b??width*png.height/png.width;
  if(width<0||height<0)throw Error('SVG 图片尺寸无效');
  return {x:coordinate(node,'x',w),y:coordinate(node,'y',h),width,height};
}

export function bitmapBounds(node,images,view){
  return imageFrame(node,source(node,images),view[2],view[3]);
}

// A slice crops to its own viewport. Preserve the crop as a removable group
// mask and leave the original full-resolution PNG independently movable.
export function clipBitmaps(root,images,w,h){
  for(const node of root.querySelectorAll('image')){
    if(node.closest('defs,symbol,clipPath'))continue;
    const frame=imageFrame(node,source(node,images),w,h);
    if(!frame.width||!frame.height){node.remove();continue;}
    if(!/\bslice\s*$/.test(node.getAttribute('preserveAspectRatio'))||
      (node.style.overflow||node.getAttribute('overflow'))==='visible')continue;
    const element=name=>root.ownerDocument.createElementNS(svg,name);
    const clip=element('clipPath'),box=element('rect'),group=element('g');
    clip.id='crop-'+crypto.randomUUID();
    for(const [name,value] of Object.entries(frame))box.setAttribute(name,String(value));
    clip.append(box);root.append(clip);
    group.setAttribute('clip-path','url(#'+clip.id+')');
    if(node.hasAttribute('transform')){
      group.setAttribute('transform',node.getAttribute('transform'));node.removeAttribute('transform');
    }
    node.replaceWith(group);group.append(node);
  }
}

export function svgBitmap(node,matrix,viewport,images,view,used){
  const png=source(node,images),{x,y,width,height}=imageFrame(node,png,view[2],view[3]);
  if(!width||!height)return;
  const size=[width,height];
  const frame=planDrawingVector({action:'viewport',size,view:[0,0,png.width,png.height],
    aspect:node.getAttribute('preserveAspectRatio'),output:size,frame:[x,y,width,height]});
  const p=matrix.transformPoint({x:frame.cx*4096,y:frame.cy*4096});
  const {cx,cy,sx,sy,offset,scale}=viewport;
  const a=matrix.a*sx,b=matrix.b*sy,c=matrix.c*sx,d=matrix.d*sy;
  const u=Math.hypot(a,b),v=Math.hypot(c,d);
  if(Math.abs(a*c+b*d)>1e-7*u*v)throw Error('请先在原编辑器中展开斜切的 SVG 图片');
  const k=frame.scale*4096*scale*Math.max(png.width,png.height);
  const dx=u*frame.sx*k,dy=v*frame.sy*k;
  const base=Math.max(1/4096,Math.min(4,Math.max(dx,dy),Math.min(dx,dy)/.05));
  const stretch=[dx/base,Math.sign(a*d-b*c)*dy/base];
  if(stretch.some(n=>Math.abs(n)<.05||Math.abs(n)>8))throw Error('SVG 图片超出图层变换范围');
  if(!used.has(png.data))used.set(png.data,used.size);
  return {kind:'image',png:used.get(png.data),name:Array.from(node.getAttribute('inkscape:label')||node.id||'内嵌 PNG').slice(0,50).join(''),
    x:cx+(offset[0]+p.x*scale-.5)*sx,y:cy+(offset[1]+p.y*scale-.5)*sy,
    rotation:Math.atan2(b,a)*180/Math.PI,scale:base,stretch};
}
