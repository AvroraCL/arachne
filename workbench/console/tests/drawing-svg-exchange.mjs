// Render the reference and the exported SVG in Chromium, independently of
// Three's importer. Compare premultiplied colours to the native PNG export.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {exportDrawingSVG} from '../public/drawing-svg-export.mjs';

const header='<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"';
const samples={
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
    // Chromium and the native rasterizer have different edge samplers.
    // Flat interiors, opacity and full-width gradients allow a tighter bound.
    const flat=['baseline','linear','transparency','wide','inkscape'].includes(name);
    for(const [label,metrics] of Object.entries({source:src,exported:svg})){
      assert.ok(metrics.error<(flat ? .8 : 1.5)&&metrics.bad<(flat ? .001 : .035),
        name+' '+label+' PNG mismatch '+JSON.stringify(metrics));
    }
    console.log(name,'source',src,'svg',svg);
    // Re-import the serialized file too, including gradient endpoints and
    // transformed holes. A browser may accept output our editor cannot read.
    const again=await planFor(name+'-roundtrip',exported);
    assert.equal(again.operations.length,plan.operations.length,name+' layer structure');
    if(name==='brush'||name==='tall'){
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
}
