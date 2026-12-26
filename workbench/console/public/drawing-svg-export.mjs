// Keep this serializer DOM-free. The CLI and the workbench use the same
// geometry, colour conversion, draw order and rejection of unsupported effects.
import {svgFamily} from './drawing-svg-text.mjs';
import {documentFrame} from './image-document-size.mjs';
import {mapImageMaskPoints} from './image-warp.mjs';
import {layerChildren} from './paint-layer-tree.mjs';
import {imageCompositionSpace} from './image-color-spaces.mjs';
import {workingHexToLab,labToWorkingHex} from './image-display-rgb.mjs';
import {hasImageStyle} from './image-text-style.mjs';
import {planDrawingVector} from './uv-selection-geometry.mjs';

const escape=value=>String(value??'').toWellFormed().replace(/[\x00-\x1f\ufffe\uffff]/g,' ')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function num(value){
  if(!Number.isFinite(value))throw Error('SVG 坐标无效');
  return String(Number(value.toFixed(10)));
}
const pair=values=>values.map(num).join(' ');
const tag=(item,attr)=>' inkscape:label="'+escape(item.name)+'" opacity="'+num(item.opacity??1)+
  '" color-interpolation="'+(item.blendSpace==='srgb'?'sRGB':'linearRGB')+'" '+attr;
function pathData({closed,anchors},size){
  const at=(node,handle)=>pair(node.point.map((v,i)=>(v+(node[handle]?.[i]??0))*size[i]));
  let result='M'+at(anchors[0]);
  for(let i=1;i<anchors.length+Number(closed);i++){
    const a=anchors[i-1],b=anchors[i%anchors.length];
    if(a.outgoing||b.incoming)result+='C'+at(a,'outgoing')+' '+at(b,'incoming')+' '+at(b);
    else if(i<anchors.length)result+='L'+at(b);
  }
  return result+(closed?'Z':'');
}

// A single hard reveal over a hidden group is an SVG clipping region.
// Painted masks, density, feather, raster or warp must never be discarded.
function clipMask(layer,defs){
  if(!layer.maskEnabled)return '';
  const stroke=layer.maskStrokes?.[0];
  if(layer.kind!=='group'||layer.maskBase!==0||layer.maskGradient||layer.maskRaster||layer.maskWarpSteps?.length||
     layer.maskFeather||(layer.maskDensity??1)!==1||layer.maskStrokes?.length>1||
     (stroke&&(stroke.uv!==true||stroke.opacity!==1||stroke.value!==1||stroke.rect?.join(',')!=='0,0,1,1'||
       !stroke.regions?.length||Object.keys(stroke).some(k=>!['rect','regions','uv','opacity','value','maskSpace'].includes(k)))))
    throw Error('“'+layer.name+'” 含 SVG 无法保真的蒙版，请改用 PNG');
  const id='clip'+defs.length;
  const clips=(stroke?.regions??[]).map(region=>{
    const d=region.map(ring=>{
      const coordinates=mapImageMaskPoints(layer,stroke,ring).map(p=>pair(p.map(v=>v*4096)));
      return 'M'+coordinates.join(' L')+' Z';
    }).join(' ');
    return '<path clip-rule="evenodd" d="'+d+'"/>';
  }).join('');
  defs.push('<clipPath id="'+id+'" clipPathUnits="userSpaceOnUse">'+clips+'</clipPath>');
  return ' clip-path="url(#'+id+')"';
}

function checkAppearance(layer){
  const {shape:s}=layer;
  if(layer.maskEnabled&&layer.kind!=='group'||layer.clipped||layer.warp||layer.blendIf||layer.writeChannel||
     layer.edgeDecontaminate?.amount||hasImageStyle(layer)||!['normal','passThrough',undefined].includes(layer.blend)||
     s?.mirror||s?.strokeEnd||s?.endWidth!=null)
    throw Error('“'+layer.name+'” 含 SVG 无法保真的蒙版、变形、笔锋或图层效果，请改用 PNG');
}

