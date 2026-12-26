import assert from 'node:assert/strict';
import sharp from 'sharp';
import {DataUtils} from 'three';
import path from 'node:path';

// Read the native 384×256 test frame independently of the matte extractor.
export async function idFrame(origin,job,cli){
  const labels=cli('render-ids','--job',job.id);
  const bytes=Buffer.from(await (await fetch(origin+job.outputUrl)).arrayBuffer());
  const width=384,height=256,step=8+width*36,start=bytes.length-step*height;
  const rows=Array.from({length:height},(_,y)=>{
    const offset=start+y*step;
    assert.equal(bytes.readUInt32LE(offset),y);
    const at=(x,slot)=>bytes.readFloatLE(offset+8+slot*width+x*4);
    return Array.from({length:width},(_,x)=>({
      object:at(x,26),material:at(x,10),
      alpha:Math.round(DataUtils.fromHalfFloat(bytes.readUInt16LE(offset+8+2*x))*65535)
    }));
  }).flat();
  const count=new Map();
  for(const p of rows)if(p.object&&p.alpha>0)count.set(p.object,(count.get(p.object)||0)+1);
  const top=Array.from(count).sort((a,b)=>b[1]-a[1])[0][0];
  return {labels,rows,top};
}

export async function checkMatte(origin,route,frame,layer,expected,kind){
  const table=frame.labels[kind+'s'];
  const id=Number(Object.keys(table).find(key=>table[key]===expected));
  assert.ok(id);
  const file=Buffer.from(await (await fetch(origin+route+'/paint/assets/'+layer.asset)).arrayBuffer());
  assert.equal(file[24],16);
  const data=await sharp(file).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  assert.equal(data.length,frame.rows.length*8);
  let partial=0,hits=0,excluded=0;
  for(const [i,p] of frame.rows.entries()){
    const alpha=data.readUInt16LE(i*8+6);
    assert.equal(alpha,p[kind]===id?p.alpha:0);
    if(alpha)hits++;
    if(alpha&&alpha<65535)partial++;
    if(!alpha&&p[kind]&&p[kind]!==id&&p.alpha)excluded++;
  }
  assert.ok(excluded>0);
  console.log('M-01 matte',kind,expected,{hits,partial,excluded});
  return {hits,partial};
}

export async function addMatte({page,layered,evidence,top,batch=false}){
  await page.reload();
  await page.locator('[data-area-mode=modeling]').click();
  await page.locator('.render-result-image[src="'+layered.renderUrl+'"]:visible').first().waitFor();
  await page.getByRole('button',{name:'置入画布或替换图像层'}).click();
  await page.getByRole('menuitem',{name:'按物体或材质着色'}).click();
  const dialog=page.getByRole('dialog',{name:'按渲染 ID 着色'});
  await dialog.locator('button.primary:enabled').waitFor();
  await dialog.getByRole('button',{name:'名称或 ID'}).click();
  await dialog.getByRole('option',{name:new RegExp('^#'+top+'\\s')}).click();
  if(batch){
    const add=dialog.getByRole('button',{name:'加入批量',exact:true});
    await add.click();
    await dialog.getByRole('button',{name:/移除 物体/}).click();
    assert.equal(await dialog.getByRole('listitem').count(),0);
    await add.click();
    await dialog.getByRole('button',{name:'通道',exact:true}).click();
    await dialog.getByRole('option',{name:'材质',exact:true}).click();
    await dialog.getByRole('button',{name:'名称或 ID'}).click();
    await dialog.getByRole('option',{name:/Porcelain$/}).click();
    await add.click();
    assert.equal(await dialog.getByRole('listitem').count(),2);
    await dialog.locator('.render-id-list input').last().fill('#22aa55');
    assert.equal(await dialog.locator('input[name=color]').inputValue(),'#22aa55');
  }
  await dialog.getByRole('checkbox').check();
  const label=batch?'render-id-batch':'render-id';
  await page.screenshot({path:path.join(evidence,label+'-dialog.png')});
  const ready=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
  await dialog.getByRole('button',{name:batch?'创建 2 个着色层':'创建着色层'}).click();
  const res=await ready;
  const result=await res.json();
  assert.ok(res.ok(),result.error);
  await page.locator('.document-image-stage:visible').waitFor();
  await page.screenshot({path:path.join(evidence,label+'-board.png')});
  return result;
}
