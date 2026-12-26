// Render the reference and the exported SVG in Chromium, independently of
// Three's importer. Compare premultiplied colours to the native PNG export.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {exportDrawingSVG} from '../public/drawing-svg-export.mjs';

const header='<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"';
const samples={
  styles:header+' width="240" height="100"><defs><style type="text/css"><![CDATA['+
    '/* Class list, descendant and child specificity, source order. */'+
    'rect {fill:#990000} .st0, .cls-1 {fill:red} .cls-1{fill:#345678}.order{fill:blue}'+
    'g > rect.st0{fill:#ee9900} svg #plate .mark {fill:#33bbbb} #big{fill:blue!important}'+
    '.edge{fill:none;stroke:#225599;stroke-width:6px;stroke-linecap:round}'+
    '.show{display:inline} .off{display:none}]]></style></defs>'+
    '<g id="plate"><rect class="st0" x="2" width="28" height="64" fill="pink"/>'+
    '<rect x="32" class="st0 mark" width="28" height="64" fill="#fff"/>'+
    '<rect x="62" class="cls-1" width="28" height="64"/>'+
    '<rect x="92" id="big" class="st0" width="28" height="64" style="fill:red"/>'+
    '<rect x="122" class="cls-1" style="fill:#7722ee!important" width="28" height="64"/>'+
    '<rect x="152" class="cls-1 show" display="none" width="28" height="64"/>'+
    '<rect x="182" class="off" width="28" height="64"/>'+
    '<path class="edge" d="M8 79 H228"/><rect class="order" x="212" width="24" height="64"/></g>'+
    '<style>.order{fill:#ab0077}.cls-1{fill:#116633} rect#big{fill:green} .cls-1{fill:#ff88ee!important;fill:#999999}</style></svg>',
  styleGradient:header+' width="240" height="125"><style>'+
    '.paint{fill:url(#ramp);clip-path:url("#cut")} .first{stop-color:#ff1144}'+
    'linearGradient stop.last{stop-color:#1111ff}.hole{clip-rule:evenodd}'+
    '.overlay { fill-opacity:50%; color:#008800;fill:currentColor }.fade{fill:inherit;fill-opacity:unset}'+
    '.dark{fill:initial;fill-opacity:initial}</style>'+
    '<defs><linearGradient id="ramp"><stop offset="0" class="first"/><stop offset="1" class="last"/></linearGradient>'+
    '<clipPath id="cut"><path class="hole" d="M0 0 H240 V125 H0Z M80 10 H132 V50 H80Z"/></clipPath></defs>'+
    '<rect class="paint" width="240" height="125"/><g class="overlay">'+
    '<rect class="fade" x="8" y="62" width="100" height="54" fill="#fff"/>'+
    '<rect class="dark" x="126" y="62" width="100" height="54"/></g></svg>',
  styleSprite:header+' width="198" height="100">'+
    '<style>.tile{fill:currentColor}.warm{color:#dd0022}.cold{color:#2244dd}.dim{opacity:50%}'+
    '.shift{transform:translateX(5px)}</style>'+
    '<symbol id="badge" viewBox="0 0 20 20"><rect class="tile" color="inherit" width="20" height="20"/></symbol>'+
    '<g class="shift"><use href="#badge" class="warm" x="6" width="85" height="85"/>'+
    '<use href="#badge" class="cold dim" x="99" width="85" height="85"/></g></svg>',
  clipRing:header+' width="270" height="150" viewBox="0 0 270 150">'+
    '<defs><clipPath id="die" clip-rule="evenodd"><path d="M10 8 H208 V100 H10 Z M40 30 H120 V80 H40 Z"/>'+
    '<circle cx="200" cy="87" r="30"/></clipPath><linearGradient id="ink"><stop stop-color="#ff0000"/>'+
    '<stop offset="1" stop-color="#0000ff"/></linearGradient></defs>'+
    '<g id="ticket" transform="translate(15 6) rotate(3)" clip-path="url(#die)">'+
    '<rect width="240" height="140" fill="url(#ink)"/><path stroke-linecap="round" fill="none" '+
    'stroke="#22dd00" stroke-width="6" d="M0 45 C111 10 112 100 238 68"/></g></svg>',
  clipInstances:header+' width="160" height="240" viewBox="-10 0 120 180">'+
    '<defs><rect id="stamp" width="61" height="52"/><clipPath id="pattern" transform="translate(4 6)">'+
    '<use href="#stamp" x="2" y="12"/><use href="#stamp" x="28" y="48"/></clipPath></defs>'+
    '<g style="clip-path:url(#pattern)" transform="translate(4 23) rotate(-4)">'+
    '<rect width="120" height="150" fill="#1111dd"/><circle cx="36" cy="58" r="46" fill="#dd5511"/></g></svg>',
  clipObject:header+' width="300" height="156">'+
    '<defs><clipPath id="a" clipPathUnits="objectBoundingBox"><ellipse cx=".48" cy=".5" rx=".37" ry=".49"/></clipPath></defs>'+
    '<rect x="12" y="21" width="220" height="85" transform="translate(22 2) rotate(8)" fill="#782211" clip-path="url(#a)"/></svg>',
  clipNested:header+' width="160" height="160">'+
    '<clipPath id="cap"><circle cx="65" cy="70" r="55"/></clipPath>'+
    '<defs><clipPath id="bar"><rect x="52" y="0" width="33" height="160"/></clipPath></defs>'+
    '<g clip-path="url(#cap)"><rect clip-path="url(#bar)" width="160" height="160" fill="#eecf44"/></g></svg>',
  sprite:header+' width="320" height="180">'+
    '<symbol id="beam" viewBox="-5 -10 60 40" preserveAspectRatio="xMaxYMid slice">'+
    '<rect x="-7" y="-8" width="100%" height="28" fill="currentColor"/><path d="M3 3 H32 V14 H3 Z"/></symbol>'+
    '<use href="#beam" x="8" y="24" width="118" height="68" color="#cc2200" fill="#ffdd00"/>'+
    '<use href="#beam" transform="rotate(-8 218 96)" x="149" y="40" width="134" height="94" color="#003399" fill="#44bbdd"/></svg>',
  symbols:header+' width="250" height="170"><defs>'+
    '<symbol id="cell" viewBox="0 0 20 20" preserveAspectRatio="none"><rect width="18" height="20"/></symbol>'+
    '<symbol id="rack" viewBox="0 0 80 50"><use href="#cell" x="10%" y="5" width="20" height="40"/>'+
    '<use href="#cell" x="45" y="10" width="26" height="31" fill="#334499"/></symbol></defs>'+
    '<use href="#rack" x="25" y="15" width="180" height="126" fill="#ff6600"/></svg>',
  instances:header+' width="280" height="140" xmlns:xlink="http://www.w3.org/1999/xlink">'+
    '<defs><path id="lozenge" d="M0 12 L10 0 H53 L63 12 53 24 H10 Z"/>'+
    '<g id="badge"><use href="#lozenge"/><use x="10" y="34" xlink:href="#lozenge" opacity=".5"/></g></defs>'+
    '<use href="#badge" x="20" y="21" fill="#dd3311"/>'+
    '<use xlink:href="#badge" transform="translate(190 20) rotate(20)" fill="#0033ff"/></svg>',
  baseline:header+' width="280" height="170" viewBox="0 0 140 85">'+
    '<g id="rows"><rect fill="red" width="60" height="30"/><rect x="24" fill="blue" opacity="0.5" width="64" height="30"/></g>'+
    '<defs><linearGradient id="grad"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>'+
    '<rect y="40" width="140" height="45" fill="url(#grad)"/></svg>',
  linear:header+' width="240" height="120"><defs color-interpolation="linearRGB">'+
    '<linearGradient id="linear"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>'+
    '<rect width="240" height="120" fill="url(#linear)"/></svg>',
  transparency:header+' width="160" height="100"><rect width="120" height="100" fill="red" opacity=".6"/>'+
    '<g opacity=".5"><rect x="30" y="12" width="70" height="45" fill="blue"/>'+
    '<rect x="40" y="30" width="90" height="43" fill="green"/></g></svg>',
  shear:header+' width="280" height="150" viewBox="0 0 280 150">'+
    '<g id="affine" transform="matrix(-1.8 .3 .6 1.2 210 4)"><path stroke-linejoin="round" '+
    'fill="#ff8800" stroke="#116622" stroke-width="7" d="M8 9 H92 V88 H8 Z"/></g></svg>',
  brush:header+' width="360" height="180" viewBox="0 0 240 150" preserveAspectRatio="none">'+
    '<defs><linearGradient id="sunset"><stop stop-color="#ff6600"/><stop offset="1" stop-color="#2222ff"/></linearGradient></defs>'+
    '<g transform="matrix(-1.6 .3 .4 1.1 180 8)"><path stroke-linejoin="round" '+
    'fill="url(#sunset)" stroke="#222222" stroke-width="4" d="M8 9 H92 V88 H8 Z"/></g></svg>',
  wide:header+' width="320" height="180" viewBox="10 15 100 100" preserveAspectRatio="xMaxYMin meet">'+
    '<g id="panels" transform="translate(10 15)"><g opacity=".65" inkscape:label="两块板">'+
    '<rect x="15" y="15" width="65" height="60" fill="#1166dd"/><rect x="20" y="35" width="74" height="30" fill="#ff7433"/>'+
    '</g></g></svg>',
  tall:header+' width="150" height="300" viewBox="-5 -10 150 150" preserveAspectRatio="none">'+
    '<g id="face" transform="translate(10 13) rotate(16 35 35)">'+
    '<path fill="#f63266" fill-rule="evenodd" d="M4 4 H88 V92 H4 Z M22 30 C22 17 62 17 62 30 V58 H22 Z"/></g></svg>',
  slice:header+' width="140" height="260" viewBox="0 0 100 100" preserveAspectRatio="xMaxYMid slice">'+
    '<rect x="21" y="5" width="50" height="54" fill="#0174bb"/><circle cx="65" cy="65" r="12" fill="#9708e5"/></svg>',
  lines:header+' width="240" height="120" viewBox="0 0 240 120">'+
    '<g id="lines" transform="translate(5 8) scale(2.1 1)"><path stroke-linejoin="round" fill="none" stroke="#116622" stroke-width="7" d="M8 9 H92 V88 H8 Z"/></g></svg>',
  inkscape:header+' width="180" height="90" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd">'+
    '<sodipodi:namedview id="namedview1"/><metadata><title>Metadata</title></metadata>'+
    '<g inkscape:groupmode="layer" inkscape:label="印刷稿"><rect width="80" height="50" style="fill:#558800;stroke-dasharray:none"/></g></svg>'
};

