import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {imageDocumentOperation} from '../public/image-documents.mjs';
import {imageExportInput,imageNativeRegionInput} from '../paint.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
const point=(x,y)=>[.5+x/4096,.5+y/4096];
function sheet(){
  const paint={layers:[],assets:{}};
  const edit=op=>imageDocumentOperation(paint,{op:'image',documentId:'test',...op});
  edit({action:'create',patch:{width:128,height:128}});
  edit({action:'addLayer',kind:'pixel',layerId:'ink'});
  function dab(x,y,color,params={}){
    edit({action:'stroke',target:'pixels',layerId:'ink',stroke:{uv:true,stamps:[point(x,y)],radius:5/4096,
      opacity:1,hardness:1,flow:1,spacing:.18,color,erase:false,...params}});
  }
  async function render(){
    const config=await imageExportInput({paint:structuredClone(paint),revision:1},{documentId:'test',revision:1},{});
    const png=execFileSync(paintToolsExecutable(),['image-export'],{input:JSON.stringify(config)});
    const data=await sharp(png).ensureAlpha().raw().toBuffer();
    return (x,y)=>data.toString('hex',((y+64)*128+x+64)*4,((y+64)*128+x+65)*4);
  }
  return {dab,render};
}
test('paint blends and symmetry survive export without connecting mirrored strokes',async()=>{
  const {dab,render}=sheet();
  dab(20,12,'#0000ff',{symmetry:{mode:'dual',count:4,center:[.5,.5]}});
  dab(20,12,'#ff0000',{brushBlend:'multiply'});
  dab(-20,-12,'#ff0000',{brushBlend:'screen'});
  dab(40,0,'#00ff00',{symmetry:{mode:'radial',count:4,center:[.5,.5]}});
  const p=await render();
  assert.deepEqual([[20,12],[-20,-12],[-20,12],[20,-12],[0,0],[0,40],[0,-40]].map(x=>p(...x)),
    ['000000ff','ff00ffff','0000ffff','0000ffff','00000000','00ff00ff','00ff00ff']);
});
test('clone rotates and scales around its sampled point',async()=>{
  const {dab,render}=sheet();
  dab(-20,0,'#ff0000');
  dab(20,0,'#000000',{radius:28/4096,clone:{offset:[-48/4096,0],transform:[...point(-28,0),2,90]}});
  const p=await render();
  assert.equal(p(20,16),'ff0000ff');
  assert.equal(p(28,0),'00000000');
});
