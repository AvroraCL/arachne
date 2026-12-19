import {recipeDialog} from './material-recipe-dialog.mjs';
import {bandRows,pbrStride,readMaterialBands} from './material-frame.mjs';
import {requestMaterial} from './material-preview-requests.mjs';
import {auditMaterialBand,reduceMaterial,writeMaterialSphere} from './uv-selection-geometry.mjs';

async function readStack(doc,name,resolution,signal,consume,progress){
  const res=await requestMaterial('/api/projects/'+doc.id+'/paint/live',{method:'POST',signal,
    headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,
      textureSet:name===doc.source.material?undefined:name,uvGuide:true,resolution,format:'pbr8'})});
  if(res.status===204)throw Error('工程已更新，请重新打开');
  if(!res.ok)throw Error((await res.json()).error||'读取材质失败');
  await readMaterialBands(res.body,resolution,pbrStride,consume,progress);
}

function spheres(body){
  const maps=Array.from({length:4},()=>new Uint8Array(128*128*4));
  const grid=document.createElement('div');
  grid.className='material-environments';
  const views=['摄影棚','阴天','日落','冷光'].map(label=>{
    const cell=document.createElement('div'),canvas=document.createElement('canvas');
    canvas.width=canvas.height=128;
    cell.append(canvas,label);grid.append(cell);
    const ctx=canvas.getContext('2d'),frame=ctx.createImageData(128,128);
    return {ctx,frame};
  });
  body.append(grid);
  let longitude=0,animation=0;
  const draw=()=>{
    animation=0;
    views.forEach(({frame,ctx},i)=>{
      const [x,y]=[[-.5,.7],[.1,1],[-1,.2],[1,.65]][i];
      writeMaterialSphere(frame.data,[1,1,1,0,.5,x,y,longitude],maps,i);
      ctx.putImageData(frame,0,0);
    });
  };
  return {
    consume(band,top){
      const b=reduceMaterial(band,512,128,bandRows);
      for(let i=0,k=128*top;i<b.length;i+=pbrStride,k+=4){
        for(const [index,offset] of [0,3,4,6].entries()){
          const rgb=index===0||index===3;
          const map=maps[index];
          map[k]=b[i+offset];map[k+1]=b[i+offset+Number(rgb)];map[k+2]=b[i+offset+2*Number(rgb)];map[k+3]=255;
        }
      }
    },
    finish(){
      draw();
      grid.onpointerdown=e=>{
        grid.setPointerCapture(e.pointerId);
        const initial=longitude;
        grid.onpointermove=event=>{
          longitude=initial+(e.clientX-event.clientX)/256;
          if(!animation)animation=requestAnimationFrame(draw);
        };
      };
      grid.onlostpointercapture=()=>grid.onpointermove=null;
      return '左右拖动可同步旋转四个材质球。使用底色、金属度、粗糙度和法线。';
    }
  };
}

function audit(body,side){
  const cells=new Uint8Array(512*512*4),counts=[0,0,0,0];
  const canvas=document.createElement('canvas');
  canvas.className='material-audit';
  canvas.width=canvas.height=512;
  const rules=['金属度 10%–90%','反照率异常','法线异常'];
  const colors=[[245,171,43],[243,78,104],[70,186,255]];
  const ctx=canvas.getContext('2d'),image=ctx.createImageData(512,512);
  function draw(){
    const enabled=checks.reduce((a,c,i)=>a|(Number(c.checked)<<i),0);
    for(let k=0;k<cells.length;k+=4){
      const bits=cells[k+3]&enabled;
      if(bits){
        const tint=colors[bits&1?0:bits&2?1:2];
        for(let c=0;c<3;c++)image.data[k+c]=.55*tint[c]+.45*cells[k+c];
      }
      else for(let c=k;c<k+3;c++)image.data[c]=cells[c]*.55;
      image.data[k+3]=cells[k+3]?255:0;
    }
    ctx.putImageData(image,0,0);
  }
  const point=document.createElement('small');
  point.textContent='移动鼠标查看 UV 和可疑项';
  canvas.onpointermove=e=>{
    const x=Math.floor(512*e.offsetX/canvas.clientWidth),y=Math.floor(512*e.offsetY/canvas.clientHeight);
    const mask=cells[4*(y*512+x)+3];
    point.textContent='UV '+((x+.5)/512).toFixed(3)+' , '+(1-(y+.5)/512).toFixed(3)+'　'+
      (rules.filter((_,i)=>mask&(1<<i)).join(' / ')||(mask?'未见异常':'无覆盖'));
  };
  body.append(canvas,point);
  const checks=rules.map((text,i)=>{
    const label=document.createElement('label'),toggle=document.createElement('input');
    toggle.type='checkbox';toggle.checked=true;toggle.disabled=true;toggle.onchange=draw;
    const span=document.createElement('span');
    span.style.color='rgb('+colors[i]+')';
    label.className='audit-rule';label.append(toggle,span);body.append(label);
    return toggle;
  });
  return {
    consume(band,top){
      const offset=512*4/(side/512);
      auditMaterialBand(band,side,cells.subarray(top*offset,(top+bandRows)*offset),counts);
    },
    finish(){
      draw();
      checks.forEach((toggle,i)=>{
        toggle.disabled=false;
        toggle.nextSibling.textContent=rules[i]+'　'+counts[i].toLocaleString()+' 像素';
      });
      return '覆盖 '+counts[3].toLocaleString()+' 像素。非金属最亮分量在 30–240 之外、金属低于 150（sRGB），法线朝内或长度偏差超过 10% 时提示。混合边缘可能正常。';
    }
  };
}

export function reviewMaterial(doc,name,check){
  const {dialog,body,status,show}=recipeDialog((check?'PBR 检查':'材质球')+'　'+name,'关闭');
  dialog.querySelector('[type=button]').hidden=true;
  const view=document.createElement('div');
  view.className='material-review';
  const run=async side=>{
    task?.abort();
    task=new AbortController();
    const {signal}=task;
    view.replaceChildren();
    const target=check?audit(view,side):spheres(view);
    status.textContent='正在读取材质图层';
    try{
      await readStack(doc,name,side,signal,target.consume,n=>status.textContent='读取中 '+n+'%');
      if(!signal.aborted)status.textContent=target.finish();
    }catch(e){if(!signal.aborted)status.textContent=e.message;}
  };
  let task;
  if(check){
    const size=document.createElement('select');
    size.setAttribute('aria-label','检查精度');
    size.add(new Option('快速检查 512',512));size.add(new Option('完整检查 4K',4096));
    size.onchange=()=>run(+size.value);body.append(size);
  }
  body.append(view);
  dialog.addEventListener('close',()=>task?.abort());
  show(()=>true);run(512);
}
