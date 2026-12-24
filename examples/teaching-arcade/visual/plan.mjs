import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readNativeOperations,partDetails} from './semantic-command.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const W=1280,H=720,FPS=24;
function glbInfo(b){
  assert.equal(b.subarray(0,4).toString(),'glTF');assert.equal(b.readUInt32LE(4),2);assert.equal(b.readUInt32LE(8),b.length);assert.equal(b.readUInt32LE(16),0x4e4f534a);
  const json=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString('utf8'));
  return {names:json.nodes.filter(n=>n.mesh!==undefined).map(n=>n.name),meshes:json.nodes.filter(n=>n.mesh!==undefined).length};
}
async function inDir(dir,file){
  const p=path.resolve(dir,file);assert(p.startsWith(dir+path.sep),'outside evidence directory');return p;
}
async function parameters(stage,dir){
  const operations=await readNativeOperations(stage.commands,dir);
  const meaningful=operations.filter(o=>!o.readOnly&&['part add','part transform','part material','part resize','mesh','project create'].includes(o.kind));
  const last=meaningful.at(-1)??operations.at(-1);
  const parts=operations.flatMap(o=>o.parts);
  const objectDetails=parts.map(p=>({object:p.name,details:partDetails(p)}));
  if(!last)return {name:'project create',chips:[],details:[],operations,parts,objectDetails,allChips:[],allDetails:[]};
  const allChips=[],details=[];
  if(last.kind==='part add'&&last.parts.length){
    const shapes=[...new Set(last.parts.map(p=>p.shape))];
    allChips.push({key:'SHAPE',value:shapes.join(' + ')},{key:'COUNT',value:String(last.parts.length)});
    // Preserve the historical overview field order (size, position, rotation).
    details.push(...partDetails(last.parts[0]).slice(1));
    if(last.parts.length>1)details.push('参数为首件；完整批次见 parts');
  }
  for(const [f,k] of [['size','SIZE'],['position','POS'],['rotation','ROT'],['translate','MOVE'],['axis','AXIS'],['degrees','DEG'],['color','COLOR'],['material','MAT'],['bevel','BEVEL'],['radius','RADIUS'],['metallic','METALLIC'],['roughness','ROUGHNESS'],['relative-to','REF'],['pivot','PIVOT']]){
    if(last.options[f])allChips.push({key:k,value:String(last.options[f].at(-1))});
  }
  if(last.kind==='mesh'&&last.request?.operation){
    const m=last.request.operation;
    if(m.type!=null)allChips.push({key:'OP',value:String(m.type)});
    for(const k of ['mm','segments','axis','count','factor','cutter'])if(m[k]!==undefined)allChips.push({key:k.toUpperCase(),value:String(m[k])});
  }
  if(last.kind==='project create'&&last.options.name)allChips.push({key:'NAME',value:String(last.options.name.at(-1))});
  // Keep the old bounded overview arrays for callers, but never truncate source semantics.
  return {name:last.kind,chips:allChips.slice(0,4),details:details.slice(0,3),operations,parts,objectDetails,allChips,allDetails:details};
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
    // Bind semantic claims to the committed state as well as to argv.
    // For an add-only stage the explicit supplied fields must match the saved
    // design; defaults omitted by the caller are deliberately not invented.
    const mutations=cue.operations.filter(o=>!o.readOnly&&!['project save','part list','part check-materials'].includes(o.kind));
    if(cue.parts.length&&mutations.every(o=>o.kind==='part add')){
      for(const part of cue.parts)assert(names.includes(part.name),'added part name missing from native GLB: '+part.name);
      if(s.designFile){
        const saved=JSON.parse(await fs.readFile(await inDir(dir,s.designFile),'utf8'));
        assert(Array.isArray(saved.parts)&&saved.parts.length===s.partCount,'saved design part-count mismatch');
        if(s.revision!=null)assert.equal(saved.revision,s.revision,'saved design revision mismatch');
        const byName=new Map(saved.parts.map(p=>[p.name,p]));
        assert.equal(byName.size,saved.parts.length,'nonunique saved design names');
        for(const part of cue.parts){
          const actual=byName.get(part.name);assert(actual,'added part absent in saved design: '+part.name);
          for(const [field,value] of Object.entries(part)){
            if((field==='bevel'||field==='radius')&&value==null&&actual[field]==null)continue;
            assert.deepEqual(actual[field],value,'source parameter differs from saved design: '+part.name+'.'+field);
          }
        }
        cue.sourceBinding='explicit-add-parameters-match-saved-design';
      }else cue.sourceBinding='add-names-match-native-GLB';
    }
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
