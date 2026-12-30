// The first fill remains live. Additional hand-painted mask strokes stay in
// place. Only a single, solid UV selection can be explicitly converted.
export function markingLayer(layer,paint,slot){
  if(layer?.kind!=='fill')return null;
  const strokes=layer.maskStrokes,first=strokes?.[0];
  if(!first?.uv||!first.rect||first.value!==1||first.opacity!==1)return null;
  const request=first.marking;
  if(!request&&(strokes.length!==1||first.feather||layer.mask||layer.maskBase!==0
      ||layer.maskEnabled===false||layer.maskEffects?.length))return null;
  const transferred=paint.uvTransfers?.some(row=>row.material===slot&&
    row.layers.some(entry=>entry.id===layer.id&&entry.strokes>0));
  return {request,region:request?.region??first.rect,convert:!request,
    blocked:transferred?'已随 UV 重新布局，请在当前 UV 上新建参数化图形':''};
}

export const markKinds={
  plate:'色块',frame:'边框',bands:'斜纹',chevron:'折带',ellipse:'椭圆',ring:'圆环',arrow:'箭头',ticks:'刻度'
};
export const markAnchors=['top-left','top','top-right','left','center','right','bottom-left','bottom','bottom-right'];
export const markLimit=16;
// A mask addresses texture pixels. Identical bounds from stacked islands
// are a single target, even when the islands belong to different objects.
// Keep near matches separate so a slightly offset marking is never lost.
export function markingTargets(regions){
  const targets=new Map();
  for(const region of regions){
    const key=JSON.stringify(region),target=targets.get(key);
    if(target)target.shared++;
    else targets.set(key,{region,shared:1});
  }
  return [...targets.values()];
}

export const sameRegion=(a,b)=>!!a&&!!b&&a.every((v,i)=>Math.abs(v-b[i])<1e-7);
export const formatMeasure=(n,places=2)=>String(Number(n.toFixed(places)));
export const pixelSize=([l,t,r,b])=>[4096*(r-l),4096*(b-t)];
export const axisSpan=(unit,info)=>unit==='mm'?info.mm:unit==='px'?pixelSize(info.region):[100,100];

export function markRequest(info,mark){
  const {region,mm,surface}=info;
  return {region,mark,...(mm&&mark.unit!=='px'?{mm,...(surface?{surface}:{})}:{})};
}

// Canvas and model use the very same fill and mask as the final command.
export function markEdits({targets,title,color,parentId,layer,convert}){
  return targets.map(({plan},i)=>{
    const stroke=plan.stroke,name=targets.length===1?title:
      title.slice(0,95).replace(/[\ud800-\udbff]$/,'')+' · '+String(i+1).padStart(2,'0');
    if(layer){
      const patch={};
      if(name!==layer.name)patch.name=name;
      if(color&&layer.channels?.color&&layer.values?.color?.toLowerCase()!==color.toLowerCase())patch.values={color};
      return {op:'updateMark',stroke,id:layer.id,convert,...(Object.keys(patch).length?{patch}:{})};
    }
    return {op:'addMasked',kind:'fill',parentId,stroke,patch:{name,maskBase:0,maskEnabled:true,
      channels:{color:true,metallic:false,roughness:false},values:{color,metallic:0,roughness:.5}}};
  });
}

export function defaultMark(kind,info){
  const [w,h]=info?.mm??(info?.region?pixelSize(info.region):[1.8,1]),short=Math.min(w,h);
  const pair=(a,b)=>[a*short/w,b*short/h].map(n=>Number(formatMeasure(n,3)));
  const mark={kind,unit:'%',size:[74,58]};
  switch(kind){
    case 'plate':return {...mark,cut:8,corners:[true,false,true,false]};
    case 'frame':return {...mark,size:[86,78],cut:8,line:3};
    case 'ellipse':return {...mark,size:pair(68,68)};
    case 'ring':return {...mark,size:pair(70,70),line:6};
    case 'bands':return {...mark,size:[72,44],count:3,ratio:1,gap:5,
      slant:Math.min(22,Math.round(Math.atan(.48*w/h)*180/Math.PI))};
    case 'chevron':return {...mark,size:[70,52],count:3,gap:5};
    case 'arrow':return {...mark,size:[76,40]};
    case 'ticks':return {...mark,size:[80,26],count:11,majorEvery:5,gap:Math.floor(4.8*w/short*100)/100};
    default:throw Error('未知图形类型');
  }
}

// Expose the automatic values from a CLI recipe without writing those
// defaults back until the corresponding field is actually changed.
export function markControls(mark,info){
  const {kind,unit='%',size:[w,h]}=mark;
  const [pw,ph]=unit==='%'?(info?.mm??(info?pixelSize(info.region):[1,1])):[1,1],base=Math.min(pw,ph);
  const count=mark.count??(kind==='ticks'?11:2),width=w*pw/base;
  return {align:'center',offset:[0,0],rotate:0,margin:0,cut:0,corners:[true,true,true,true],
    round:false,slant:0,count,ratio:1,majorEvery:5,gap:width/count*(kind==='ticks'?.72:.24),
    line:Math.min(width,h*ph/base)*.06,...mark,unit};
}
