// Reuse the V8 visual language, with native command chips instead of fake keys.
const gold='#D7B77C',ivory='#F1E7D3',mint='#9BF1DD',lilac='#D2C2FC',mute='#93A8AB';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const font='Noto Sans CJK SC, sans-serif',serif='Noto Serif CJK SC, serif',mono='DejaVu Sans Mono, monospace';
const text=(x,y,s,{size=16,color=ivory,weight=400,anchor='start',family=font}={})=>`<text x="${x}" y="${y}" fill="${color}" font-family="${family}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${esc(s)}</text>`;
const svg=(w,h,b)=>Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${b}</svg>`);
const star=(x,y,r=5,color=gold)=>`<path d="M${x-r} ${y}Q${x} ${y-1} ${x} ${y-r}Q${x+1} ${y} ${x+r} ${y}Q${x} ${y+1} ${x} ${y+r}Q${x-1} ${y} ${x-r} ${y}Z" fill="${color}"/>`;
const trimmed=(s,n)=>Array.from(String(s)).length>n?Array.from(String(s)).slice(0,n-1).join('')+'…':String(s);
const clamp=(v,a,b)=>Math.min(Math.max(v,a),b);
export function background(f,r,w,h){let body=`<defs><radialGradient id="v" cx="61%" cy="44%" r="76%"><stop offset="0" stop-color="#2A4549"/><stop offset=".62" stop-color="#192D34"/><stop offset="1" stop-color="#101B24"/></radialGradient><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6C939A" stop-opacity=".03"/><stop offset="1" stop-color="#617C84" stop-opacity=".19"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#v)"/>`;
  if(f.kind==='work')body+=`<g stroke="url(#g)" stroke-width=".7">${(r?.grid??[]).map(a=>`<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${a[2].toFixed(1)} ${a[3].toFixed(1)}"/>`).join('')}</g>`;
  return svg(w,h,body);
}
function label(point,name,color,w,h,lower=false){
  if(!point||!name)return '';const [ax,ay]=point,s=trimmed(name,22),bw=clamp(s.length*10+32,110,274),bh=30;
  const x=ax+24+bw<w-20?Math.max(330,ax+24):clamp(ax-bw-26,320,w-bw-24),y=clamp(ay+(lower?26:-45),76,h-83),bx=x>ax?x:x+bw;
  return `<path d="M${ax} ${ay}L${bx} ${y+15}" stroke="${color}" stroke-width="1" fill="none"/><circle cx="${ax}" cy="${ay}" r="3" fill="${color}"/><rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="4" stroke="${color}" stroke-opacity=".75" fill="#0E242E"/><path d="M${x+4} ${y+3}V${y+27}" stroke="${color}" stroke-width="2"/>${text(x+12,y+21,s,{color,size:14,weight:600})}`;
}
export function overlay(f,r,p){
  const {W:w,H:h,stages,frames,fps}=p,stage=stages[f.stage],hero=f.kind!=='work';
  let b=star(24,24,6)+text(38,34,p.title,{size:25,weight:700,family:serif})+text(w-26,34,'Arachne · 原生创作与操作回放',{size:16,color:gold,anchor:'end',family:serif});
  if(hero){
    b+=text(38,88,f.kind==='intro'?'成品预览':'建模完成',{size:34,weight:700,family:serif});
    b+=text(40,122,`${stage.partCount} 个真实部件 · 原生工程`,{size:17,color:mute});
    if(f.kind==='hero')b+=text(40,149,'可编辑 ARCD · 已核对阶段快照',{size:14,color:gold});
  }else{
    const committed=f.phase==='committed',phase=f.phase==='recorded-gui'?'真实 GUI 录制回放':committed?'✓ 原生事务已提交':'准备执行原生命令';
    b+=text(32,67,`${String(f.stage+1).padStart(2,'0')} / ${String(stages.length).padStart(2,'0')}`,{size:15,color:gold,family:mono})+text(32,98,trimmed(stage.title,18),{size:25,weight:700})+text(32,123,phase,{size:15,color:committed?mint:mute,weight:600});
    if(stage.follow){
      const follow=stage.follow,verified=follow.status==='verified-geometry';
      b+=text(32,158,verified?'已实跑 · 工作台按键':follow.status==='candidate'?'工作台操作候选 · 待验证':'打开空白工程',{size:15,color:verified?mint:gold,weight:700});
      if(!verified&&follow.records.length)b+=text(32,183,follow.records[0].object+' · '+follow.records.length+' 件/操作',{size:14,color:mute});
      if(verified){
        for(const [i,line] of follow.lines.entries()){
          const y=180+i*43,sel=f.guiSegment===i||(f.guiSegment===undefined&&Math.floor(f.local/(35/follow.lines.length))===i);
          b+=`<rect x="31" y="${y}" width="274" height="36" rx="5" fill="${sel?'#8EDFCC':'#142832'}" stroke="${sel?mint:'#49616A'}"/>`;
          b+=text(43,y+23,line,{size:15,color:sel?'#153F34':ivory,weight:650,family:mono});
        }
        b+=text(32,322,follow.verified.recorded?'原生录制回放一致':'复制端点已验 · 历史漏录',{size:13,color:mute});
      }else if(follow.records.length){
        const rows=follow.records[0].steps.slice(0,4);
        for(const [i,row] of rows.entries()){
          const y=195+i*49;
          b+=`<rect x="31" y="${y}" width="274" height="43" rx="5" fill="#142832" stroke="#49616A"/>`;
          b+=text(43,y+16,row.menu.join(' › '),{size:12,color:gold,weight:600});
          if(row.value)b+=text(43,y+33,row.value.map(n=>Number(n.toFixed(5))).join(' / ')+' '+row.unit,{size:14,color:ivory,weight:600,family:mono});
          else if(row.text)b+=text(43,y+33,row.text,{size:14,color:ivory,weight:600});
        }
        b+=text(32,405,'首件操作候选 · 完整参数见步骤表',{size:13,color:mute});
      }
    }else{
    // Actual CLI schema names are visually distinct from physical keyboard keys.
    b+=`<rect x="31" y="140" width="274" height="36" rx="6" fill="#112831" stroke="${committed?mint:'#527078'}"/>`;
    b+=text(45,163,'CLI · '+trimmed(stage.cue.name,26),{size:16,color:committed?mint:ivory,weight:700,family:mono});
    const chips=stage.cue.chips;
    for(const [i,c] of chips.entries()){
      const y=185+i*39,sel=!committed&&i===f.chipIndex;
      b+=`<rect x="31" y="${y}" width="274" height="33" rx="5" fill="${sel?'#8EDFCC':'#142832'}" stroke="${sel?mint:'#49616A'}"/>`;
      b+=text(43,y+22,c.key,{size:12,color:sel?'#153F34':gold,family:mono,weight:700});
      b+=text(123,y+22,trimmed(c.value,22),{size:15,color:sel?'#153F34':ivory,weight:600});
    }
    if(stage.cue.guiKeys){
      const y=185+chips.length*39+18;
      b+=text(32,y,'独立 GUI 跟练已验证',{size:14,color:mint,weight:600});
      for(const [i,k] of stage.cue.guiKeys.entries())b+=text(36,y+(i+1)*24,k,{size:16,color:f.guiSegment===i?mint:ivory,weight:700,family:mono});
    }
    }
    for(const [i,d] of (stage.follow?[]:stage.cue.details).entries())b+=text(w-30,h-77-(stage.cue.details.length-1-i)*19,trimmed(d,43),{size:13,color:mute,anchor:'end'});
    if(committed)b+=text(w-30,h-55,`${stage.partCount} 个部件 · 原生快照`,{size:12,color:mute,anchor:'end'});
    b+=label(r?.anchors?.active,committed?stage.active[0]:'',mint,w,h,false);
    b+=label(r?.anchors?.source,stage.source[0],lilac,w,h,true);
  }
  const y=h-27,left=30,right=w-119,position=left+(right-left)*f.index/(frames.length-1);
  b+=`<rect width="${w}" height="43" x="0" y="${h-43}" fill="#101B22" fill-opacity=".71"/><path d="M${left} ${y}H${right}" stroke="#8A9DA3" stroke-opacity=".38" stroke-dasharray="2 4"/><path d="M${left} ${y}H${position}" stroke="${gold}" stroke-width="1.4"/>`;
  for(let i=0;i<stages.length;i++){
    const x=left+(right-left)*(p.intro+i*(p.pre+p.hold)+p.pre)/(frames.length-1);b+=star(x,y,3,f.stage>=i&&f.kind==='work'?gold:'#657C80');
  }
  b+=star(position,y,7,ivory)+text(w-24,y+5,`${(f.index/fps).toFixed(1)}s / ${(frames.length/fps).toFixed(1)}s`,{color:mute,size:13,anchor:'end',family:mono});
  return svg(w,h,b);
}
