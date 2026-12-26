// Convert native CLI intent into workbench actions, not invented keyboard events.
// An actual endpoint comparison is required before a key sequence is marked verified.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {readNativeOperations,partDetails} from './semantic-command.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const num=n=>Number(Number(n).toPrecision(12));
const vec=(a,kind)=>{assert(Array.isArray(a)&&a.length===3&&a.every(Number.isFinite));return (kind==='size'?[a[0],a[2],a[1]]:[a[0],-a[2],a[1]]).map(num);};
const keys=receipt=>receipt.keys.slice(0,2).map(k=>k==='Shift+d'?'Shift+D':k.toUpperCase()).join(' ')+' '+receipt.keys.slice(2,-1).join('')+' Enter';
const fmt=v=>v.map(num).join(' / ');
export function candidatePart(part,templates){
  // Always keep the source part, even when no equivalent primitive menu exists.
  // A missing menu and an unverified field path are different states.
  const original=part,details=partDetails(part),gaps=['primitive topology, UV and default origin not replay-checked'];
  const rotation=part.rotation;
  const single=rotation==null||rotation.filter(x=>x!==0).length<=1;
  if(!single)gaps.push('multi-axis Euler conversion not verified');
  if(part.bevel!=null)gaps.push('CLI bevel not equivalent to a proven GUI modifier');
  if(part.radius!=null)gaps.push('CLI radius has no verified GUI field equivalent');
  if(part.material!=null)gaps.push('material assignment not replay-checked');
  const base={object:part.name,shape:part.shape,gaps,original,details};
  if(!templates[part.shape])return {...base,status:'unsupported',steps:[],reason:'No native primitive menu for this shape',gaps:['no direct primitive menu',...gaps]};
  const steps=[{menu:['物体模式','Shift+A','网格',templates[part.shape]]}];
  if(part.size!=null)steps.push({menu:['N 侧栏（若关闭）','项目','尺寸'],value:vec(part.size,'size'),unit:'m'});
  if(rotation&&single&&rotation.some(x=>x!==0))steps.push({menu:['项目','旋转'],value:vec(rotation,'rotation'),unit:'°'});
  if(part.position!=null)steps.push({menu:['项目','位置'],value:vec(part.position,'position'),unit:'m'});
  steps.push({menu:['场景树','所选新物体','F2'],text:part.name});
  return {...base,status:'candidate',steps};
}
function candidateCommand(op){
  const {kind,parameters:params}=op,targets=op.targets.length?op.targets:[null];
  return targets.map(object=>{
    const original={kind,argv:op.argv,parameters:params,request:op.request??null,object,targets:op.targets};
    const steps=[],gaps=[];
    if(kind==='part transform'){
      for(const [field,label,type,unit] of [['size','尺寸','size','m'],['rotation','旋转','rotation','°'],['position','位置','position','m']]){
        const v=params[field];if(v==null)continue;
        if(type==='rotation'&&v.filter(x=>x!==0).length>1){gaps.push('multi-axis Euler conversion not verified');continue;}
        steps.push({menu:['N','项目',label],value:vec(v,type),unit});
      }
      if(params.translate!=null||params.degrees!=null)gaps.push('relative/pivot transform requires native context and endpoint verification');
    }else if(kind==='part material')gaps.push('material assignment not replay-checked');
    else if(kind==='part resize')gaps.push('parametric resize, bevel or radius has no verified GUI equivalent');
    else if(kind==='mesh')gaps.push('mesh operation requires native selection and endpoint verification');
    if(steps.length)gaps.unshift('GUI field path confirmed in source; geometry not replay-checked');
    else if(!gaps.length)gaps.push('no verified GUI field path');
    return {status:steps.length?'candidate':'unsupported',object,steps,gaps,original,
      ...(steps.length?{}:{reason:'No verified direct GUI mapping for this command'})};
  });
}
async function checkedProof(dir,stage,kind,previous){
  if(!dir)return null;
  const duplicate=kind==='duplicate',sub=duplicate?'gui-duplicate2':'gui-record',
    cmp=await read(path.join(dir,duplicate?'gui-dup-compare.json':'gui-compare.json')),
    proof=await read(path.join(dir,sub,'native-proof.json')),
    target=await fs.readFile(path.join(dir,sub,'final.glb'));
  if(cmp.shaA!==stage.sha||cmp.shaB!==sha(target)||!cmp.pass||!Number.isFinite(cmp.maxBidirectionalVertexDistanceM)||cmp.maxBidirectionalVertexDistanceM<0||cmp.maxBidirectionalVertexDistanceM>1e-8
    ||!proof.stopped?.passed||proof.stopped.warnings?.length!==0||!Array.isArray(proof.receipts)||!proof.receipts.length||!proof.receipts.every((r,i)=>r.before===i&&r.after===i+1&&Array.isArray(r.keys)&&r.keys.length>=3&&r.keys.every(k=>typeof k==='string')&&r.keys.at(-1)==='Enter'))return null;
  if(duplicate){
    const recorded=await read(path.join(dir,sub,'recorded.json'));
    if(!previous||proof.receipts.some(r=>!Number.isInteger(r.object)||!recorded.steps.some(s=>s.op==='click'&&s.target==='scene.object.'+r.object)))return null;
    const b=await fs.readFile(previous.file),glb=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString('utf8'));
    if(!glb.nodes[proof.receipts[0].object]?.mesh&&glb.nodes[proof.receipts[0].object]?.mesh!==0)return null;
  }
  return {status:'verified-geometry',steps:proof.receipts.map(r=>({keys:keys(r),objectId:r.object??null})),
    geometryErrorM:cmp.maxBidirectionalVertexDistanceM,recorded:!duplicate,
    caveat:duplicate?'实际复制端点已核验，UI Flow 未录制复制动作。':'实际键序、原生事务与回放已核验。'};
}
export async function mapFollowAlong(p,manifest,consoleDir,proofDir){
  const dir=path.dirname(path.resolve(manifest));
  const {modelTemplates}=await import(pathToFileURL(path.join(consoleDir,'public/model-templates.mjs')));
  const ui=await fs.readFile(path.join(consoleDir,'public/area-editors.mjs'),'utf8'),
    side=await fs.readFile(path.join(consoleDir,'public/model-viewport-sidebar.mjs'),'utf8');
  assert(ui.includes("addButton.setAttribute('aria-keyshortcuts','Shift+A')")&&ui.includes("label:'网格'")&&ui.includes("shortcut:'N'"));
  assert(side.includes("['position','位置']")&&side.includes("['rotation','旋转']")&&side.includes("['dimensions','尺寸']"));
  for(const s of p.stages){
    const records=[];
    const operations=s.cue?.operations??await readNativeOperations(s.commands,dir);
    for(const op of operations){
      if(op.readOnly)continue;
      if(op.kind==='part add'){
        for(const part of op.parts)records.push(candidatePart(part,modelTemplates));
        if(!op.parts.length)records.push(...candidateCommand(op));
      }else if(['part transform','part material','part resize','mesh'].includes(op.kind))records.push(...candidateCommand(op));
    }
    let verified=null;
    if(s.guiTrack)verified=await checkedProof(proofDir,s,'transform',p.stages[s.index-1]);
    // This alternative uses actual GUI transactions only, never calls a batch-add a recorded duplicate.
    if(!verified&&proofDir&&s.index>0){
      const cmp=await read(path.join(proofDir,'gui-dup-compare.json'));
      if(s.sha===cmp.shaA)verified=await checkedProof(proofDir,s,'duplicate',p.stages[s.index-1]);
    }
    const counts={candidate:records.filter(r=>r.status==='candidate').length,unsupported:records.filter(r=>r.status==='unsupported').length};
    const status=verified?.status??(counts.candidate?'candidate':'unsupported');
    // The stage geometry proof covers the alternative sequence only, never promotes
    // every per-part candidate to verified or proves UV/material parity.
    const first=records.find(r=>r.status==='candidate');
    const lines=verified?verified.steps.map(r=>r.keys):first?first.steps.map(r=>r.menu.join(' › ')+(r.value?' '+fmt(r.value)+' '+r.unit:r.text?' '+r.text:'')):[];
    const caveat=verified?.caveat??(counts.candidate?('菜单/字段来源已核对，实际几何尚未复验。'+(counts.unsupported?' 另有 '+counts.unsupported+' 项没有直接已验证界面映射。':'')):records.length?'没有直接已验证界面映射，请保留原生命令与参数。':'需手动打开空白工程。');
    s.follow={status,verified,records,lines,caveat,counts,hasUnsupported:counts.unsupported>0};

  }
  return p;
}
