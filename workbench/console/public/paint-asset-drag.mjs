// A resource drag carries its originating project and revision across editor instances.
export const assetDragType='application/x-arachne-asset';
const originType='application/x-arachne-asset-origin';
let current=null;
export function startAssetDrag(transfer,{id,projectId,revision}){
  current={id,projectId,revision};
  transfer.setData(assetDragType,id);
  transfer.setData(originType,JSON.stringify({projectId,revision}));
  transfer.effectAllowed='copy';
}
export const currentAssetDrag=()=>current;
export function endAssetDrag(){current=null;}
export const hasAssetDrag=transfer=>!!transfer?.types.includes(assetDragType);
export function readAssetDrag(transfer,doc){
  if(!hasAssetDrag(transfer)||!doc)return null;
  let origin;try{origin=JSON.parse(transfer.getData(originType));}catch{return null;}
  const id=transfer.getData(assetDragType);
  if(!origin||origin.projectId!==doc.id||origin.revision!==doc.revision||!Object.hasOwn(doc.paint.assets,id))return null;
  return {id,projectId:origin.projectId,revision:origin.revision};
}

// DataTransfer only exposes types during dragover. The drop handler still
// validates the payload, revision and exact hit before creating anything.
export function assetDropHint(host,signal,describe){
  const hint=document.createElement('output');
  hint.className='asset-drop-hint';hint.setAttribute('role','status');
  const clear=()=>{hint.remove();delete host.dataset.assetDrop;};
  host.addEventListener('dragover',event=>{
    const transfer=event.dataTransfer;
    const result=describe(event);
    if(!result){if(hint.isConnected)clear();return;}
    event.preventDefault();
    const {valid,message}=result;
    transfer.dropEffect=valid?'copy':'none';
    const mode=valid?'copy':'blocked';
    if(host.dataset.assetDrop!==mode)host.dataset.assetDrop=mode;
    if(hint.textContent!==message)hint.textContent=message;
    if(!hint.isConnected)host.append(hint);
  },{signal});
  host.addEventListener('dragleave',event=>{
    if(!host.contains(event.relatedTarget))clear();
  },{signal});
  for(const name of ['drop','dragend'])document.addEventListener(name,clear,{signal,capture:true});
  window.addEventListener('blur',clear,{signal});
  signal.addEventListener('abort',clear,{once:true});
}
