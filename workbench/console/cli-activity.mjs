// A follow target is a hint about an already committed revision, never a
// replayable command. Keep strokes, document contents and local paths off SSE.
const partNames={translate:'移动零件',rotate:'旋转零件',material:'修改零件材质'};
const meshNames={knife:'切刀',extrude:'挤出',bevel:'倒角',loopCut:'环切',weld:'焊接',
  assignMaterial:'指定材质',duplicateObjects:'复制物体',deleteObjects:'删除物体',
  dissolveEdges:'融并边',dissolveVertices:'融并顶点',uvAtlas:'调整 UV'};

export function cliActivity(kind,input,result,primary){
  const revision=result?.document?.revision??result?.revision;
  if(!Number.isSafeInteger(revision)||revision<=input.revision||input.preview||input.history)return;
  if(kind==='composition')return {revision,area:'animation',label:'编排三维镜头'};
  if(kind==='undo'||kind==='redo')
    return {revision,area:'history',label:(kind==='undo'?'撤销':'重做')+' '+(input.steps??1)+' 步'};
  if(kind==='part'||kind==='mesh'){
    if(input.action==='list')return;
    const sel=result.meshSelection,op=input.operation;
    const nodes=kind==='part'?result.nodeIds:sel?.nodes??(sel?.node!=null?[sel.node]:op?.nodes??[op?.node]);
    const label=kind==='part'?partNames[input.action]??'编辑零件':meshNames[op?.type]??'编辑网格';
    const ids=Array.isArray(nodes)?nodes.filter(i=>Number.isSafeInteger(i)&&i>=0):[];
    return {revision,area:'modeling',label,nodes:ids.slice(0,512),count:ids.length};
  }
  const image=input.operations?.at(-1);
  if(kind==='commands'&&['animation','animationPatch'].includes(image?.op))return {revision,area:'animation',label:'编辑关键帧'};
  if(kind==='commands'&&image?.op==='image'&&image.action==='stroke')
    return {revision,area:'drawing',label:'绘制笔触',documentId:image.documentId,layerId:image.layerId};
  const documentId=input.documentId??input.imageLayer?.documentId;
  if(documentId)return {revision,area:'drawing',label:kind==='text'?'编辑文字':'导入图像',
    documentId,layerId:result.layerId??input.layerId??input.imageLayer?.layerId};
  const target={revision,area:'material',slot:input.textureSet??input.textureSlots?.[0]??primary};
  if(kind==='commands'){
    const last=result.studio?input.operations?.findLast(item=>['textureSet','fittedText'].includes(item.op))??input.operations?.at(-1):input.operations?.at(-1);
    const op=last?.op==='textureSet'?last.edit:last;
    const layers=(last?.replace?result.updatedLayers:result.createdLayers)??[],layer=layers.at(-1);
    if(!last)return;
    const slot=last.op==='textureSet'?last.name:last.slot??primary;
    const label=last.replace?'更新图层':layers.length>1?'绘制 '+layers.length+' 层':op?.op==='updateMark'?'调整标识':'绘制图层';
    return {...target,slot,label,layerId:layer?.id??op?.id,layer:layer?.name};
  }
  if(kind==='text')return {...target,label:'编辑文字',layerId:result.layerId??input.layerId};
  if(kind==='asset'){
    if(!input.placement&&!input.maskLayerId)return {revision,area:'asset',label:'导入素材'};
    const stack=target.slot===primary?result.document?.paint:result.document?.paint?.textureSets?.[target.slot];
    const placed=input.placement&&stack?.layers?.findLast(item=>item.image===result.asset?.id);
    return {...target,label:input.placement?'放置贴花':'导入蒙版',layerId:placed?.id??input.maskLayerId};
  }
}
