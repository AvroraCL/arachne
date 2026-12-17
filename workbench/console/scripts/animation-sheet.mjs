// Run from workbench/console after npm ci. Use an unpacked PNG sequence or ordered views.
// node scripts/animation-sheet.mjs sheet.png frames/
// node scripts/animation-sheet.mjs views.png front.png left.png right.png
import {readdir,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [output,...inputs]=process.argv.slice(2);
const png=/\.png$/i;
if(!inputs.length||!png.test(output))throw Error('请提供输出 PNG 和序列目录或视图文件');
let files=inputs;
if(inputs.length===1&&(await stat(inputs[0])).isDirectory()){
  const names=(await readdir(inputs[0])).filter(n=>/^frame_\d+\.png$/i.test(n));
  names.sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(!names.length)throw Error('目录中没有 frame_*.png');
  // Sample by position so partial exports and gaps retain the original frame numbers.
  const count=Math.min(16,names.length);
  files=Array.from({length:count},(_,i)=>
    path.join(inputs[0],names[Math.round(i*(names.length-1)/Math.max(1,count-1))]));
}
if(files.length>16||files.some(f=>!png.test(f)))throw Error('请提供 1 至 16 张 PNG');

const cols=Math.ceil(Math.sqrt(files.length)),rows=Math.ceil(files.length/cols);
const w=320,h=212,background='#202124',tiles=[];
for(const [i,file] of files.entries()){
  const left=i%cols*w,top=Math.floor(i/cols)*h;
  const input=await sharp(file).resize(w-8,h-32,{fit:'contain',background}).png().toBuffer();
  tiles.push({input,left:left+4,top:top+4});
  const label=path.basename(file).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="26">
    <text x="50%" y="18" text-anchor="middle" font-family="sans-serif" font-size="14" fill="white">${label}</text>
  </svg>`;
  tiles.push({input:Buffer.from(svg),left,top:top+h-26});
}
const sheet=await sharp({create:{width:w*cols,height:h*rows,channels:3,background}})
  .composite(tiles).png().toBuffer();
await writeFile(output,sheet,{flag:'wx'});
