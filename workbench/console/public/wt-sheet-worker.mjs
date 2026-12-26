import {originalBuffer,originalRegions} from './wt-glb-source.mjs';
import {sheetScene,sheetView,faceAspect,crossCheck} from './wt-sheet-plan.mjs';
import {makeSheets} from './wt-sheet-render.mjs';

// Separate worker and WASM state: changing a proof must not invalidate the
// assistant's pending mask, fitted chart or material-specific hardware ids.
let engine,scene,sheets,ratio;
async function load({id,model,slot,keep}){
  const [{buffer},wasm]=await Promise.all([originalBuffer(id,model),fetch('/chromove-dds.wasm')]);
  if(!wasm.ok)throw Error('无法读取战雷计算内核');
  engine=(await WebAssembly.instantiate(await wasm.arrayBuffer())).instance.exports;
  scene=sheetScene(engine,originalRegions(buffer),slot,keep);
}
self.onmessage=async({data})=>{
  const {file,settings}=data;
  let art;
  try{
    if(!scene)await load(data);
    art=await createImageBitmap(file);
    const aspect=faceAspect(art,settings.box);
    if(ratio!==aspect){
      sheets=[1,0,4].map(view=>sheetView(engine,scene,view,aspect));
      ratio=aspect;
    }
    const outputs=makeSheets(sheets,art,settings);
    const notes=crossCheck(outputs);
    const results=await Promise.all(outputs.map(async({layout,view,canvas})=>({
      layout,view,png:await canvas.convertToBlob()
    })));
    self.postMessage({results,notes});
  }catch(e){self.postMessage({error:e.message});}
  finally{art?.close();}
};
