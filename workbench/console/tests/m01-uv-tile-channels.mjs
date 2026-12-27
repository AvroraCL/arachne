// UV page previews must match one channel at a time. Reusing the primary
// material is different from reusing an override belonging only to 1001.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const endpoint=base+'/api/projects/'+project;
  const doc=await (await fetch(endpoint)).json();
  const art=Object.values(doc.paint.assets).find(a=>a.name.includes('M-01'));
  assert.equal(art.width,4096);
  const result=await fetch(endpoint+'/paint/commands',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,operations:[{op:'textureLayout',layout:{
      Porcelain:{size:512,tiles:[{number:1001,asset:art.id},{number:1012,maps:{
        alpha:{color:'#60a0ff'},roughness:{color:'#20ff40'}}}]}
    }}]})
  });
  if(!result.ok)throw Error((await result.text()).slice(0,220));
  await a.load(project);await a.key('Home');await a.key('Shift+z');
  const channel=async name=>{
    await a.editor.getByRole('button',{name:'图像通道',exact:true}).click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const sample=()=>a.editor.evaluate(node=>{
    const source=node.querySelector('canvas[aria-label="UV 画布"]'),overlay=node.querySelector('canvas.uv-lines');
    const box=source.getBoundingClientRect(),frame=overlay.getBoundingClientRect();
    const ratio=overlay.width/frame.width;
    const rgba=(c,x,y)=>Array.from(c.getContext('2d').getImageData(x,y,1,1).data);
    const read=(u,v)=>rgba(overlay,Math.floor((box.x-frame.x+u*box.width)*ratio),Math.floor((box.y-frame.y+v*box.height)*ratio));
    // CSS layout can differ by a subpixel from the physical canvas.
    // Compare averages over the same central half of the map.
    const mean=(c,x,y,w,h)=>{
      const probe=document.createElement('canvas');
      probe.width=probe.height=16;
      const g=probe.getContext('2d');
      g.drawImage(c,x,y,w,h,0,0,16,16);
      const values=g.getImageData(0,0,16,16).data,sum=[0,0,0];
      for(let i=0;i<values.length;i+=4)for(let j=0;j<3;j++)sum[j]+=values[i+j];
      return sum.map(n=>Math.round(n/256));
    };
    const base=mean(source,source.width*.25,source.height*.25,source.width*.5,source.height*.5);
    const second=mean(overlay,(box.x-frame.x+1.25*box.width)*ratio,(box.y-frame.y-.75*box.height)*ratio,
      box.width*.5*ratio,box.height*.5*ratio);
    return {base,second,width:source.width,opacity:Number(source.style.opacity),primary:read(.5,.5),other:read(1.5,-.5)};
  });
  await until(async()=>{const s=await sample();return s.width>1&&s.base[0]>0;},'共用底图');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const color=await sample();
  await channel('不透明度');
  await until(async()=>Math.abs((await sample()).other[0]-96)<=1,'切换不透明度');
  const alpha=await sample();
  await channel('粗糙度');
  await until(async()=>Math.abs((await sample()).other[0]-32)<=1,'切换粗糙度');
  const roughness=await sample();
  console.log('M-01 1001 + 1012',JSON.stringify({color,alpha,roughness}));
  assert.equal(color.opacity,0);
  assert.equal(color.primary[3],0);
  assert.ok(color.other[3]>0);
  assert.ok(color.base.every((v,i)=>Math.abs(color.second[i]-v)<=3));
  for(const [s,value] of [[alpha,96],[roughness,32]]){
    assert.ok(s.opacity>0);
    assert.equal(s.primary[3],0);
    assert.ok(s.other.slice(0,3).every(v=>Math.abs(v-value)<=1));
  }
  console.log('PASS M-01 independent transparent primary, inherited secondary and scalar channels');
});
