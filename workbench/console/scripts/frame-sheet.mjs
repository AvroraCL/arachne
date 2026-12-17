// Offline only. Keep the input sequence untouched, including interrupted exports.
import {readdir,writeFile} from 'node:fs/promises';
import {basename,extname,join} from 'node:path';
import {parseArgs} from 'node:util';
import sharp from 'sharp';

const usage=`node scripts/frame-sheet.mjs --frames DIR [--count 12] --output sheet.png
node scripts/frame-sheet.mjs front.png left.png right.png --columns 3 --output views.png
PNG 序列按数字排序并均匀抽取，保留首尾。单独指定图片时按输入顺序排列。输出须为新文件。`;
const tile=384,height=240,gap=12,label=40;
const integer=(value,min,max,name)=>{
  if(!/^\d+$/.test(value)||Number(value)<min||Number(value)>max)
    throw Error(name+' 应为 '+min+' 到 '+max+' 的整数');
  return Number(value);
};

async function sequence(dir,count){
  const files=[];
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const match=/^frame_(\d+)\.png$/i.exec(entry.name);
    if(entry.isFile()&&match)files.push({name:entry.name,frame:BigInt(match[1])});
  }
  if(!files.length)throw Error('目录内没有 frame_数字.png');
  files.sort((a,b)=>a.frame===b.frame?a.name.localeCompare(b.name):a.frame<b.frame?-1:1);
  const n=Math.min(files.length,count);
  return Array.from({length:n},(_,i)=>{
    const index=n===1?0:Math.round(i*(files.length-1)/(n-1));
    return join(dir,files[index].name);
  });
}

async function caption(name){
  // libvips parses Pango markup. Treat filenames only as literal text.
  const text=name.replace(/[\x00-\x1f]/g,' ').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return sharp({text:{text:'<span foreground="#e2e6eb">'+text+'</span>',font:'sans 16',rgba:true}})
    .resize(tile-8,label-8,{fit:'inside',withoutEnlargement:true})
    .png().toBuffer({resolveWithObject:true});
}

async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    frames:{type:'string'},count:{type:'string'},columns:{type:'string'},
    output:{type:'string',short:'o'},help:{type:'boolean',short:'h'}
  }});
  if(values.help)return console.log(usage);
  if(!values.output||extname(values.output).toLowerCase()!=='.png')throw Error('请指定 --output 文件名.png');
  let files=positionals;
  if(values.frames!==undefined){
    if(positionals.length)throw Error(usage);
    files=await sequence(values.frames,integer(values.count??'12',2,64,'--count'));
  }else if(!files.length||values.count!==undefined)throw Error(usage);
  if(files.length>64)throw Error('一张检查图最多包含 64 张图片，请分组处理');
  const columns=Math.min(files.length,integer(values.columns??'4',1,8,'--columns'));
  const rows=Math.ceil(files.length/columns);
  const width=gap+columns*(tile+gap),rowHeight=height+label;
  const layers=[];
  for(const [i,file] of files.entries()){
    const left=gap+(i%columns)*(tile+gap),top=gap+Math.floor(i/columns)*rowHeight;
    const source=sharp(file);
    if((await source.metadata()).format!=='png')throw Error('需要 PNG 图片 '+file);
    const background='#111318';
    const input=await source.resize(tile,height,{fit:'contain',background}).flatten({background}).png().toBuffer();
    const {data,info}=await caption(basename(file));
    layers.push({input,left,top},{input:data,left:left+4,top:top+height+Math.floor((label-info.height)/2)});
  }
  const sheet=await sharp({create:{width,height:gap+rows*rowHeight,channels:3,background:'#23262b'}})
    .composite(layers).png().toBuffer();
  await writeFile(values.output,sheet,{flag:'wx'});
  console.log(JSON.stringify({output:values.output,columns,rows,files}));
}

main().catch(error=>{
  console.error(error.code==='EEXIST'?'输出已存在，请换一个文件名':error.message);
  process.exitCode=1;
});
