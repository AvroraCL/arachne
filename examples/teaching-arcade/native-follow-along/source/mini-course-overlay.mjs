// Real UI Flow practice uses the same V8 visual function as shelf and CLI courses.
import {overlay} from '../../../../workbench/console/scripts/lesson/lesson-visuals.mjs';
export function miniOverlay(f,p,r,w,h){
 const a=f.kind==='work'?p.actions[f.action]:null;
 const visual={title:'MINT-84',credit:'原生工作台跟练',creditX:166,theme:'Arachne · 原生工作台',intro:p.actions.length+' 次真实操作',outro:'同一工程 · 可编辑 ARCD'};
 const chapters=p.groups.map(g=>({phase:g.id,start:p.frames.findIndex(x=>x.group===g.id),label:g.title??g.id})).filter(c=>c.start>=0);
 const plan={W:w,H:h,fps:p.fps,frames:p.frames,visual,chapters};
 if(!a)return overlay({...f,kind:f.kind==='hero-intro'?'intro':'hero'},r,plan);
 const active=r?.anchors?.active?(f.phase==='pause'?a.activeName:a.sourceName):null;
 const source=r?.anchors?.source?a.sourceName:null;
 const status=f.phase==='pause'?'暂停核对 · 真实提交快照':f.phase==='recorded-motion'?'真实录制动作轨迹':'真实工作台按键';
 return overlay({...f,phase:f.group,active,source,activeLabel:active?'当前选中 · '+active:null,sourceLabel:source?'源件 · '+source:null,confirmed:f.phase==='pause',cueIndex:f.keyIndex??0,op:{title:a.title,status,keys:a.keys,recorded:true,copy:a.duplicate}},r,plan);
}
