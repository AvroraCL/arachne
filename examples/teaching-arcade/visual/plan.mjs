import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const W=1280,H=720,FPS=24;
const flag=(a,k)=>a[a.indexOf(k)+1]??'',has=(a,k)=>a.includes(k);
function glbInfo(b){
  assert.equal(b.subarray(0,4).toString(),'glTF');assert.equal(b.readUInt32LE(4),2);assert.equal(b.readUInt32LE(8),b.length);assert.equal(b.readUInt32LE(16),0x4e4f534a);
  const json=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString('utf8'));
  return {names:json.nodes.filter(n=>n.mesh!==undefined).map(n=>n.name),meshes:json.nodes.filter(n=>n.mesh!==undefined).length};
}
async function inDir(dir,file){
  const p=path.resolve(dir,file);assert(p.startsWith(dir+path.sep),'outside evidence directory');return p;
}
async function parameters(stage,dir){
  // A CLI cue is not a keyboard key. Select precise parameters already present
  // in the accepted command argv and optional source batch. No synthetic DSL.
  const commands=stage.commands.filter(c=>c.argv.some((v,i)=>v==='part'&&['add','transform','material','resize'].includes(c.argv[i+1])||v==='mesh'||v==='project'&&c.argv[i+1]==='create'));
  const last=commands.at(-1)??stage.commands.at(-1);if(!last)return {name:'project create',chips:[],details:[]};
  const a=last.argv.map(String),i=a.findIndex(x=>['part','mesh','project','material'].includes(x)),name=a[i]==='mesh'?'mesh':a.slice(i,i+2).join(' ');
  const details=[],chips=[];
  if(a[i]==='part'&&a[i+1]==='add'){
    if(has(a,'--from')){
      try{
        const batch=JSON.parse(await fs.readFile(await inDir(dir,flag(a,'--from')),'utf8'));if(Array.isArray(batch)&&batch.length){
          const shapes=[...new Set(batch.map(p=>p.shape))];chips.push({key:'SHAPE',value:shapes.join(' + ')},{key:'COUNT',value:String(batch.length)});
          const p=batch[0];if(Array.isArray(p.size))details.push('尺寸 '+p.size.map(x=>Number(x).toFixed(3).replace(/0+$/,'').replace(/\.$/,'')).join(' × ')+' m');
          if(p.position)details.push('位置 '+p.position.map(x=>Number(Number(x).toFixed(3))).join(', ')+' m');if(p.rotation)details.push('旋转 '+p.rotation.join('°, ')+'°');
          if(batch.length>1)details.push('参数为首件；完整批次见源稿');
        }
      }catch{}
    }
    if(has(a,'--shape'))chips.push({key:'SHAPE',value:flag(a,'--shape')});
  }
  for(const [f,k] of [['--size','SIZE'],['--position','POS'],['--rotation','ROT'],['--translate','MOVE'],['--axis','AXIS'],['--degrees','DEG'],['--color','COLOR'],['--material','MAT'],['--bevel','BEVEL']])if(has(a,f))chips.push({key:k,value:flag(a,f)});
  if(a[i]==='mesh'&&has(a,'--request'))try{
    const m=JSON.parse(await fs.readFile(await inDir(dir,flag(a,'--request')),'utf8')).operation;
    if(m){chips.push({key:'OP',value:String(m.type)});for(const k of ['mm','segments','axis','count','factor','cutter'])if(m[k]!==undefined)chips.push({key:k.toUpperCase(),value:String(m[k])});}
  }catch{}
  if(a[i]==='project'&&has(a,'--name'))chips.push({key:'NAME',value:flag(a,'--name')});
  return {name,chips:chips.slice(0,4),details:details.slice(0,3)};
}
export async function plan(manifestPath){
  const dir=path.dirname(path.resolve(manifestPath)),input=JSON.parse(await fs.readFile(manifestPath,'utf8')),stages=input.stages;
  assert(Array.isArray(stages)&&stages.length>=2&&stages.length<=40,'expected real stage sequence');
  const proof=[],out=[];
  for(const [i,s] of stages.entries()){
    assert.equal(s.index,i);assert(Array.isArray(s.commands)&&s.commands.length,'accepted CLI command receipts required');
    for(const c of s.commands){const r=c.receipt??c.reply;
      assert(Array.isArray(c.argv)&&r&&typeof r==='object','malformed native receipt');
      assert(!r.error&&!r.code&&r.passed!==false&&r.ok!==false,'failed native receipt');
      assert(Number.isFinite(c.wallSeconds)&&c.wallSeconds>=0,'native wall time');
    }
    const active=s.active??[],source=s.source??[];assert(Array.isArray(active)&&Array.isArray(source));
    // Do not fabricate geometry for unrecorded states.
    let file=null,sha=null,names=[];
    if(s.glb){
      file=await inDir(dir,s.glb);const b=await fs.readFile(file);sha=hash(b);
      assert.equal(sha,s.sha256??s.glbSha256,'native GLB sha256 mismatch');const g=glbInfo(b);names=g.names;
      assert(names.length>0,'empty native stage');assert.equal(new Set(names).size,names.length,'non-unique native named mesh');
      // native batch size equals actual part count for parametric scene; topology edit may preserve node count.
      assert.equal(g.meshes,s.partCount,'native geometry part-count mismatch');
      for(const n of active)assert(names.includes(n),'active name missing from native GLB: '+n);
      for(const n of source)assert(names.includes(n),'source name missing from native GLB: '+n);
      const archive=s.archive??s.arcd;assert(archive,'native saved archive missing');await fs.access(await inDir(dir,archive));
    }else assert(i===0&&s.partCount===0,'only empty initial stage may omit GLB');
    if(s.kind==='duplicate'){assert(source.length>0&&active.length>0,'native duplicate must name source and result');assert(s.commands.some(c=>c.argv.some(x=>['mesh','duplicate','array'].includes(x))),'recreated shape may not be labelled duplicate');}
    const cue=await parameters(s,dir);
    out.push({...s,file,sha,names,active,source,cue,title:String(s.title??('阶段 '+(i+1)))});
    proof.push({index:i,sha256:sha,partCount:s.partCount,commandCount:s.commands.length,revision:s.revision??null});
  }
  // Optional separately executed GUI verification; bind the proof to the exact
  // committed native snapshot and report the real keyboard sequence as an alternative.
  if(process.env.ARACHNE_GUI_PROOF_DIR){
    const q=process.env.ARACHNE_GUI_PROOF_DIR;
    const cmp=JSON.parse(await fs.readFile(path.join(q,'gui-compare.json'),'utf8'));
    const gp=JSON.parse(await fs.readFile(path.join(q,'gui-record/native-proof.json'),'utf8'));
    const target=out.find(s=>s.sha===cmp.shaA);
    assert(target&&cmp.pass&&cmp.maxBidirectionalVertexDistanceM<1e-8&&gp.stopped.passed&&gp.stopped.warnings.length===0);
    assert(gp.receipts.every((r,i)=>r.before===i&&r.after===i+1));
    target.cue.guiKeys=gp.receipts.map(r=>r.keys.slice(0,2).join(' ').toUpperCase()+' '+r.keys.slice(2,-1).join('')+' Enter');
    const rec=JSON.parse(await fs.readFile(path.join(q,'gui-record/recorded.json'),'utf8'));
    const seed=out[target.index-1],deltas=rec.steps.filter(s=>s.op==='drag'&&s.target==='viewport.transform');
    assert(deltas.length===gp.receipts.length&&deltas.every(s=>s.value.model===seed.sha&&s.value.kind==='objects'&&s.value.ids.length===1&&s.value.ids[0]===0));
    target.guiTrack=deltas.map(s=>s.value.path.map(row=>{assert(row.length===17&&row.every(Number.isFinite));return row.slice(1);}));

  }
  assert(!out[0].file,'expected empty initial project');assert(out.at(-1).file,'expected non-empty finished model');
  // No mesh interpolation is inferred. The plan is a purely presentational
  // index over verified persisted native snapshots. Before/after use same
  // final-view camera. Hero has actual camera-only frames.
  const pre=7,hold=28,intro=36,end=48,frames=[];
  for(let j=0;j<intro;j++)frames.push({kind:'intro',stage:out.length-1,phase:'hero',heroAngle:.45+(j/intro)*.45});
  for(let i=0;i<out.length;i++){
    const stage=out[i];for(let j=0;j<pre+hold;j++){
      const committed=j>=pre,shot=committed?i:Math.max(0,i-1),f={kind:'work',stage:i,shot,phase:committed?'committed':'prepare',local:j,chipIndex:committed?stage.cue.chips.length:Math.min(stage.cue.chips.length,Math.floor(j/(pre||1)*stage.cue.chips.length))};
      if(stage.guiTrack&&j<pre+hold-8){
        const q=j/(pre+hold-8)*stage.guiTrack.length,segment=Math.min(Math.floor(q),stage.guiTrack.length-1),track=stage.guiTrack[segment];
        f.shot=i-1;f.phase='recorded-gui';f.guiSegment=segment;f.guiMatrices=[...stage.guiTrack.slice(0,segment).map(t=>t.at(-1)),track[Math.min(track.length-1,Math.floor((q-segment)*track.length))]];
      }
      frames.push(f);
    }
  }
  for(let j=0;j<end;j++)frames.push({kind:'hero',stage:out.length-1,phase:'hero',heroAngle:.96+(j/end)*.65});
  frames.forEach((f,i)=>{f.index=i;});
  return {title:String(input.title??'Retro Arcade'),coordinateFrame:String(input.coordinateFrame??'GLB Y-up · metres'),stages:out,frames,proof,W,H,fps:FPS,pre,hold,intro,end};
}
