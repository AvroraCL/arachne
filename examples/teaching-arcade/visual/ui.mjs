// Only a data adapter. All semantics derive from actual receipts; the same
// V8 renderer consumes shelf, arcade, desk and recorded UI Flow information.
import {background,overlay as sharedOverlay} from '../../../workbench/console/scripts/lesson/lesson-visuals.mjs';
import {deriveTeaching} from '../../../workbench/console/scripts/lesson/derive-teaching.mjs';
export {background};
export function overlay(f,r,p){
 const s=p.stages[f.stage],hero=f.kind!=='work';
 const visual={title:p.title,credit:'',theme:'Arachne · 原生创作与操作回放',intro:s.partCount+' 个原生部件',outro:'原生终态 · 可编辑 ARCD'};
 const chapters=p.stages.map((v,i)=>({phase:i,start:p.intro+i*(p.pre+p.hold)+p.pre,label:''}));
 if(hero)return sharedOverlay(f,r,{...p,visual,chapters});
 const follow=s.follow,verified=follow?.status==='verified-geometry'&&follow.verified;
 const step=verified?.steps?.[Math.min(verified.steps.length-1,f.guiSegment??0)];
 const keys=step?.keys?step.keys.split(/\s+/).filter(Boolean):[],parts=s.cue.parts??[];
 const label=s.active?.[0],source=s.source?.[0],part=parts.find(q=>q.name===label);
 const committed=f.phase==='committed',shown=p.stages[f.shot??f.stage];
 const active=r?.anchors?.active&&label&&(shown.names?.includes(label)??true)?label:null;
 const src=r?.anchors?.source&&source&&(shown.names?.includes(source)??true)?source:null;
 const record=follow?.records?.find(r=>r.object===label||r.name===label);
 const truthStatus=verified?'verified':(record?.status==='unsupported'||follow?.status==='unsupported')?'unsupported':follow?.status==='candidate'?'candidate':'unknown';
 const menuCandidate=record?.steps?.[0]?.menu;
 const teaching=deriveTeaching({operation:s.cue.operations,parts,selection:{active:label,source},proof:verified||null,keys,truthStatus,menuCandidate});
 const status=teaching.truthLabel+(follow?.counts?.unsupported&&record?.status!=='unsupported'?' · '+follow.counts.unsupported+' 个直达缺口':'');
 const param=teaching.parameterLines?.[0]??teaching.cue??'';
 const menu=(teaching.menuCandidate??menuCandidate)&&!keys.length?(teaching.menuCandidate??menuCandidate).join(' › '):null;
 const age=f.local-p.pre,fade=Math.max(0,Math.min(1,age/5,(p.hold-1-age)/5));
 return sharedOverlay({...f,phase:f.stage,active,source:src,popover:committed?r.popover:null,popupOpacity:fade*fade*(3-2*fade),
  activeLabel:r.popover&&committed&&fade>0?"":active?'当前选中 · '+(teaching.activeLabel??active):null,sourceLabel:src?(s.kind==='duplicate'?'源件 · ':'参考部件 · ')+(teaching.sourceLabel??src):null,
  confirmed:committed,cueIndex:teaching.keys.length?Math.min(teaching.keys.length-1,Math.max(0,Math.floor(f.local/(p.pre+p.hold)*teaching.keys.length))):0,
  op:{title:teaching.title??'原生操作',status,keys:teaching.keys,recorded:teaching.truthStatus==='verified',
    cue:teaching.keys.length?'':menu??param,detail:menu?param:'',annotation:teaching.parameterLines?.[0]??null,value:committed&&part?.material?'材质 '+part.material.name+' '+part.material.color:''}},r,{...p,visual,chapters});
}
