// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
import {element,field,panel} from './surface-addon.mjs';
import {downloadTexture} from './texture-output.mjs';

export const criteria=['主体辨识','视觉层级','风格统一','信息可读性','局部可改性'];
export function ballot(kind,entries,order,selected,ratings){
  if(!['design','poster'].includes(kind)||entries.length!==2||order.length!==2||
     !order.includes(0)||!order.includes(1)||![0,1].includes(selected)||
     ratings.length!==2||ratings.some(r=>r.length!==criteria.length||r.some(n=>!Number.isInteger(n)||n<1||n>5)))
    throw Error('请为两稿逐项评分，再选择要保留的方案');
  return {kind,at:new Date().toISOString(),choice:order[selected],selected:'AB'[selected],criteria,
    options:order.map((i,k)=>({label:'AB'[k],source:entries[i].name,ratings:ratings[k],technical:entries[i].technical}))};
}
export function open(ctx){
  const ui=panel(ctx),{doc,body,box,status,actions,signal}=ui;
  ui.style('/chromove-ballot.css');
  const key='arachne.art-ballots.'+doc.id;
  const history=()=>{
    try{const rows=JSON.parse(localStorage.getItem(key));if(Array.isArray(rows))return rows.slice(0,20);}catch{}
    return [];
  };
  const sources=[];
  for(const suffix of ['一','二']){
    const asset=field(body,'工程图片'+suffix,'',['']);
    asset.options[0].text='选用本地 PNG';
    for(const [id,item] of Object.entries(doc.paint.assets)){
      asset.add(new Option(item.name+'  '+item.width+' × '+item.height,id));
    }
    const file=field(body,'候选图'+suffix,'','file');file.accept='image/png';
    asset.onchange=()=>{file.parentNode.hidden=!!asset.value;};
    sources.push(async()=>{
      if(!asset.value){
        const f=file.files[0];if(!f||f.type!=='image/png')throw Error('请选择两张 PNG 或工程图片');
        return f;
      }
      const response=await fetch('/api/projects/'+doc.id+'/paint/assets/'+encodeURIComponent(asset.value),{signal});
      if(!response.ok)throw Error('工程图片不可用');
      return new File([await response.blob()],doc.paint.assets[asset.value].name,{type:'image/png'});
    });
  }
  status.textContent='仅在本机评审两张图，评分后揭晓来源。';
  if(history().length)ui.action('导出评审记录',()=>downloadTexture(
    new Blob([JSON.stringify(history(),null,2)],{type:'application/json'}),'reviews.json'));
  ui.action('开始盲选',async()=>{
    const files=await Promise.all(sources.map(get=>get()));
    const entries=await Promise.all(files.map(async file=>{
      const url=URL.createObjectURL(file);
      signal.addEventListener('abort',()=>URL.revokeObjectURL(url),{once:true});
      const image=new Image();image.src=url;await image.decode();
      return {name:file.name,file,image,technical:[image.naturalWidth,image.naturalHeight]};
    }));
    ui.current();
    if(files[0].size===files[1].size&&await sameBytes(...files))throw Error('两张候选图相同，请更换其中一张');
    const order=crypto.getRandomValues(new Uint8Array(1))[0]%2?[1,0]:[0,1];
    body.replaceChildren();actions.replaceChildren();box.classList.add('ballot');
    const ratings=[],choices=[];
    for(const [k,index] of order.entries()){
      const card=element(body,'section'),letter='AB'[k];
      const radio=field(card,'选择 '+letter,'','radio');radio.name='choice';choices.push(radio);
      const {image}=entries[index];image.alt='候选 '+letter;card.append(image);
      card.append(image.cloneNode());
      ratings.push(criteria.map(name=>{
        const n=field(card,name,'',['','1','2','3','4','5']);
        n.options[0].text='—';n.setAttribute('aria-label',letter+' '+name);return n;
      }));
    }
    status.textContent='每项 1 到 5 分。选好 A 或 B 后揭晓。';
    ui.action('记录并揭晓',()=>{
      const result=ballot('design',entries,order,choices.findIndex(r=>r.checked),
        ratings.map(row=>row.map(n=>Number(n.value))));
      result.revision=doc.revision;
      localStorage.setItem(key,JSON.stringify([result,...history().slice(0,19)]));
      status.textContent=result.options.map(o=>o.label+'  '+o.source+'  '+o.ratings.reduce((a,b)=>a+b)+'/25').join('\n');
      body.inert=true;actions.replaceChildren();
      const winner=files[result.choice];
      ui.action('下载所选图片',()=>downloadTexture(winner,winner.name));
      ui.action('将 '+result.selected+' 添加为贴花',async()=>{
        await ui.verify();
        await ctx.bridge.placeCandidate(winner,{...ctx.project.origin(),textureSet:ctx.project.document.textureSetName});
        ui.dispose();
      },true);
    },true);
  },true);
}
async function sameBytes(a,b){
  const left=new Uint8Array(await a.arrayBuffer()),right=new Uint8Array(await b.arrayBuffer());
  return left.every((byte,i)=>byte===right[i]);
}
