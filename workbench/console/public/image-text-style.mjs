import {processDrawingStyle,textParagraphOrigin} from './uv-selection-geometry.mjs';

const styleSchema=processDrawingStyle({operation:'schema'});
export const textFonts={
  sourceHan:{label:'思源黑体',family:'"Source Han Sans SC"',paths:['SourceHanSansSC-VF.ttf'],
    weights:styleSchema.weights.sourceHan},
  plexMono:{label:'IBM Plex Mono',family:'"IBM Plex Mono", "Source Han Sans SC"',weights:styleSchema.weights.plexMono,paths:[
    'fonts/ibm-plex-mono/IBMPlexMono-Regular.ttf','fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf']}
};
export const {defaults:textDefaults,effects:textEffects,kinds:imageStyleKinds,outlinePositions}=styleSchema;
export const hasImageStyle=layer=>Object.values(layer.styles??{}).some(style=>style.enabled);
export const checkedText=(style,fonts)=>processDrawingStyle({operation:'text',style,fonts});
export const textLayerName=({content})=>processDrawingStyle({operation:'name',content});

// Offset of the paragraph origin inside the rendered PNG, including effects.
export function paragraphOrigin(style){
  const {outline,shadow}=style.effects??{};
  return textParagraphOrigin(outline?.width??0,shadow?.blur??0,shadow?.x??0,shadow?.y??0);
}

const fontLoads=new Map();
const projectFamily=id=>'ArachneFont-'+id;

export function loadProjectFont(project,id,entry){
  if(Object.hasOwn(textFonts,id))return Promise.resolve();
  if(!entry)return Promise.reject(Error('工程中没有该字体，请重新添加原字体文件'));
  const url='/api/projects/'+encodeURIComponent(project)+'/paint/fonts/'+encodeURIComponent(id);
  if(!fontLoads.has(url)){
    const weights=entry.weights.map(([weight])=>weight);
    const descriptor=weights.length===1?String(weights[0]):Math.min(...weights)+' '+Math.max(...weights);
    const promise=new FontFace(projectFamily(id),`url("${url}")`,{weight:descriptor,style:entry.italic?'italic':'normal'}).load()
      .then(face=>{document.fonts.add(face);})
      .catch(()=>{
        fontLoads.delete(url);
        throw Error('无法加载字体 '+entry.family+' · '+entry.style+'，请重新添加原字体文件');
      });
    fontLoads.set(url,promise);
  }
  return fontLoads.get(url);
}

export function textPreviewStyle(style,scale=1,fonts={}){
  const {outline,shadow,overlay,gradient}=style.effects??{};
  return {fontFamily:textFonts[style.font]?.family??projectFamily(style.font),
    fontStyle:fonts[style.font]?.italic?'italic':'normal',fontOpticalSizing:'none',fontSynthesis:'none',fontSize:style.fontSize*scale+'px',fontWeight:style.weight,
    lineHeight:(style.leading||Math.round(style.fontSize*1.25))*scale+'px',letterSpacing:style.tracking*scale+'px',
    textAlign:style.align,color:overlay?.color??style.color,
    webkitTextStroke:outline?`${outline.width*scale}px ${outline.color}`:'',
    textShadow:shadow?`${shadow.x*scale}px ${shadow.y*scale}px ${shadow.blur*scale}px ${shadow.color}${Math.round(shadow.opacity*2.55).toString(16).padStart(2,'0')}`:'',
    ...(gradient?{backgroundImage:`linear-gradient(${gradient.angle+90}deg,${gradient.start},${gradient.end})`,
      backgroundClip:'text',color:'transparent'}:{backgroundImage:'',backgroundClip:''})};
}
