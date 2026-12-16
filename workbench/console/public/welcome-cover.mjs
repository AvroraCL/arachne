const endpoint='/api/welcome-cover';
const builtIn={default:'/welcome-arachne.jpg',m01:'/welcome-m01.jpg'};
const image=value=>Object.hasOwn(builtIn,value)?builtIn[value]:value;

async function prepare(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>24*1024*1024)
    throw Error('请选择 24 MiB 以内的 PNG、JPEG 或 WebP 图片');
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');
    canvas.width=1080;canvas.height=540;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#090a0d';ctx.fillRect(0,0,1080,540);
    const scale=Math.max(1080/bitmap.width,540/bitmap.height);
    const w=bitmap.width*scale,h=bitmap.height*scale;
    ctx.drawImage(bitmap,(1080-w)/2,(540-h)/2,w,h);
    return canvas.toDataURL('image/jpeg',.9);
  }finally{bitmap.close();}
}

export function welcomeCover(changed,message){
  const el=id=>document.getElementById(id);
  const cover=document.querySelector('.welcome-cover'),preview=el('cover-preview'),file=el('cover-file');
  let current='default',draft=current,sequence=0,pending=false;
  function apply(value){
    current=value;
    cover.dataset.cover=Object.hasOwn(builtIn,value)?value:'custom';
    cover.style.setProperty('--welcome-image','url("'+image(value)+'")');
  }
  function choose(value){
    sequence++;pending=false;draft=value;
    preview.src=image(value);
    if(el('settings-dialog').open)changed();
  }
  const ready=fetch(endpoint).then(r=>r.json()).then(({cover})=>{
    if(cover&&sequence===0)apply(cover);
  }).catch(()=>{});
  el('cover-choose').onclick=()=>file.click();
  el('cover-default').onclick=()=>choose('default');
  el('cover-m01').onclick=()=>choose('m01');
  file.onchange=async()=>{
    const selected=file.files[0];file.value='';
    if(!selected)return;
    const token=++sequence;
    pending=true;
    try{
      const value=await prepare(selected);
      if(token===sequence)choose(value);
    }catch(e){
      if(token===sequence)message(e.name==='Error'?e.message:'无法读取图片，请检查文件');
    }finally{if(token===sequence)pending=false;}
  };
  return {
    async open(){await ready;choose(current);},
    cancel(){sequence++;pending=false;},
    reset(){choose('default');},
    dirty:()=>current!==draft,
    check(){if(pending)throw Error('启动图仍在处理中，请稍后保存');},
    async save(){
      if(current===draft)return;
      const value=draft;
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({cover:value})});
      if(!response.ok)throw Error((await response.json()).error||'启动图保存失败');
      apply(value);
    }
  };
}
