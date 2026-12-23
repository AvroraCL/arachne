// Convert native CLI intent into workbench actions, not invented keyboard events.
// An actual endpoint comparison is required before a key sequence is marked verified.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const num=n=>Number(Number(n).toPrecision(12));
const vec=(a,kind)=>{assert(Array.isArray(a)&&a.length===3&&a.every(Number.isFinite));return (kind==='size'?[a[0],a[2],a[1]]:[a[0],-a[2],a[1]]).map(num);};
const keys=receipt=>receipt.keys.slice(0,2).map(k=>k==='Shift+d'?'Shift+D':k.toUpperCase()).join(' ')+' '+receipt.keys.slice(2,-1).join('')+' Enter';
const fmt=v=>v.map(num).join(' / ');
export function candidatePart(part,templates){
  if(!templates[part.shape])return {status:'unsupported',object:part.name,steps:[],reason:'No native primitive menu for this shape'};
  const rotation=part.rotation??[0,0,0],single=rotation.filter(x=>x!==0).length<=1;
  const steps=[{menu:['物体模式','Shift+A','网格',templates[part.shape]]},{menu:['N 侧栏（若关闭）','项目','尺寸'],value:vec(part.size,'size'),unit:'m'}];
  if(single&&rotation.some(x=>x!==0))steps.push({menu:['项目','旋转'],value:vec(rotation,'rotation'),unit:'°'});
  steps.push({menu:['项目','位置'],value:vec(part.position??[0,0,0],'position'),unit:'m'});
  // Primitives, bevel and material parameters in the two kernels have not been proven equivalent.
  steps.push({menu:['场景树','所选新物体','F2'],text:part.name});
  const gaps=['primitive topology, UV and default origin not replay-checked'];
  if(!single)gaps.push('multi-axis Euler conversion not verified');
  if(part.bevel)gaps.push('CLI bevel not equivalent to a proven GUI modifier');
  if(part.material)gaps.push('material assignment not replay-checked');
  return {status:'candidate',object:part.name,shape:part.shape,steps,gaps,original:part};
}
async function checkedProof(dir,stage,kind,previous){
  if(!dir)return null;
  const duplicate=kind==='duplicate',sub=duplicate?'gui-duplicate2':'gui-record',
    cmp=await read(path.join(dir,duplicate?'gui-dup-compare.json':'gui-compare.json')),
    proof=await read(path.join(dir,sub,'native-proof.json')),
    target=await fs.readFile(path.join(dir,sub,'final.glb'));
  if(cmp.shaA!==stage.sha||cmp.shaB!==sha(target)||!cmp.pass||cmp.maxBidirectionalVertexDistanceM>1e-8
    ||!proof.stopped.passed||proof.stopped.warnings.length||!proof.receipts.every((r,i)=>r.before===i&&r.after===i+1&&r.keys?.at(-1)==='Enter'))return null;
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
    for(const c of s.commands){
      const a=c.argv,i=a.indexOf('part');
      if(i<0)continue;
      const val=k=>a.includes(k)?a[a.indexOf(k)+1]:null;
      if(a[i+1]==='add'&&val('--from')){
        const f=path.resolve(dir,val('--from'));assert(f.startsWith(dir+path.sep));
        for(const part of await read(f))records.push(candidatePart(part,modelTemplates));
      }else if(a[i+1]==='transform'){
        const steps=[];
        for(const [flag,field,kind,unit] of [['--size','尺寸','size','m'],['--rotation','旋转','rotation','°'],['--position','位置','position','m']]){
          if(!val(flag))continue;
          const a=val(flag).split(',').map(Number);if(kind==='rotation'&&a.filter(x=>x!==0).length>1)continue;
          steps.push({menu:['N','项目',field],value:vec(a,kind),unit});
        }
        records.push({status:'candidate',object:val('--name'),steps,gaps:['GUI field path confirmed in source; geometry not replay-checked']});
      }
    }
    let verified=null;
    if(s.guiTrack)verified=await checkedProof(proofDir,s,'transform',p.stages[s.index-1]);
    // This alternative uses actual GUI transactions only, never calls a batch-add a recorded duplicate.
    if(!verified&&proofDir&&s.index>0){
      const cmp=await read(path.join(proofDir,'gui-dup-compare.json'));
      if(s.sha===cmp.shaA)verified=await checkedProof(proofDir,s,'duplicate',p.stages[s.index-1]);
    }
    const status=verified?.status??(records.length?'candidate':'unsupported');
    const lines=verified?verified.steps.map(r=>r.keys):records.length?records[0].steps.map(r=>r.menu.join(' › ')+(r.value?' '+fmt(r.value)+' '+r.unit:r.text?' '+r.text:'')):[];
    s.follow={status,verified,records,lines,caveat:verified?.caveat??(records.length?'菜单/字段来源已核对，实际几何尚未复验。':'需手动打开空白工程。')};
  }
  return p;
}