export function exportDrawingSVG(image,ids,{assets={},textFonts={}}={}){
  const {width,height,layers}=image;
  const [x,y,w,h]=documentFrame(image),space=imageCompositionSpace(image)??'srgb';
  if(ids&&(!ids.length||ids.some(id=>!layers.some(l=>l.id===id))))throw Error('请选择有效的矢量图层');
  const defs=[],selected=ids&&new Set(ids);
  function paint(color){
    if(color==null)return 'none';
    if(!/^#[a-f0-9]{6}$/i.test(color))throw Error('SVG 颜色无效');
    return ['srgb','linear'].includes(space)?color:labToWorkingHex(workingHexToLab(color,space),'srgb').hex;
  }
  function placement(layer,{width,height}){
    const scale=layer.scale*4096/Math.max(width,height),[sx,sy]=layer.stretch??[1,1];
    return 'translate('+pair([layer.x*4096,layer.y*4096])+') rotate('+num(layer.rotation??0)+
      ') scale('+pair([sx*scale,sy*scale])+') translate('+pair([-width/2,-height/2])+')';
  }
  function label(layer){
    const {text,textBaseline:[x,y]}=layer,entry=assets[layer.asset],family=svgFamily(text.font,textFonts);
    if(!entry||!family||text.box||text.tracking||Object.keys(text.effects??{}).length||
      /[\r\n\t]| {2}|^ | $/.test(text.content)||/[,\x00-\x1f]/.test(family))
      throw Error('“'+layer.name+'” 需要单行文字和可用的原字体，请简化文字效果或使用 PNG');
    const anchor={left:'start',center:'middle',right:'end'}[text.align];
    const italic=textFonts[text.font]?.italic?' font-style="italic"':'';
    const attrs=tag(layer,'transform="'+placement(layer,entry)+'" x="'+num(x)+'" y="'+num(y)+'" text-anchor="'+anchor+
      '" fill="'+paint(text.color)+'" font-family="'+escape(family)+'" font-size="'+num(text.fontSize)+
      '" font-weight="'+num(text.weight)+'"'+italic);
    return '<text'+attrs+'>'+escape(text.content)+'</text>';
  }
  function shape(layer){
    const s=layer.shape,{width:sw,height:sh}=s;
    const transform=placement(layer,s);
    let fill=paint(s.fill);
    const stroke=s.stroke?s.strokeWidth:0;
    const contours=[s.geometry,...s.contours??[]];
    if(s.fill&&s.fillEnd){
      const id='ramp'+defs.length;
      const [a,b]=planDrawingVector({action:'project',paths:contours,size:[sw,sh],angle:s.fillAngle??0});
      const gradient='gradientUnits="userSpaceOnUse" x1="'+num(a[0])+'" y1="'+num(a[1])+'" x2="'+num(b[0])+'" y2="'+num(b[1])+'"';
      const interpolation=s.fillInterpolation==='sRGB'||space==='linear'?'sRGB':'linearRGB';
      defs.push('<linearGradient id="'+id+'" '+gradient+' color-interpolation="'+interpolation+'">'+
        '<stop offset="0" stop-color="'+fill+'"/><stop offset="1" stop-color="'+paint(s.fillEnd)+'"/></linearGradient>');
      fill='url(#'+id+')';
    }
    const attrs=tag(layer,'transform="'+transform+'" fill="'+fill+'" stroke="'+paint(s.stroke)+'" stroke-width="'+num(stroke)+'"');
    if(s.kind==='path'){
      const d=contours.map(path=>pathData(path,[sw,sh])).join(' ');
      return '<path'+attrs+' stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd" d="'+d+'"/>';
    }
    // Shape primitives use an inside stroke. SVG places it on the centerline.
    if(stroke>=Math.min(sw,sh))throw Error('“'+layer.name+'” 的描边过宽，请减小描边或使用 PNG');
    if(s.kind==='ellipse')return '<ellipse'+attrs+' cx="'+num(sw/2)+'" cy="'+num(sh/2)+
      '" rx="'+num((sw-stroke)/2)+'" ry="'+num((sh-stroke)/2)+'"/>';
    return '<rect'+attrs+' x="'+num(stroke/2)+'" y="'+num(stroke/2)+'" width="'+num(sw-stroke)+
      '" height="'+num(sh-stroke)+'" rx="'+num(Math.max(0,(s.cornerRadius??0)-stroke/2))+'"/>';
  }
  function emit(parent,include){
    const parts=[];
    for(const layer of layerChildren(layers,parent)){
      if(!layer.visible||layer.opacity===0)continue;
      const take=include||selected?.has(layer.id);
      if(layer.kind==='group'){
        const inner=emit(layer.id,take);
        if(!inner)continue;
        checkAppearance(layer);
        parts.push('<g'+tag(layer,'inkscape:groupmode="layer"')+clipMask(layer,defs)+'>'+inner+'</g>');
      }else if(take){
        // The default drawing template includes an empty paint layer.
        if(layer.kind==='pixel'&&!layer.strokes?.length&&!layer.raster&&!hasImageStyle(layer))continue;
        if(layer.kind==='image'&&layer.text&&layer.textBaseline){
          checkAppearance(layer);
          parts.push(label(layer));
          continue;
        }
        if(layer.kind!=='shape')throw Error('“'+layer.name+'” 不是矢量形状，请单独选择路径或导出 PNG');
        checkAppearance(layer);
        parts.push(shape(layer));
      }
    }
    return parts.join('\n');
  }
  const body=emit(null,!selected);
  if(!body)throw Error('没有可见的矢量形状');
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="'+
    num(width)+'" height="'+num(height)+'" viewBox="0 0 '+pair([width,height])+'">\n<title>'+escape(image.name)+'</title>\n'+
    (defs.length?'<defs>'+defs.join('')+'</defs>\n':'')+'<g transform="scale('+pair([width/w,height/h])+') translate('+
    pair([-x,-y])+')">'+body+'</g>\n</svg>\n';
}

export function downloadDrawingSVG(image,ids,paint){
  const source=exportDrawingSVG(image,ids,paint);
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([source],{type:'image/svg+xml;charset=utf-8'}));
  const name=image.name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'_').replace(/\.svg$/i,'').replace(/[ .]+$/,'')||'画板';
  link.download=name+(ids?'-选中路径':'')+'.svg';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}