async function render(page,text){
  const url=await page.evaluate(async source=>{
    const image=new Image(),blob=URL.createObjectURL(new Blob([source],{type:'image/svg+xml'}));
    try{
      image.src=blob;await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
      canvas.getContext('2d').drawImage(image,0,0);
      return canvas.toDataURL().split(',')[1];
    }finally{URL.revokeObjectURL(blob);}
  },text);
  return Buffer.from(url,'base64');
}
async function pixels(input){
  return sharp(input).ensureAlpha().raw().toBuffer({resolveWithObject:true});
}
function difference({data:a,info},{data:b,info:other}){
  assert.deepEqual([info.width,info.height],[other.width,other.height]);
  let error=0,bad=0;
  for(let i=0;i<a.length;i+=4){
    let max=Math.abs(a[i+3]-b[i+3]);
    for(let j=i;j<i+3;j++)max=Math.max(max,Math.abs(a[j]*a[i+3]-b[j]*b[i+3])/255);
    error+=max;if(max>8)bad++;
  }
  return {error:error*4/a.length,bad:bad*4/a.length};
}

export async function checkSvgExchange({page,api,origin,paintRoute,projectRoute}){
  const planFor=(name,source)=>page.evaluate(async({name,source})=>
    (await import('./drawing-svg.mjs')).svgPlan(source,name+'.svg'),{name,source});
  let prior;
  async function exportPNG({documentId,operations}){
    const doc=await api(projectRoute);
    if(prior&&prior!==documentId)operations=[{op:'image',documentId:prior,action:'remove'},...operations];
    prior=documentId;
    const {revision}=await api(paintRoute+'/commands',{revision:doc.revision,operations});
    const response=await fetch(origin+paintRoute+'/image-export',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({revision,documentId})});
    assert.equal(response.status,200,response.ok?'':await response.text());
    return pixels(Buffer.from(await response.arrayBuffer()));
  }
  for(const [name,source] of Object.entries(samples)){
    const plan=await planFor(name,source);
    const actual=await exportPNG(plan);
    const image=(await api(projectRoute)).paint.imageDocuments[plan.documentId];
    const exported=exportDrawingSVG(image);
    if(name==='styles'){
      assert.deepEqual(image.layers.filter(l=>l.shape).map(l=>l.shape.fill),
        ['#ee9900','#33bbbb','#ff88ee','#0000ff','#7722ee','#ff88ee',null,'#ab0077']);
      assert.equal(image.layers.find(l=>l.shape?.stroke)?.shape.stroke,'#225599');
    }
    if(name==='styleGradient'){
      assert.equal(image.layers.filter(l=>l.maskEnabled).length,1);
      assert.equal(image.layers.find(l=>l.shape?.fillEnd)?.shape.fillEnd,'#1111ff');
    }
    if(name==='styleSprite'){
      assert.deepEqual(image.layers.filter(l=>l.shape).map(l=>l.shape.fill),['#dd0022','#2244dd']);
    }
    if(name==='sprite'){
      assert.deepEqual(image.layers.filter(l=>l.shape).map(l=>l.shape.fill),['#cc2200','#ffdd00','#003399','#44bbdd']);
      assert.equal(image.layers.filter(layer=>layer.maskEnabled).length,2);
    }
    if(name==='instances'){
      const copies=image.layers.filter(layer=>layer.kind==='shape');
      assert.deepEqual(copies.map(l=>l.shape.fill),['#dd3311','#dd3311','#0033ff','#0033ff']);
      assert.equal(new Set(copies.map(l=>l.id)).size,4);
      assert.equal(image.layers.filter(l=>l.kind==='group'&&l.name==='badge').length,2);
    }
    if(name==='wide'||name==='inkscape'){
      const label=name==='wide'?'两块板':'印刷稿';
      assert.ok(image.layers.some(l=>l.kind==='group'&&l.name===label));
      assert.match(exported,/inkscape:groupmode="layer"/);
    }
    if(name==='baseline'||name==='linear'){
      const ramp=image.layers.find(l=>l.shape?.fillEnd);
      assert.equal(ramp.shape.fillInterpolation,name==='baseline'?'sRGB':undefined);
      const index=(100*image.width+image.width/2)*4;
      assert.ok(Math.abs(actual.data[index]-(name==='baseline'?127:187))<2);
    }
    const reference=await pixels(await render(page,source));
    const roundTrip=await pixels(await render(page,exported));
    const src=difference(reference,actual),svg=difference(roundTrip,actual);
    const clipped=name.startsWith('clip');
    if(clipped){
      const groups=image.layers.filter(layer=>layer.kind==='group'&&layer.maskEnabled);
      assert.equal(groups.length,name==='clipNested'?2:1);
      assert.ok(groups.every(group=>group.maskStrokes?.[0]?.regions?.length));
      assert.ok(image.layers.filter(layer=>layer.shape).every(layer=>!layer.maskEnabled));
      assert.match(exported,/<clipPath /);
      if(name==='clipRing'){
        // Inherited even-odd silhouettes overlap as a hole in Chromium and
        // librsvg. The ordinary clipInstances case uses the union instead.
        for(const {data} of [actual,reference,roundTrip]){
          const alphas=[[92,66],[204,101],[74,34]].map(([x,y])=>data[(y*270+x)*4+3]);
          assert.deepEqual(alphas,[0,0,255]);
        }
      }
    }
    // Chromium and the native rasterizer have different edge samplers.
    // Flat interiors, opacity and full-width gradients allow a tighter bound.
    const flat=['baseline','linear','transparency','wide','inkscape'].includes(name);
    for(const [label,metrics] of Object.entries({source:src,exported:svg})){
      assert.ok(metrics.error<(flat ? .8 : clipped ? 2.4 : 1.5)&&metrics.bad<(flat ? .001 : .035),
        name+' '+label+' PNG mismatch '+JSON.stringify(metrics));
    }
    console.log(name,'source',src,'svg',svg);
    // Re-import the serialized file too, including gradient endpoints and
    // transformed holes. A browser may accept output our editor cannot read.
    const again=await planFor(name+'-roundtrip',exported);
    assert.equal(again.operations.length,plan.operations.length,name+' layer structure');
    if(name.startsWith('style')||name==='brush'||name==='tall'||clipped||name==='sprite'||name==='symbols'){
      const nested=await exportPNG(again);
      const metrics=difference(nested,actual);
      assert.ok(metrics.error<.55&&metrics.bad<.015,name+' SVG reimport '+JSON.stringify(metrics));
      console.log(name,'reimport',metrics);
    }
  }

  // Use the real M-01 markings image as a translucent source over black.
  // The same editable layer can switch back to the historical linear blend.
  const {paint}=await api(projectRoute);
  const asset=paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
  const placed=await planFor('markings',header+' width="512" height="256"><rect width="512" height="256" fill="black"/></svg>');
  const image={op:'image',documentId:placed.documentId,layerId:'markings'};
  placed.operations.push({...image,action:'addLayer',kind:'image',patch:{
    asset,name:'M-01 丝印',scale:1,x:492/4096,y:3880/4096,opacity:.5,blendSpace:'srgb'}});
  const encoded=await exportPNG(placed);
  const linear=await exportPNG({documentId:placed.documentId,operations:[
    {...image,action:'updateLayer',patch:{blendSpace:'linear'}}
  ]});
  const maxRed=({data})=>data.reduce((m,v,i)=>i%4===0?Math.max(m,v):m,0);
  assert.ok(Math.abs(maxRed(encoded)-128)<=1);
  assert.ok(Math.abs(maxRed(linear)-188)<=1);
  const marked=await api(paintRoute+'/image-vector',{action:'svg',documentId:prior});
  const imported=await api(paintRoute+'/image-vector',{action:'import',name:'M-01.svg',svg:marked.svg,revision:marked.revision});
  const round=await api(projectRoute);
  assert.equal(round.paint.imageDocuments[imported.documentId].layers.find(l=>l.kind==='image').asset,asset);
  const response=await fetch(origin+paintRoute+'/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:round.revision,documentId:imported.documentId})});
  assert.ok(response.ok,response.ok?'':await response.text());
  const diff=difference(linear,await pixels(Buffer.from(await response.arrayBuffer())));
  console.log('M-01 markings original PNG reimport',diff);
  assert.ok(diff.error<.05&&diff.bad<.001);
  await api(paintRoute+'/commands',{revision:round.revision,operations:[{op:'image',documentId:imported.documentId,action:'remove'}]});
}

