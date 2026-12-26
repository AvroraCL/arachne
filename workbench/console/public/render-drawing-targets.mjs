import {layerLockOwner} from './paint-layer-tree.mjs';

// A text layer also has a raster asset. Replacing it would lose editable text.
export function canReplaceFrame(layer){
  return layer?.kind==='image'&&!!layer.asset&&!layer.text&&!layer.embedded&&!layer.writeChannel;
}

export function frameActions(doc,send){
  const documents=Object.entries(doc.paint.imageDocuments??{});
  return documents.map(([documentId,image],index)=>{
    const layers=image.layers.filter(canReplaceFrame).reverse();
    const children=[{label:'置入为新图层',icon:'plus',run:()=>send({documentId})}];
    const duplicate=documents.some(([id,item])=>id!==documentId&&item.name===image.name);
    const counts=new Map();
    for(const layer of layers)counts.set(layer.name,(counts.get(layer.name)||0)+1);
    if(layers.length)children.push(null);
    for(const layer of layers){
      const locked=!!layerLockOwner(image.layers,layer);
      const suffix=counts.get(layer.name)>1?'（从上数第 '+(image.layers.length-image.layers.indexOf(layer))+' 层）':'';
      children.push({label:'替换 '+layer.name+suffix,icon:'image',enabled:!locked,
        title:locked?'图层或上级组已锁定':'保留位置、变换和蒙版，需要相同宽高比',
        run:()=>send({documentId,layerId:layer.id})});
    }
    return {label:duplicate?image.name+'（画板 '+(index+1)+'）':image.name,icon:'image',shortcut:image.width+' × '+image.height,children};
  });
}
