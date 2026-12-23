// The 3D image is external native viewport output; this draws only teaching notation.
const esc=s=>String(s??'').replace(/[<>&"']/g,ch=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[ch]));
const gold='#d7b77c',mint='#9bf1dd',ivory='#fff2d7',muted='#a7b9bd',paper='#12262f';
const t=(x,y,s,size=18,color=ivory,weight=400,anchor='start',family='Noto Sans CJK SC, sans-serif')=>'<text x="'+x+'" y="'+y+'" fill="'+color+'" font-size="'+size+'" font-weight="'+weight+'" text-anchor="'+anchor+'" font-family="'+family+'">'+esc(s)+'</text>';
const rect=(x,y,w,h,fill,stroke='none',rx=8)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'" stroke="'+stroke+'"/>';
const svg=(w,h,s)=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+s+'</svg>');
export function practiceBackground(frame,native,w=1280,h=720){
  return svg(w,h,'<defs><radialGradient id="b" cx="64%" cy="40%" r="85%"><stop offset="0" stop-color="#304d52"/><stop offset=".75" stop-color="#1b3039"/><stop offset="1" stop-color="#111b25"/></radialGradient><linearGradient id="grid" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#899fa4" stop-opacity=".02"/><stop offset="1" stop-color="#a0b5be" stop-opacity=".18"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#b)"/><g stroke="url(#grid)" stroke-width=".7">'+(native?.grid??[]).map(a=>'<path d="M'+a[0]+' '+a[1]+'L'+a[2]+' '+a[3]+'"/>').join('')+'</g>');
}
export function practiceOverlay(f,native,p,w=1280,h=720){
  const c=p.chapters.find(c=>c.id===f.chapter),a=c.actions.find(a=>a.id===f.action);
  let s=t(36,38,'MINT-84 / 原生跟练',23,ivory,700)+t(w-32,38,'Arachne · 教学实例',17,gold,500,'end');
  const actionIndex=a?c.actions.indexOf(a)+1:0;
  s+=t(36,91,c.title,32,ivory,700)+t(37,122,c.automation==='native-ui-flow'?'实际录制及重放验证':'真实按键验证 · 仅手动跟练',15,c.automation==='native-ui-flow'?mint:gold,600);
  if(f.phase==='seed'){
    s+=t(36,178,'先打开阶段起始工程',25,ivory,700)+t(36,218,c.seed.archive.split('/').at(-1),24,mint,600)+t(36,251,'工作区：建模　模式：物体',16,muted)+t(36,284,c.seed.partCount+' 个已有零件',15,muted);
  }else if(a){
    s+=t(36,169,'动作 '+actionIndex+' / '+c.actions.length,16,gold,600)+t(36,205,'选中 '+a.objectName,21,ivory,650);
    const keyWidth=[92,62,106,112],rowStart=36,rowTop=238,rowGap=8;
    for(let i=0;i<a.keys.length;i++){
      const x=rowStart+(i%2===0?0:144),y=rowTop+Math.floor(i/2)*57;
      const active=f.keyIndex===i,done=i<f.keyIndex||f.phase==='pause',width=i<2?132:132;
      s+=rect(x,y,width,48,active?mint:paper,active?mint:done?'#50736e':'#4a6268')+t(x+width/2,y+31,a.keys[i],i===0&&a.keys[i].length>5?17:21,active?'#17372f':done?mint:ivory,700,'middle','DejaVu Sans Mono, monospace');
    }
    let caption=f.phase==='ready'?'准备：将焦点放在建模视口':f.phase==='keys'?'按高亮键顺序输入':f.phase==='native-motion'?'实际录制矩阵轨迹回放':f.checkpointAvailable?'停一下，检查实际结果':'停一下，确认已新增一个按键';
    s+=t(36,390,caption,17,gold,600);
    if(f.phase==='pause'){
      s+=rect(35,405,282,54,'#1d3f43','#548278',6)+t(176,438,'暂停并跟练本动作',18,mint,700,'middle');
      if(f.checkpointKind==='not-captured')s+=t(36,482,'未保存该动作的中间快照',14,gold);
    }
    if(c.id==='duplicate')s+=t(36,520,'复制提交真实；UI Flow 未录制',14,muted);
    if(c.id==='body')s+=t(36,520,'键帽为实际输入；轨迹为矩阵录制',14,muted);
  }else{
    s+=t(36,180,'完成 · 真实 GUI 导出',25,mint,650)+t(36,217,'共 '+c.actions.length+' 次实际提交',18,ivory);
    s+=t(36,251,'结果与目标几何一致',18,ivory)+t(36,283,'最大顶点近邻差 '+c.geometryErrorM.toExponential(2)+'m',14,muted);
    if(c.automation==='manual-keys-only')s+=t(36,318,'仍不可用 UI Flow 自动回放',15,gold);
  }
  if(!f.asset){
    s+=rect(403,186,787,320,'#172e36','#44626a',10)+t(796,315,'这一中间状态没有保存',27,ivory,650,'middle')+t(796,356,'请按实际工作台结果确认新增或选中的按键',18,muted,500,'middle')+t(796,391,'不合成未录制几何',16,gold,500,'middle');
  }
  if(native?.anchors?.active&&f.asset){
    const [x,y]=native.anchors.active;
    s+='<circle cx="'+x+'" cy="'+y+'" r="9" stroke="'+mint+'" stroke-width="2" fill="none"/><circle cx="'+x+'" cy="'+y+'" r="3" fill="'+mint+'"/>';
  }
  // Milestone positions correspond to actual variable-duration chapters/actions.
  const lx=36,rx=w-158,yy=h-28,pct=f.index/(p.frames.length-1),x=lx+(rx-lx)*pct;
  s+=rect(0,h-52,w,52,'#12232d')+'<path d="M'+lx+' '+yy+'H'+rx+'" stroke="#586870" stroke-width="1.6" stroke-dasharray="2 5"/><path d="M'+lx+' '+yy+'H'+x+'" stroke="'+gold+'" stroke-width="2"/>';
  for(const b of p.bookmarks){const xx=lx+(rx-lx)*(b.seconds/p.duration);s+='<circle cx="'+xx+'" cy="'+yy+'" r="4" fill="'+(b.seconds<=f.index/p.fps?gold:'#698087')+'"/>'}
  s+='<path d="M'+(x-7)+' '+yy+'L'+x+' '+(yy-9)+'L'+(x+7)+' '+yy+'L'+x+' '+(yy+9)+'Z" fill="'+ivory+'"/>'+t(w-30,yy+5,(f.index/p.fps).toFixed(1)+' / '+p.duration.toFixed(1)+'s',14,muted,500,'end','DejaVu Sans Mono, monospace');
  return svg(w,h,s);
}
