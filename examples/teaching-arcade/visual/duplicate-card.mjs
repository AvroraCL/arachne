// Companion card for an independently executed and verified actual GUI duplicate.
// The recorder omitted those commits; never synthesize an intermediate pose.
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {plan} from './plan.mjs';
const [root,manifest,lesson,gui]=process.argv.slice(2);assert(root&&manifest&&lesson&&gui);
const require=createRequire(path.resolve(root,'package.json')),sharp=require('sharp');
const p=await plan(manifest),cmp=JSON.parse(await fs.readFile(path.join(gui,'gui-dup-compare.json'),'utf8')),pr=JSON.parse(await fs.readFile(path.join(gui,'gui-duplicate2/native-proof.json'),'utf8'));
assert(cmp.pass&&cmp.maxBidirectionalVertexDistanceM===0&&pr.receipts.length===2&&pr.receipts.every((r,i)=>r.before===i&&r.after===i+1));
assert(pr.receipts.every(r=>r.keys.join(' ')==='Shift+d x 0 . 0 9 3 Enter'));
const ix=p.stages.findIndex(s=>s.sha===cmp.shaA);assert(ix>0&&p.stages[ix].partCount===p.stages[ix-1].partCount+2);
const a=p.intro+ix*(p.pre+p.hold)+1,b=p.intro+ix*(p.pre+p.hold)+p.pre+8;
const image=async i=>sharp(path.join(lesson,'frames','frame-'+String(i).padStart(4,'0')+'.png')).extract({left:490,top:230,width:470,height:310}).resize(560,370).png().toBuffer();
const svg=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#172C34"/><g font-family="Noto Sans CJK SC, sans-serif" fill="#F1E7D3"><text x="42" y="48" font-size="30" font-weight="bold">✦ Arachne 原生跟练 · 等距复制按键</text><text x="44" y="96" font-size="18" fill="#D7B77C">真实 GUI 验证，非 CLI 命令翻译</text><text x="48" y="139" font-size="20">原按键 · 16 部件</text><text x="677" y="139" font-size="20">完成 · 18 部件</text><text x="640" y="552" text-anchor="middle" font-size="30" font-weight="bold" fill="#9BF1DD">Shift + D  →  X  →  0.093  →  Enter × 2</text><text x="640" y="600" text-anchor="middle" font-size="21">原生提交 2 次 · 与 CLI 模型坐标完全一致（最大差 0 m）</text><text x="640" y="647" text-anchor="middle" font-size="15" fill="#93A8AB">仅展示真实保存前后快照；UI Flow 记录器未保存复制操作，未伪造中间帧。</text></g><path d="M615 320H660L649 309M660 320L649 331" stroke="#D7B77C" stroke-width="3" fill="none"/></svg>');
await sharp(svg).composite([{input:await image(a),left:40,top:156},{input:await image(b),left:680,top:156}]).png().toFile(path.join(lesson,'duplicate-gui-card.png'));
console.log({before:a,after:b,source:p.stages[ix-1].sha,target:cmp.shaA,guiTarget:cmp.shaB});
