import assert from 'node:assert/strict';
import sharp from 'sharp';
import {documentFrame} from '../public/image-document-size.mjs';
import {imagePlacement} from '../public/image-warp.mjs';
import {exportDrawingSVG} from '../public/drawing-svg-export.mjs';

const head='<svg xmlns="http://www.w3.org/2000/svg" width="620" height="270">';
const source=head+'<style>.code{font-family:"IBM Plex Mono";font-size:40px;fill:#1155bb}'+
  '.han{font-family:"Source Han Sans SC";font-size:40px;text-anchor:middle;color:#dd5511;fill:currentColor}</style>'+
  '<g id="markings" transform="translate(10 10)"><text class="code" x="10" y="50">M-01</text>'+
  '<rect x="10" y="70" width="580" height="2" fill="#00ffcc"/>'+
  '<text class="han" x="300" y="133">逐野号</text>'+
  '<text class="code" font-weight="700" text-anchor="end" x="590" y="222" opacity="0.75">RF &amp; 12</text>'+
  '</g></svg>';

function position(layer,doc,paint){
  const {width,height}=paint.assets[layer.asset];
  const [x,y]=imagePlacement(layer,paint.assets).toCanvas(layer.textBaseline.map((n,i)=>n/(i?height:width)));
  const [left,top,w,h]=documentFrame(doc);
  return [(x*4096-left)*doc.width/w,(y*4096-top)*doc.height/h];
}
function checkPositions(documentId,paint){
  const doc=paint.imageDocuments[documentId];
  const anchors=[[20,60],[310,143],[600,232]],layers=doc.layers.filter(l=>l.text);
  assert.equal(layers.length,3);
  layers.forEach((l,i)=>{
    const [x,y]=position(l,doc,paint);
    assert.ok(Math.hypot(x-anchors[i][0],y-anchors[i][1])<1e-5,'line '+i+' anchored at '+x+', '+y);
  });
  return layers;
}

// Font loading is restricted to the bundled workbench files. The test
// canvas builds its own reference without passing through the importer.
async function reference(page){
  const base64=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');
    canvas.width=620;canvas.height=270;
    const ctx=canvas.getContext('2d');
    for(const [text,x,y,font,weight,align,color,opacity] of [
      ['M-01',20,60,'IBM Plex Mono',400,'left','#1155bb',1],
      ['逐野号',310,143,'Source Han Sans SC',400,'center','#dd5511',1],
      ['RF & 12',600,232,'IBM Plex Mono',700,'right','#1155bb',.75]
    ]){
      const css=weight+' 40px "'+font+'"';
      if(!(await document.fonts.load(css,text)).length)throw Error('Missing bundled '+font);
      ctx.font=css;ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.fillStyle=color;ctx.globalAlpha=opacity;
      ctx.fillText(text,x,y);
    }
    ctx.globalAlpha=1;ctx.fillStyle='#00ffcc';ctx.fillRect(20,80,580,2);
    return canvas.toDataURL().split(',')[1];
  });
  return sharp(Buffer.from(base64,'base64')).ensureAlpha().raw().toBuffer();
}
function bounds(data,top,bottom){
  const result=[620,270,0,0];
  for(let y=top;y<bottom;y++)for(let x=0;x<620;x++){
    if(data[(y*620+x)*4+3]<80)continue;
    result[0]=Math.min(result[0],x);result[1]=Math.min(result[1],y);
    result[2]=Math.max(result[2],x);result[3]=Math.max(result[3],y);
  }
  assert.ok(result[0]<result[2]);
  return result;
}

