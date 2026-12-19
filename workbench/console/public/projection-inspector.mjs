// The overlay is transient. Only a successful bake writes a project asset.
export function installProjectionInspector(dialog,form){
  const {high,cage,spotRadius,spotGain}=form.elements;
  const section=form.querySelector('[data-diagnostics]'),shell=form.querySelector('[data-shell]');
  const scene=shell.querySelector('[data-scene]'),canvas=section.querySelector('canvas');
  const ctx=canvas.getContext('2d'),spots=[],side=canvas.width;
  let controller,image;
  function stop(){controller?.abort();controller=null;scene.replaceChildren();}
  function reset(){
    stop();shell.open=false;shell.hidden=!high.files.length||!cage.files.length;
    section.hidden=true;image=null;spots.length=0;
  }
  high.addEventListener('change',reset);cage.addEventListener('change',reset);
  dialog.addEventListener('close',reset);
  shell.ontoggle=async()=>{
    stop();
    if(!shell.open||shell.hidden)return;
    controller=new AbortController();
    const {signal}=controller,url=URL.createObjectURL(high.files[0]);
    try{
      const {previewModel}=await import('./plugin-model-preview.mjs');
      await previewModel(scene,url,signal,cage.files[0]);
    }catch(e){if(!signal.aborted)scene.textContent=e.message;}
    finally{URL.revokeObjectURL(url);}
  };
  function draw(){
    if(!image)return;
    ctx.putImageData(image,0,0);ctx.strokeStyle='#ffca66';
    for(const [x,y,r] of spots){
      ctx.beginPath();ctx.arc(x*side,y*side,r*side,0,2*Math.PI);ctx.stroke();
    }
    section.querySelector('[data-back]').disabled=section.querySelector('[data-clear]').disabled=!spots.length;
  }
  const busy=()=>form.querySelector('[type=submit]').disabled;
  canvas.onclick=e=>{
    if(busy()||!spotRadius.reportValidity()||!spotGain.reportValidity())return;
    if(spots.length>=128){form.querySelector('output').textContent='已达 128 处，请撤回部分修正';return;}
    const b=canvas.getBoundingClientRect();
    spots.push([(e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height,spotRadius.value/100,spotGain.value/100]
      .map(x=>Number(x.toFixed(5))));
    draw();
  };
  section.querySelector('[data-back]').onclick=()=>{if(!busy()){spots.pop();draw();}};
  section.querySelector('[data-clear]').onclick=()=>{if(!busy()){spots.length=0;draw();}};
  return {spots,reset,async show(src){
    if(!src)return;
    const img=new Image();img.src=src;await img.decode();
    // Max-priority reduction retains single-pixel misses even on a 4K bake.
    const row=document.createElement('canvas');row.width=img.width;row.height=64;
    const scan=row.getContext('2d',{willReadFrequently:true}),map=new Uint8Array(side*side);
    for(let y=0;y<img.height;y+=64){
      scan.drawImage(img,0,-y);
      const data=scan.getImageData(0,0,img.width,64).data;
      for(let j=0;j<Math.min(64,img.height-y);j++){
        const offset=Math.floor((y+j)*side/img.height)*side;
        for(let x=0;x<img.width;x++){
          const v=data[4*(j*img.width+x)],i=offset+Math.floor(x*side/img.width);
          if(v===80||!map[i])map[i]=v;
        }
      }
    }
    image=ctx.createImageData(side,side);
    map.forEach((v,i)=>image.data.set(v===80?[255,70,57,255]:v?[51,135,109,255]:[28,28,28,255],i*4));
    section.hidden=false;draw();
  }};
}