export async function checkSvgBatch({page,api,origin,paintRoute,projectRoute,imageLayers}){
  const source=header+' width="256" height="192">'+
    '<symbol id="tile" viewBox="0 0 20 20"><rect width="20" height="20" fill="currentColor"/></symbol>'+
    Array.from({length:48},(_,i)=>'<use href="#tile" x="'+(4+i%8*32)+'" y="'+(4+Math.floor(i/8)*32)+
      '" width="24" height="24" color="#ee4411"/>').join('')+'</svg>';
  const [batch]=await page.evaluate(async source=>
    (await import('./drawing-svg.mjs')).svgPlan(source,'tiles.svg').operations,source);
  assert.equal(batch.action,'importSvg');
  assert.equal(batch.steps.length,145);
  const prior=await api(projectRoute);
  async function reject(operations,reason){
    const result=await fetch(origin+paintRoute+'/commands',{method:'POST',headers:{Origin:origin,
      'Content-Type':'application/json'},body:JSON.stringify({revision:prior.revision,operations})});
    assert.ok(!result.ok,'应拒绝不合法的批量图层操作');
    assert.match(await result.text(),reason);
  }
  await reject(batch.steps,/128/);
  const injected=structuredClone(batch);
  injected.steps[1].action='remove';
  await reject([injected],/SVG/);
  const shape=batch.steps.find(s=>s.kind==='shape');
  const tooMany=Array.from({length:imageLayers+1},(_,i)=>({...shape,layerId:'tile-'+i,parentId:null,index:i}));
  await reject([{...batch,steps:[batch.steps[0],...tooMany]}],/容量/);
  const broken=structuredClone(batch);
  broken.steps.at(-1).regions=[{bad:true}];
  await reject([broken],/无效|蒙版|区域|图层|参数/);
  const checked=await api(projectRoute);
  assert.equal(checked.revision,prior.revision);
  assert.deepEqual(checked.paint.imageDocuments,prior.paint.imageDocuments);
  assert.deepEqual(checked.paint.assets,prior.paint.assets);

  // The PNG comparison suite used the API. Open the saved state before
  // exercising the actual toolbar upload and workspace-independent history.
  await page.reload();
  await page.locator('[data-area-mode=drawing]:enabled').click({timeout:45000});
  const changed=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST');
  await page.locator('.editor-area[data-editor=image]').first().locator('input[aria-label="选择图片作为新文档"]')
    .setInputFiles({name:'tiles.svg',mimeType:'image/svg+xml',buffer:Buffer.from(source)});
  const reply=await changed;
  assert.ok(reply.ok(),reply.ok()?'':(await reply.text()).slice(0,400));
  const saved=await api(projectRoute);
  assert.equal(saved.revision,prior.revision+1);
  const [id,doc]=Object.entries(saved.paint.imageDocuments).find(([,doc])=>doc.name==='tiles.svg');
  assert.equal(doc.layers.length,96);
  assert.equal(doc.layers.filter(l=>l.kind==='shape'&&l.shape.fill==='#ee4411').length,48);
  assert.equal(doc.layers.filter(l=>l.kind==='group'&&l.maskEnabled).length,48);
  await page.locator('[data-area-mode=modeling]').click();
  await page.locator('#project-history-button').click();
  const current=page.locator('#history-dialog [aria-current=step]');
  await current.waitFor();
  assert.match(await current.textContent(),/tiles\.svg/);
  await page.keyboard.press('Escape');
  const undo=await api(paintRoute+'/undo',{revision:saved.revision});
  assert.deepEqual(undo.paint.imageDocuments,prior.paint.imageDocuments);
  const redo=await api(paintRoute+'/redo',{revision:undo.revision});
  assert.deepEqual(redo.paint.imageDocuments[id],doc);
  assert.deepEqual(redo.paint.assets,prior.paint.assets);
  console.log('PASS M-01 SVG sprite batch, 145 steps, 96 layers, single undo and redo across workspaces');
}