export async function checkSvgText({page,api,origin,paintRoute,projectRoute}){
  const planFor=source=>page.evaluate(async source=>(await import('./drawing-svg.mjs')).svgPlan(source,'labels.svg'),source);
  const png=async(documentId,revision)=>{
    const result=await fetch(origin+paintRoute+'/image-export',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({documentId,revision})});
    assert.ok(result.ok,result.ok?'':await result.text());
    return sharp(Buffer.from(await result.arrayBuffer())).ensureAlpha().raw().toBuffer();
  };
  const prior=await api(projectRoute);
  const bad=await planFor(source.replace('RF &amp; 12','不'));
  const rejected=await fetch(origin+paintRoute+'/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:prior.revision,operations:bad.operations})});
  assert.ok(!rejected.ok);assert.match(await rejected.text(),/缺少字形/);
  const unchanged=await api(projectRoute);
  assert.equal(unchanged.revision,prior.revision);
  assert.deepEqual(unchanged.paint.assets,prior.paint.assets);
  assert.deepEqual(unchanged.paint.imageDocuments,prior.paint.imageDocuments);
  await assert.rejects(planFor(source.replaceAll('IBM Plex Mono','Unavailable Type 333')),/找不到匹配/);
  await assert.rejects(planFor(source.replace('M-01','<tspan>M-01</tspan>')),/转换为路径/);
  await assert.rejects(planFor(source.replace('translate(10 10)','skewX(20)')),/斜切/);
  await assert.rejects(planFor(head+'<defs><g id="label"><text>ABC</text></g>'+
    '<clipPath id="clip"><use href="#label"/></clipPath></defs>'+
    '<rect width="10" height="10" clip-path="url(#clip)"/></svg>'),/裁剪文字/);
  const forged=await planFor(source);
  forged.operations[0].steps.find(s=>s.kind==='text').patch.asset='external';
  const unsafe=await fetch(origin+paintRoute+'/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:prior.revision,operations:forged.operations})});
  assert.ok(!unsafe.ok);assert.match(await unsafe.text(),/仅支持新增/);
  await page.reload();
  await page.locator('[data-area-mode=drawing]:enabled').click({timeout:45000});
  const savedResponse=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST');
  await page.locator('.editor-area[data-editor=image]').first().locator('input[aria-label="选择图片作为新文档"]')
    .setInputFiles({name:'labels.svg',mimeType:'image/svg+xml',buffer:Buffer.from(source)});
  const reply=await savedResponse;
  assert.ok(reply.ok(),reply.ok()?'':(await reply.text()).slice(0,180));
  const saved=await api(projectRoute);
  const [documentId]=Object.entries(saved.paint.imageDocuments).find(([,d])=>d.name==='labels.svg');
  const doc=saved.paint.imageDocuments[documentId],layers=checkPositions(documentId,saved.paint);
  assert.deepEqual(doc.layers.map(l=>l.kind),['group','image','shape','image','image']);
  assert.deepEqual(layers.map(l=>l.text.align),['left','center','right']);
  assert.deepEqual(layers.map(l=>l.text.color),['#1155bb','#dd5511','#1155bb']);
  assert.deepEqual(layers.map(l=>l.text.content),['M-01','逐野号','RF & 12']);
  const panel=page.locator('.editor-area[data-editor=imageLayers]').first();
  await panel.getByRole('button',{name:layers[2].name,exact:true}).dblclick();
  const input=page.locator('textarea[aria-label="画布文字"]');
  await input.waitFor({state:'visible'});
  assert.equal(await input.inputValue(),'RF & 12');
  await input.press('Escape');
  const actual=await png(documentId,saved.revision),expected=await reference(page);
  for(const [a,b] of [[0,77],[86,170],[175,260]]){
    const ink=bounds(actual,a,b),ref=bounds(expected,a,b);
    console.log('SVG text ink',ink,'Chromium',ref);
    assert.ok(ink.every((n,i)=>Math.abs(n-ref[i])<=2));
  }
  const exported=exportDrawingSVG(doc,undefined,saved.paint);
  assert.equal(exported.match(/<text /g).length,3);
  const again=await planFor(exported);
  const imported=await api(paintRoute+'/commands',{revision:saved.revision,operations:again.operations});
  checkPositions(again.documentId,imported.paint);
  assert.ok((await png(again.documentId,imported.revision)).equals(actual),'SVG text retained across export and reimport');
  let edited=imported;
  for(const [i,content] of ['M-01-A','逐野号四足机器人','12'].entries()){
    ({document:edited}=await api(paintRoute+'/text',{revision:edited.revision,layerId:layers[i].id,documentId,
      patchStyle:true,text:{content,fontSize:48}},201));
    const changed=checkPositions(documentId,edited.paint);
    assert.equal(changed[i].text.content,content);
  }
  const tilted=await planFor(head+'<text transform="translate(233 177) rotate(-17) scale(1.5 .8)" '+
    'font-family="IBM Plex Mono" font-size="30pt" text-anchor="end" fill="#2a5281">M-01</text></svg>');
  const result=await api(paintRoute+'/commands',{revision:edited.revision,operations:tilted.operations});
  const board=result.paint.imageDocuments[tilted.documentId],label=board.layers[0];
  const [bx,by]=position(label,board,result.paint);
  assert.ok(Math.hypot(bx-233,by-177)<1e-5);
  assert.equal(label.text.fontSize,40);
  assert.ok(Math.abs(label.rotation+17)<1e-5);
  const {width,height}=result.paint.assets[label.asset],map=imagePlacement(label,result.paint.assets);
  const [,,fw,fh]=documentFrame(board);
  const [x,y]=map.toCanvas([0,0]);
  for(const [u,v,factor] of [[1/width,0,1.5],[0,1/height,.8]]){
    const [a,b]=map.toCanvas([u,v]);
    assert.ok(Math.abs(Math.hypot((a-x)*4096*board.width/fw,(b-y)*4096*board.height/fh)-factor)<1e-5);
  }
  console.log('PASS M-01 SVG native text, real CJK/Latin fonts, glyph rejection, editable baselines and round-trip');
}
