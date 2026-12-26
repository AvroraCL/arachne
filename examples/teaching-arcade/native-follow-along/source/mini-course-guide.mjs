// Optional companion player; original verified UI Flow remains unchanged.
// Human "done" controls do not claim inspection of the user's live workspace.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildMiniCourse} from './mini-course-plan.mjs';
import {attachMotionProof} from './mini-motion-proof.mjs';
const [consoleDir,proofFile,scriptFile,seedArchive,replayDir,outDir]=process.argv.slice(2);
assert(consoleDir&&proofFile&&scriptFile&&seedArchive&&replayDir&&outDir,'usage: node mini-course-guide.mjs consoleDir course-proof.json native-course-keys.json seed.arcd native-replay-dir NEW_OUT');
const dir=path.dirname(path.resolve(proofFile)),out=path.resolve(outDir),p=await buildMiniCourse(proofFile,{scriptFile});
await attachMotionProof(p,proofFile,path.resolve(consoleDir));
const a=await fs.readFile(path.join(dir,'recorded.json')),b=await fs.readFile(path.join(replayDir,'script.json')),hash=b=>createHash('sha256').update(b).digest('hex');
assert.deepEqual(JSON.parse(a),JSON.parse(b),'replayed flow differs from original recording');
const report=JSON.parse(await fs.readFile(path.join(replayDir,'report.json'),'utf8'));
assert(report.passed&&report.initial.revision===0&&report.final.revision===p.actions.length&&Array.isArray(report.errors)&&report.errors.length===0);
assert.equal(hash(await fs.readFile(path.join(replayDir,'final.glb'))),p.assets.at(-1).sha256);
await fs.mkdir(out,{recursive:false});
await fs.copyFile(seedArchive,path.join(out,'start.arcd'));
await fs.copyFile(path.join(dir,'final.arcd'),path.join(out,'final.arcd'));
await fs.copyFile(path.join(dir,'recorded.json'),path.join(out,'recorded.ui-flow.json'));
const steps=p.bookmarks.map((b,i)=>({...b,end:i===p.bookmarks.length-1?p.frames.find(f=>f.kind==='hero-end').index/p.fps:p.bookmarks[i+1].seconds,duplicate:p.actions[i].duplicate,selection:p.actions[i].selection,before:p.actions[i].before,after:p.actions[i].after,assetSha256:p.actions[i].afterAsset.sha256}));
const dataset={title:p.title,steps,duration:p.duration,geometryProof:p.motionProof,recordedSha256:hash(a),seedModelSha256:p.assets[0].sha256,seedArchiveSha256:hash(await fs.readFile(seedArchive)),finalArchiveSha256:p.archiveSha256,finalModelSha256:p.assets.at(-1).sha256};
await fs.writeFile(path.join(out,'course-guide.json'),JSON.stringify(dataset,null,2));
const data=JSON.stringify(dataset).replace(/</g,'\\u003c');
await fs.writeFile(path.join(out,'index.html'),`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MINT-84 · 原生39步跟练</title>
<style>html{color-scheme:dark}body{margin:0;background:#12262e;color:#fff2d7;font:16px system-ui,"Noto Sans CJK SC",sans-serif}main{max-width:1060px;margin:auto;padding:24px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #49656c}h1{font-size:24px}a{color:#99f1dd}h2{font-size:25px}button,select{padding:11px 16px;border:1px solid #49656c;border-radius:7px;background:#223d45;color:#fff2d7;cursor:pointer;font:inherit}button:disabled{opacity:.35;cursor:default}.card{border:1px solid #49656c;padding:20px;border-radius:12px;margin:20px 0;background:#172f38}.keys{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0}.keys span{display:block;padding:12px 20px;border:1px solid #9bf1dd;color:#9bf1dd;border-radius:7px;font:700 21px monospace}.meta{color:#a7b9bd}nav{display:flex;gap:12px;flex-wrap:wrap}video{width:100%;height:auto;aspect-ratio:16/9;background:#0e1d24}progress{width:100%;accent-color:#d7b77c}</style>
<main><header><h1>MINT-84 / 原生跟练</h1><span>Arachne</span></header><p>39 个真实工作台提交、同一工程从立方体到街机。选择操作，按键跟做。</p><p><a href="start.arcd">起点 ARCD</a> · <a href="final.arcd">成品 ARCD</a> · <a href="recorded.ui-flow.json">已验证原生录制回放</a></p>
<video id="video" controls playsinline preload="metadata"><source src="mini-course.mp4" type="video/mp4"><source src="mini-course.webm" type="video/webm"></video><section class="card"><nav><select id="choose" aria-label="步骤"></select><label><input type="checkbox" checked id="pause">每次提交后自动暂停</label></nav><h2 id="title"></h2><p id="object"></p><div id="keys" class="keys"></div><p class="meta" id="result"></p><nav><button id="play">播放此步骤</button><button id="prev">上一步</button><button id="next">下一步</button></nav><progress id="meter" max="39"></progress><p class="meta">原生录制完整重放已通过，但本网页按钮只控制片段播放，不会自动检查你在另一工作台的几何。请在原生工程副本中操作；使用“播放此步骤”随时复习。</p></section></main><script id="data" type="application/json">${data}</script><script>
const D=JSON.parse(document.querySelector('#data').textContent),E=s=>document.querySelector('#'+s),V=E('video');let i=0,stopAt=null;
const t=(id,s)=>E(id).textContent=s;
for(const [k,s] of D.steps.entries()){const o=document.createElement('option');o.value=k;o.textContent=String(k+1).padStart(2,'0')+' · '+s.title;E('choose').append(o)}
function show(){const s=D.steps[i];E('choose').value=String(i);t('title',(i+1)+' / '+D.steps.length+' · '+s.title);t('object',(s.selection!==null?'先单击物体列表：':'确保活动对象：')+s.source);E('keys').replaceChildren(...s.keys.map(k=>Object.assign(document.createElement('span'),{textContent:k})));t('result','预期活动对象 '+s.result+' · 真实原生提交 '+s.before+' → '+s.after);E('meter').value=i+1;E('prev').disabled=i===0;E('next').disabled=i===D.steps.length-1}
function go(k){i=Math.max(0,Math.min(D.steps.length-1,k));stopAt=null;V.pause();if(V.readyState>0)V.currentTime=D.steps[i].seconds;show()}
E('choose').onchange=()=>go(Number(E('choose').value));E('prev').onclick=()=>go(i-1);E('next').onclick=()=>go(i+1);
E('play').onclick=()=>{const s=D.steps[i];if(V.readyState===0)return;V.currentTime=s.seconds;stopAt=s.end;V.play().catch(()=>{})};
V.addEventListener('timeupdate',()=>{if(stopAt!==null&&V.currentTime>=stopAt-.05){if(E('pause').checked){V.pause();V.currentTime=Math.max(D.steps[i].seconds,stopAt-.1);stopAt=null;return}stopAt=null}
const idx=D.steps.findLastIndex(s=>s.seconds<=V.currentTime);if(idx>=0&&idx!==i){i=idx;show()}});
show()
</script></html>`);
console.log(JSON.stringify({steps:steps.length,duration:p.duration,recordedWrites:p.motionProof.recordedWrites,exactReplay:true,output:out}));