export async function checkSvgBitmaps({page,api,origin,paintRoute,projectRoute}){
  const data=Buffer.alloc(48*24*4);
  for(let i=0;i<data.length;i+=4){
    const x=(i/4)%48,y=Math.floor(i/192);
    data.set([12+x*5,24+y*9,211-x*3,128+y*5],i);
  }
  const png=await sharp(data,{raw:{width:48,height:24,channels:4}}).png().toBuffer();
  const uri='data:image/png;base64,'+png.toString('base64');
  const title='<text font-family="IBM Plex Mono" font-size="20" x="16" y="172">M-01</text>';
  const source='<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '+
    'width="640" height="360" viewBox="0 0 320 180">'+
    '<defs><image id="logo" width="65" height="70" xlink:href="'+uri+'" preserveAspectRatio="xMidYMin meet"/></defs>'+
    '<rect width="320" height="180" fill="#334477"/><g transform="translate(14 8)">'+
    '<use href="#logo"/><use x="120" y="50" href="#logo" opacity=".75"/>'+
    '<image id="free" href="'+uri+'" transform="translate(162 92) rotate(-12)" '+
    'x="15" y="10" width="80" height="60" opacity=".75" preserveAspectRatio="none"/>'+
    '<image id="crop" href="'+uri+'" x="10" y="66" width="75" height="48" preserveAspectRatio="xMaxYMid slice"/>'+
    '</g>'+title+'</svg>';
  const plan=source=>page.evaluate(async source=>(await import('./drawing-svg.mjs')).svgPlan(source,'mixed.svg'),source);
  const request=(name,body)=>fetch(origin+paintRoute+'/'+name,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const raster=async(documentId,revision)=>{
    const response=await request('image-export',{documentId,revision});
    assert.ok(response.ok,response.ok?'':await response.text());
    return pixels(Buffer.from(await response.arrayBuffer()));
  };
  const prior=await api(projectRoute);
  const external=[];
  const observe=r=>{if(!r.url().startsWith(origin)&&/^(file|https?):/.test(r.url()))external.push(r.url());};
  page.on('request',observe);
  for(const url of ['https://example.org/x.png','file:///tmp/test.png','data:image/svg+xml;base64,AA==','data:image/png;base64,Wg==']){
    await assert.rejects(plan(source.replace(uri,url)),/内嵌/);
  }
  await assert.rejects(plan(source.replace(uri+'"','https://example.org/a" href="'+uri+'"')),/内嵌/);
  await assert.rejects(plan(source.replace('rotate(-12)','skewX(25)')),/斜切/);
  page.off('request',observe);assert.deepEqual(external,[]);
  const parsed=await plan(source);
  assert.equal(parsed.operations.length,1);
  const [op]=parsed.operations;
  assert.equal(op.images.length,1);
  for(const damage of [
    op=>{op.images[0]=op.images[0].slice(0,-10);},
    op=>{op.steps.find(s=>s.kind==='image').patch.asset='foreign';},
    op=>{op.steps.find(s=>s.kind==='image').patch.png=1;}
  ]){
    const broken=structuredClone(op);damage(broken);
    const rejected=await request('commands',{revision:prior.revision,operations:[broken]});
    assert.ok(!rejected.ok);assert.match(await rejected.text(),/SVG|PNG/);
  }
  const intact=await api(projectRoute);
  assert.equal(intact.revision,prior.revision);
  assert.deepEqual(intact.paint.assets,prior.paint.assets);
  assert.deepEqual(intact.paint.imageDocuments,prior.paint.imageDocuments);

  await page.reload();
  await page.locator('[data-area-mode=drawing]:enabled').click({timeout:45000});
  const editor=page.locator('.editor-area[data-editor=image]').first();
  const changed=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST');
  await editor.locator('input[aria-label="选择图片作为新文档"]').setInputFiles({
    name:'mixed.svg',mimeType:'image/svg+xml',buffer:Buffer.from(source)});
  const reply=await changed;
  assert.ok(reply.ok(),reply.ok()?'':(await reply.text()).slice(0,300));
  const saved=await api(projectRoute);
  assert.equal(saved.revision,prior.revision+1);
  const [id,doc]=Object.entries(saved.paint.imageDocuments).find(([,v])=>v.name==='mixed.svg');
  const images=board=>board.layers.filter(l=>l.kind==='image'&&!l.text);
  assert.equal(images(doc).length,4);
  const assets=new Set(images(doc).map(l=>l.asset));
  assert.equal(assets.size,1);
  assert.equal(doc.layers.filter(l=>l.maskEnabled).length,1);
  assert.equal(doc.layers.filter(l=>l.text).length,1);
  const entry=saved.paint.assets[images(doc)[0].asset];
  assert.deepEqual([entry.width,entry.height],[48,24]);
  const actual=await raster(id,saved.revision);
  const controls=await pixels(await render(page,source.replace(title,'')));
  // Independent SVG rasterization cannot use non-embedded fonts. Exclude just
  // the title from this comparison. The text suite checks each glyph baseline.
  const compare=({data,info})=>({data:data.subarray(0,640*4*303),info});
  const metrics=difference(compare(actual),compare(controls));
  console.log('PNG in SVG, Chromium reference',metrics);
  assert.ok(metrics.error<1&&metrics.bad<.02);
  await editor.getByRole('button',{name:'图像导出选项'}).click();
  const saveSvg=page.getByRole('menuitem',{name:'矢量画板 SVG',exact:true});
  assert.match(await saveSvg.getAttribute('title'),/敏感像素/);
  const downloaded=page.waitForEvent('download');
  await saveSvg.click();
  const file=await downloaded;
  const exported=await readFile(await file.path(),'utf8');
  assert.ok(exported.includes(uri));
  assert.equal((exported.match(/<image /g)??[]).length,1);
  assert.equal((exported.match(/<use /g)??[]).length,4);
  assert.match(exported,/<text /);
  assert.match(exported,/<path /);
  const rasterSVG=await pixels(await render(page,exported));
  const out=difference(compare(actual),compare(rasterSVG));
  console.log('PNG in exported SVG, Chromium',out);
  assert.ok(out.error<1&&out.bad<.02);
  const one=await api(paintRoute+'/image-vector',{revision:saved.revision,action:'svg',documentId:id,layerIds:[images(doc)[2].id]});
  assert.equal((one.svg.match(/<image /g)??[]).length,1);
  assert.doesNotMatch(one.svg,/<text /);
  const undid=await api(paintRoute+'/undo',{revision:saved.revision});
  assert.deepEqual(undid.paint.imageDocuments,prior.paint.imageDocuments);
  assert.deepEqual(undid.paint.assets,prior.paint.assets);
  const redo=await api(paintRoute+'/redo',{revision:undid.revision});
  assert.deepEqual(redo.paint.imageDocuments[id],doc);
  const back=await plan(exported);
  const restored=await api(paintRoute+'/commands',{revision:redo.revision,operations:back.operations});
  const board=restored.paint.imageDocuments[back.documentId];
  const labels=d=>images(d).map(l=>[l.asset,l.name,l.opacity]);
  assert.deepEqual(labels(board),labels(doc));
  assert.equal(board.layers.length,doc.layers.length);
  assert.equal(board.layers.find(l=>l.text)?.text.content,'M-01');
  const roundtrip=difference(actual,await raster(back.documentId,restored.revision));
  console.log('PNG in SVG reimport',roundtrip);
  assert.ok(roundtrip.error<.02&&roundtrip.bad<.001);
  // Relative clips on an image use its viewport; a group's box includes
  // both the rotated child and vector artwork. Compare with a real browser.
  const box=header+' width="320" height="220"><defs><clipPath id="box" clipPathUnits="objectBoundingBox">'+
    '<rect x=".18" y=".25" width=".57" height=".65"/></clipPath></defs>'+
    '<image x="14" y="8" width="132" height="88" transform="rotate(10 50 30)" href="'+uri+'" clip-path="url(#box)"/>'+
    '<g transform="translate(15 120)" clip-path="url(#box)"><path d="M0 0H132V90H0Z" fill="#ab4400"/>'+
    '<image x="110" y="8" width="160" height="96" transform="rotate(-8 180 30)" href="'+uri+'"/></g></svg>';
  const boxed=await plan(box);
  // Chromium resolves percentages in object units against the outer viewport.
  // Retain Arachne's existing normalized percentage semantics and use the
  // portable decimal representation for independent browser comparison.
  const percent=await plan(box.replace('x=".18" y=".25" width=".57" height=".65"',
    'x="18%" y="25%" width="57%" height="65%"'));
  const regions=plan=>plan.operations[0].steps.filter(s=>s.action==='createMask').map(s=>s.regions);
  assert.deepEqual(regions(percent),regions(boxed));
  const limited=await api(paintRoute+'/commands',{revision:restored.revision,operations:boxed.operations});
  assert.equal(limited.paint.imageDocuments[boxed.documentId].layers.filter(l=>l.maskEnabled).length,2);
  const relative=difference(await raster(boxed.documentId,limited.revision),await pixels(await render(page,box)));
  console.log('PNG object boxes',relative);
  assert.ok(relative.error<1&&relative.bad<.02);

  // A standalone SVG has its own viewport. Placed in the larger M-01
  // board it must retain the same hard crop, including through more edits.
  const window=header+' width="96" height="96" viewBox="0 0 200 100" preserveAspectRatio="xMaxYMid slice">'+
    '<image width="200" height="100" href="'+uri+'"/>'+
    '<rect width="200" height="6" fill="#ff1133"/></svg>';
  const dest='larger_board';
  const canvas=await api(paintRoute+'/commands',{revision:limited.revision,operations:[
    {op:'image',action:'create',documentId:dest,patch:{width:320,height:180,name:'置入范围'}}]});
  const imported=await api(paintRoute+'/image-vector',{action:'import',documentId:dest,name:'placed.svg',
    svg:window,revision:canvas.revision});
  const state=await api(projectRoute),crop=state.paint.imageDocuments[dest].layers[0];
  assert.equal(crop.kind,'group');assert.equal(crop.maskEnabled,true);
  const placed=await raster(dest,imported.revision);
  const target=await pixels(await sharp(await render(page,window)).extend({
    left:112,right:112,top:42,bottom:42,background:'#00000000'}).png().toBuffer());
  const placedDiff=difference(placed,target);
  console.log('PNG placed outer crop',placedDiff);
  assert.ok(placedDiff.error<1&&placedDiff.bad<.02);
  const alpha=(pixels,x,y)=>pixels.data[4*(320*y+x)+3];
  assert.equal(alpha(placed,65,90),0);
  const removed=await api(paintRoute+'/commands',{revision:imported.revision,operations:[{
    op:'image',action:'updateLayer',documentId:dest,layerId:crop.id,patch:{maskEnabled:false}}]});
  assert.ok(alpha(await raster(dest,removed.revision),65,90)>100);
  console.log('PASS M-01 image, shape, editable text, reuse, meet, slice, asymmetric scaling, alpha and atomic recovery');
}
