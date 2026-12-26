import {imageBatchSelection} from './image-layer-batch.mjs';
import {layerLockOwner} from './paint-layer-tree.mjs';

// The Rust selection plan collapses descendants under selected folders. A
// lock belongs to the folder only, so unlocking it restores each child's state.
export function selectedLayerLocks(layers,ids,documentId,submit){
  const {roots}=imageBatchSelection(layers,ids);
  const actions=[];
  for(const [field,label] of [['positionLocked','位置'],['locked','图层']]){
    const position=field==='positionLocked';
    const changes=[[],[]];
    let reason='';
    for(const layer of roots){
      const lock=layerLockOwner(layers,layer);
      const pin=position&&layerLockOwner(layers,layer,field);
      const blocked=lock&&(position||lock!==layer)?lock:pin&&pin!==layer?pin:null;
      if(blocked)reason||='请先解锁「'+blocked.name+'」';
      changes[layer[field]?0:1].push(layer.id);
    }
    // Mixed selections expose both directions. Only layers that actually
    // change are written, as a single undoable transaction.
    for(const set of [true,false]){
      const targets=changes[Number(set)];
      if(!targets.length)continue;
      const disabled=reason||(targets.length>128?'一次最多更改 128 个图层的锁定状态，可先成组':'');
      actions.push({label:(set?'锁定':'解锁')+label,icon:position?'move':set?'lock':'unlock',
        shortcut:targets.length+' 项',enabled:!disabled,
        title:disabled||'只更改所选图层或组，保留组内图层原有的锁定状态',
        run:()=>{
          if(disabled)throw Error(disabled);
          return submit(targets.map(layerId=>({op:'image',action:'updateLayer',documentId,layerId,patch:{[field]:set}})));
        }});
    }
  }
  return actions;
}
