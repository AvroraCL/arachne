// Clean operation-first visual. Native geometry is supplied separately.
const esc=s=>String(s??'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
const gold='#d7b77c',mint='#9bf1dd',ivory='#fff2d7',muted='#a7b9bd',lilac='#cdbaf6';
const txt=(x,y,s,size=18,color=ivory,bold=false,anchor='start',family='Noto Sans CJK SC, sans-serif')=>'<text x="'+x+'" y="'+y+'" fill="'+color+'" font-size="'+size+'" font-weight="'+(bold?700:400)+'" text-anchor="'+anchor+'" font-family="'+family+'">'+esc(s)+'</text>';
const rect=(x,y,w,h,fill,stroke='none',rx=6)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'" stroke="'+stroke+'"/>';
export function miniOverlay(f,p,r,w,h){
  const a=f.kind==='work'?p.actions[f.action]:null;
  let s=txt(34,35,'MINT-84',22,ivory,true)+txt(139,35,'/ 纯工作台建模跟练',17,gold)+txt(w-30,35,'Arachne  ·  原生工作台',16,gold,false,'end');
  if(!a){
    s+=txt(34,103,f.kind==='hero-intro'?'街机 · 成品预览':'制作完成',33,ivory,true)+txt(35,144,p.actions.length+' 次真实工作台操作',18,mint,true)+txt(35,178,'同一工程 · 可编辑 ARCD',15,muted);
  }else{
    s+=txt(35,81,String(a.index+1).padStart(2,'0')+' / '+p.actions.length,16,gold,true)+txt(35,121,a.title,27,ivory,true);
    const current=f.phase==='pause'?a.activeName:a.sourceName;
    s+=txt(35,156,(f.phase==='pause'?'结果：':'选中：')+current,17,f.phase==='pause'?mint:a.duplicate?lilac:mint,true);
    if(a.selection!==null&&f.phase==='keys'&&f.keyIndex===0)s+=txt(35,182,'先在物体列表单击此对象',14,muted);
    for(let i=0;i<a.keys.length;i++){
      const x=34+(i%2)*145,y=208+Math.floor(i/2)*62,now=f.keyIndex===i,done=f.phase==='pause'||i<f.keyIndex;
      s+=rect(x,y,134,51,now?mint:'#142b35',now?mint:done?'#5b8a82':'#4b656b')+txt(x+67,y+33,a.keys[i],a.keys[i].length>7?17:20,now?'#14372e':done?mint:ivory,true,'middle','DejaVu Sans Mono, monospace');
    }
    s+=txt(35,365,f.phase==='pause'?'暂停核对，继续下一步':f.phase==='recorded-motion'?'原生录制动作回放':'按键输入',19,f.phase==='pause'?mint:gold,true);
    if(a.duplicate){s+=txt(35,405,'● 复制源',15,lilac,true)+txt(135,405,'● 当前副本',15,mint,true)}
    if(f.phase==='pause')s+=txt(35,442,'真实提交后快照 · 非插值',14,muted);
    else if(f.motion)s+=txt(35,442,'仅活动对象应用真实录制样本',14,muted);
    if(r?.anchors?.active){const [x,y]=r.anchors.active;s+='<circle cx="'+x+'" cy="'+y+'" r="8" stroke="'+mint+'" stroke-width="2" fill="none"/>'}
    if(r?.anchors?.source){const [x,y]=r.anchors.source;s+='<circle cx="'+x+'" cy="'+y+'" r="8" stroke="'+lilac+'" stroke-width="2" fill="none"/>'}
  }
  const x0=35,x1=w-122,y=h-25,x=x0+(x1-x0)*f.progress/p.actions.length;
  s+=rect(0,h-51,w,51,'#10222b')+'<path d="M'+x0+' '+y+'H'+x1+'" stroke="#576970" stroke-dasharray="2 5"/><path d="M'+x0+' '+y+'H'+x+'" stroke="'+gold+'" stroke-width="2"/>';
  for(const g of p.groups){const xx=x0+(x1-x0)*g.first/p.actions.length;s+='<circle cx="'+xx+'" cy="'+y+'" r="4" fill="'+(g.first<=f.progress?gold:'#708689')+'"/>'}
  s+='<path d="M'+(x-7)+' '+y+'L'+x+' '+(y-8)+'L'+(x+7)+' '+y+'L'+x+' '+(y+8)+'Z" fill="'+ivory+'"/>'+txt(w-28,y+5,f.progress+'/'+p.actions.length,14,muted,true,'end','DejaVu Sans Mono, monospace');
  return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'">'+s+'</svg>');
}
