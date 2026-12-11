export function cameraFrameSize(viewWidth,viewHeight,width,height){
  if(![viewWidth,viewHeight,width,height].every(value=>Number.isFinite(value)&&value>0))return null;
  const inset=Math.min(25,viewWidth*.06,viewHeight*.07);
  const scale=Math.min((viewWidth-2*inset)/width,(viewHeight-2*inset)/height);
  return [width*scale,height*scale];
}

// Both the picker glyphs and the viewport use the same 100 × 100 frame.
const grid=offset=>[offset,100-offset].map(n=>'M'+n+' 0V100M0 '+n+'H100').join('');
export const cameraGuideModes=[
  {id:'none',label:'关闭',path:''},
  {id:'thirds',label:'三分构图线',path:grid(100/3)},
  {id:'center',label:'中心十字线',path:'M50 0V100M0 50H100'},
  {id:'golden',label:'黄金分割线',path:grid(100*(3-Math.sqrt(5))/2)},
  {id:'diagonals',label:'对角线',path:'M0 0L100 100M0 100L100 0'}
];

export function cameraGuideMode(value){
  // Older installations stored the checkbox as 0/1.
  if(value==='0'||value===false)return cameraGuideModes[0];
  return cameraGuideModes.find(mode=>mode.id===value)??cameraGuideModes[1];
}

export function cameraGuideSelect(project,label,compact=false){
  const select=document.createElement('select');
  select.setAttribute('aria-label',label);
  select.dataset.searchable='false';
  for(const mode of cameraGuideModes){
    const option=new Option(mode.label,mode.id);
    if(compact)option.dataset.triggerLabel='参考线';
    select.add(option);
  }
  select.value=project.cameraGuideMode;
  select.onchange=()=>project.setCameraGuides(select.value);
  return select;
}

export function cameraGuideIcon(option){
  const {path}=cameraGuideMode(option.value);
  return '<svg aria-hidden="true" viewBox="-5 -5 110 110" fill="none" stroke="currentColor" stroke-width="6"><rect width="100" height="100" rx="7"/><path d="'+path+'"/></svg>';
}
