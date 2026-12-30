import {cropDrawing} from './drawing-crop.mjs';
import {copyDrawingMask,copiedDrawingMask,pastedDrawingMask,maskDropTarget} from './drawing-mask-transfer.mjs';
import {nativeSelectionStack,rememberSelectionAlpha,savedSelectionMask,savedSelectionStack,selectionMask} from './drawing-selection-mask.mjs';
import {chooseMaskBitmap,exportMaskBitmap} from './drawing-bitmap-mask.mjs';
import {quickMask} from './drawing-quick-mask.mjs';
import {drawingSampler} from './drawing-sampler.mjs';
import {drawingShortcuts} from './drawing-shortcuts.mjs';
import {installDrawingToolbar} from './drawing-toolbar.mjs';
import {selectedLayerLocks} from './image-lock-actions.mjs';
import {layerColors,layerDisplay} from './image-layer-display.mjs';
import {layerRail} from './property-rail.mjs';
import {brushPalette} from './brush-palette.mjs';
import {createNativeDetail} from './image-native-detail.mjs';
import {imageCopyPlan} from './image-layer-copy.mjs';
import {bindGesture,recordedGesture} from './ui-gesture.mjs';
import {createLevelsControl} from './image-levels.mjs';
import {createToneBand,toneStops} from './image-blend-range.mjs';
import {drawingToolKey} from './paint-preferences.mjs';
import {setShortcutHints} from './area-chrome.mjs';
import {createChannelPanel} from './image-rgba.mjs';
import {createBrushTiles} from './image-brush-tile.mjs';
import {menuShortcut} from './menu-shortcut.mjs';
import {brushGridScale,documentClip,documentFrame,editingSide,imageViewGeometry,previewDimensions} from './image-document-size.mjs';
import {hasWideGamut,setWorkingSwatch} from './image-display-rgb.mjs';
import {chooseOutputProfile,chooseExrCopy} from './image-profile-dialog.mjs';
import {editDocumentSize} from './image-size-dialog.mjs';
import {textEffects,imageStyleKinds,outlinePositions,hasImageStyle} from './image-text-style.mjs';
import {createImageEdgeTool} from './image-edge-tool.mjs';
import {createDrawingPenTool} from './drawing-vector-tool.mjs';
import {createImageCanvasText} from './image-canvas-text.mjs';
import {createImageUVGuide} from './image-uv-guide.mjs';
import {createImageRulers} from './image-rulers.mjs';
import {canvasCoordinates,canvasPoint,orientImageCanvas} from './image-canvas-coordinates.mjs';
import {clipboardImageLimit,copyImagePixels,copiedImage,imageCopyPending,onImageClipboardChange,imageClipboardPlacement,imageClipboardPaste} from './image-clipboard.mjs';
import {compositionKey,editingField} from './text-input.mjs';
import {booleanActions,booleanPlan,fillableShape} from './drawing-vector.mjs';
import {downloadDrawingSVG} from './drawing-svg-export.mjs';
import {layeredFileTypes,layeredFormat,layeredChoices,layeredOutput,chooseLayeredCopy,chooseEmbeddedComposite,showLayeredWarnings} from './drawing-layered.mjs';
import {drawingImageTypes,isDrawingSVG,chooseOpenImageSpace,brushImageTypes,acceptsDrawingImage,prepareDrawingImage} from './drawing-image-import.mjs';
import {headerControls,chromeButton,chromeMenu,createContextActions} from './area-chrome.mjs';
import {surfaceControls,selectionControls} from './area-paint-controls.mjs';
import {createSurfaceTools} from './paint-tools.mjs';
import {createLiveView} from './paint-live-view.mjs';
import {imageCompositionSpace,isGraySpace} from './image-color-spaces.mjs';
import {drawingLinks} from './drawing-links.mjs';
import {canPaintAbove,imageColorSpaces,hasImageLayerMask,imageDocumentLimit,imageClippingBase,surfaceToImageCommand,fullBlendRange} from './image-documents.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {workspaceIcons,optionIcons} from './workspace-icons.mjs';
import {layerChildren,layerIsVisible,layerLockOwner,layerParent,layerTreeOrder,layerTreeRows} from './paint-layer-tree.mjs';
import {followingClips,imageGroupBlend,imageLayerInsertion} from './image-layer-tree.mjs';
import {imageCombineLabels,planImageCombine} from './image-layer-combine.mjs';
import {checkImageLayerDuplicate,imageBatchSelection,imageLayerLimit,imageLayerMoveStep,planImageLayerDelete,planImageLayerMove} from './image-layer-batch.mjs';
import {channelSpecs,paintChannels} from './paint-channels.mjs';
import {maskGray} from './paint-colors.mjs';
import {createBrushBinding} from './paint-brush-binding.mjs';
import {defaultBrushGraph,isBrushImage} from './paint-library.mjs';
import {brushImageFields,brushImageMaxSize} from './material-graph.mjs';
import {registerEditorCommands} from './editor-commands.mjs';
import {hasAssetDrag,readAssetDrag,assetDropHint} from './paint-asset-drag.mjs';
import {createSelectionActions} from './image-selection-actions.mjs';
import {createDocumentTabs} from './image-document-tabs.mjs';
import {showBoardOverview} from './image-board-overview.mjs';
import {showBoardExport} from './drawing-board-export.mjs';
import {createImageEditorSelection} from './image-editor-selection.mjs';
import {pauseImageThumbnail,updateImageThumbnail} from './image-layer-thumbnails.mjs';
import {createImageGradientTool} from './image-gradient-tool.mjs';
import {createImageFillTool} from './image-fill-tool.mjs';
import {createImageCloneTool} from './image-clone-tool.mjs';
import {isMoveSelection,moveSource} from './image-move-preview.mjs';
import {canvasDragPan,canvasWheelFactor,fitCanvasScale,fitOrientedCanvasRegion,mapLayoutPoints,planClipboardEdit,planImageFill,processImageMoveRun,selectionBrushMask,zoomCanvasPose} from './uv-selection-geometry.mjs';
import {imageLivePatchPlan,layoutDamage,savedLayerDamage} from './image-layout.mjs';
import {updateTextureUsage} from './texture-resources.mjs';
import {createImageMoveTool} from './image-move-tool.mjs';
import {createImageWarpTool} from './image-warp-tool.mjs';
import {createImageStrokeQueue} from './image-stroke-queue.mjs';
import {createStrokeDraftJournal,unavailableStrokeJournal} from './stroke-draft-journal.mjs';
import {createImageShapeTool} from './image-shape-tool.mjs';
import {imageShapeKinds,imageShapeSize,pathStrokeUnit} from './image-shapes.mjs';
import {uvShapePayload,maxUVFeather,isSelectionAsset} from './uv-selection-region.mjs';
import {imageAdjustments,newImageAdjustment,imageBlendGroups,imageAdjustmentBanks,imageAdjustmentRamp,validImageAdjustmentField} from './image-adjustments.mjs';
import {drawingNavigator} from './drawing-navigator.mjs';
import {drawingDock,drawingColors,drawingComps} from './drawing-panels.mjs';
import {createCurveEditor} from './image-curve-editor.mjs';
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
function button(text,action,label=text){const b=el('button','',text);b.type='button';b.onclick=action;b.setAttribute('aria-label',label);b.title=label;return b;}
function choice(label,items,value,change){const s=el('select');s.setAttribute('aria-label',label);for(const [id,name] of items)s.append(new Option(name,id));s.value=value;s.onchange=()=>change(s.value);return s;}
const selectionNames={rect:'矩形选区',ellipse:'椭圆选区',lasso:'套索',polygon:'多边形套索',wand:'魔棒',colorRange:'颜色范围'};
const imageDragTypes={layer:'application/x-arachne-image-layer',mask:'application/x-arachne-image-mask'};
const currentDocument=project=>{const documents=project.document?.paint.imageDocuments??{},id=project.imageContext?.documentId;return Object.hasOwn(documents,id)?documents[id]:null;};
const currentLayer=project=>currentDocument(project)?.layers.find(l=>l.id===project.imageContext?.layerId);
function editableImageLayer(project){
  const layer=currentLayer(project);
  if(!layer)return null;
  const {layers}=currentDocument(project);
  return {...layer,locked:!!layerLockOwner(layers,layer),visible:layerIsVisible(layers,layer)};
}
function imageInsertion(project){
  const image=currentDocument(project);
  return imageLayerInsertion(image?.layers??[],project.imageContext?.layerId);
}
function canInsertImage(project){
  const image=currentDocument(project);
  if(!image||image.layers.length>=imageLayerLimit)return false;
  const {parentId}=imageInsertion(project),parent=image.layers.find(item=>item.id===parentId);
  return !parent||!layerLockOwner(image.layers,parent);
}
function selectImage(project,patch,{reveal=false}={}){
  const selection={...project.imageContext,...patch};
  if(!Object.hasOwn(patch,'layerIds')&&(patch.documentId!==undefined&&patch.documentId!==project.imageContext?.documentId||
     patch.layerId!==undefined&&patch.layerId!==project.imageContext?.layerId||patch.target==='mask'))delete selection.layerIds;
  if(patch.documentId!==undefined&&patch.documentId!==project.imageContext?.documentId&&!Object.hasOwn(patch,'sourceTrail'))delete selection.sourceTrail;
  if(selection.target!=='mask'||patch.target&&!patch.inspectMask)delete selection.inspectMask;
  project.selectImage(selection,undefined,{force:true,reveal});
  if(!project.isImageEditorActive||project.isImageEditorActive())project.setEditorDomain('image');
}
function openEmbeddedSource(project,item){
  if(!item?.embedded)return;
  const source=project.document.paint.imageDocuments[item.embedded.documentId],current=project.imageContext;
  const trail=[...(current.sourceTrail??[]),{documentId:current.documentId,layerId:item.id}];
  selectImage(project,{documentId:item.embedded.documentId,layerId:(source.layers.find(l=>l.text)??source.layers.at(-1))?.id??null,
    target:'pixels',sourceTrail:trail},{reveal:true});
}
async function command(project,op){return project.commands([{op:'image',documentId:project.imageContext?.documentId,...op}]);}
// Image panels and canvases share the same immutable project snapshot. Text
// picking needs to see a just-clicked eye or lock before resolving a hit.
const layerHitChanges=new WeakMap();
function changeLayerHit(project,origin,ops){
  const snapshot=project.document,write=project.commands(ops,origin);
  const pending={documentId:origin.documentId,write};
  layerHitChanges.set(snapshot,pending);
  return write.finally(()=>{if(layerHitChanges.get(snapshot)===pending)layerHitChanges.delete(snapshot);});
}
async function commandAt(project,origin,op){return project.commands([{op:'image',documentId:origin.documentId,...op}],origin);}
export function imageSelectionOrigin(project){const c=project.imageContext;return {...project.origin(),documentId:c?.documentId,layerId:c?.layerId,target:c?.target,layerIds:c?.layerIds};}
async function combineImageLayers(project,origin,action,ids){
  const layers=currentDocument(project)?.layers;
  if(!layers)throw Error('请先打开图像文档');
  const stamp=action==='stampVisible',layerIds=stamp?[]:ids;
  const selected=planImageCombine(layers,action,layerIds,{image:currentDocument(project),sourceAssets:project.document.paint.assets}).bottom;
  const newLayerId=stamp||action==='applyMaskCopy'?crypto.randomUUID():undefined,layerId=newLayerId||selected;
  await commandAt(project,origin,{action,layerIds,newLayerId});
  const current=project.imageContext;
  if(project.document?.id!==origin.id||current?.documentId!==origin.documentId)return;
  const nextLayers=currentDocument(project).layers;
  if(current.layerId===origin.layerId||!nextLayers.some(layer=>layer.id===origin.layerId))
    selectImage(project,{layerId,layerIds:[layerId],target:'pixels'});
}
function stillOnImageSelection(project,origin){
  const current=project.imageContext;
  return project.document?.id===origin.id&&current?.documentId===origin.documentId&&
    current?.layerId===origin.layerId&&current?.target===origin.target&&
    JSON.stringify(current?.layerIds??[])===JSON.stringify(origin.layerIds??[]);
}
function selectAddedLayer(project,origin,layerId){
  if(stillOnImageSelection(project,origin))selectImage(project,{layerId,target:'pixels'});
}
async function addPixel(project,origin){
  const layerId=crypto.randomUUID(),layers=project.document.paint.imageDocuments[origin.documentId].layers;
  await commandAt(project,origin,{action:'addLayer',layerId,kind:'pixel',...imageLayerInsertion(layers,origin.layerId)});
  selectAddedLayer(project,origin,layerId);
}
export async function addImageAsset(project,origin,asset,name,position){
  const layerId=crypto.randomUUID(),layers=project.document.paint.imageDocuments[origin.documentId].layers;
  await commandAt(project,origin,{action:'addLayer',layerId,kind:'image',...imageLayerInsertion(layers,origin.layerId),patch:{asset,name,...position}});
  selectAddedLayer(project,origin,layerId);
}
function remember(project){try{localStorage.setItem('arachne-image-selection:'+project.document.id,JSON.stringify(project.imageContext));}catch{}}
function solidBoardLayer(board,name,fill){
  const [left,top,width,height]=documentFrame(board);
  return {name,x:(left+width/2)/editingSide,y:(top+height/2)/editingSide,scale:Math.max(width,height)/editingSide,
    shape:{kind:'rectangle',width:Math.ceil(width),height:Math.ceil(height),fill,stroke:null,strokeWidth:0,cornerRadius:0}};
}
// A pointer can leave a focused canvas or layer row without moving DOM focus.
// Consume stale deletes before the workspace can forward them to the other editor.
// A later focusin still allows keyboard-only use with the mouse parked elsewhere.
function drawingDeleteGuard(host,signal){
  let left=false;
  host.addEventListener('focusin',()=>{left=false;},{signal});
  host.addEventListener('pointerleave',()=>{left=true;},{signal});
  return event=>{
    if(event.altKey||event.ctrlKey||event.metaKey||!['Delete','Backspace'].includes(event.key))return false;
    if(host.contains(event.target)){
      if(!left)return false;
      const hovered=document.querySelector('.editor-area:hover');
      if(!hovered||hovered.contains(event.target))return false;
    }
    event.preventDefault();event.stopPropagation();
    return true;
  };
}
export function createDocumentEditor(ctx,bridge){
  bridge={...bridge,...bridge.imageColors};
  const {host,state}=ctx,life=new AbortController(),signal=life.signal,imageView=createImageEditorSelection(ctx.project,{areaId:ctx.areaId,saved:state.imageSelections,onChange:ctx.onChange}),project=imageView.project;
  const canSwitchImage=()=>!writing()&&!drawingGesture()&&!nav&&!selection.isDragging()&&!selection.isTransforming();
  const header=el('div','editor-toolbar'),picker=choice('图像文档',[],'',value=>{
    const reason=imageSwitchReason();
    if(reason){
      picker.value=project.imageContext?.documentId??'';
      syncSelectMenu(picker);status.textContent=reason;return;
    }
    selectImage(project,{documentId:value||null,layerId:null,target:'pixels'});
  });
  const run=fn=>Promise.resolve().then(fn).catch(error=>{status.textContent=error.message;ctx.error(error);});
  const create=button('新建图像',()=>void run(async()=>{
    const reason=imageSwitchReason();
    if(reason){status.textContent=reason;return;}
    const origin=imageSelectionOrigin(project),documentId=crypto.randomUUID(),layerId=crypto.randomUUID();
    const defaultName='未命名图像 '+(Object.keys(project.document.paint.imageDocuments??{}).length+1);
    const settings=await editDocumentSize('create',null,{signal,defaultName,workingSpace:project.document.paint.workingColorSpace});if(!settings)return;
    const {background,...patch}=settings;
    const operations=[{op:'image',action:'create',documentId,patch}];
    if(background)operations.push({op:'image',action:'addLayer',documentId,layerId:crypto.randomUUID(),kind:'shape',
      patch:solidBoardLayer(patch,'背景',background)});
    operations.push({op:'image',action:'addLayer',documentId,layerId,kind:'pixel'});
    await project.commands(operations,origin);
    if(!disposed&&stillOnImageSelection(project,origin)&&canSwitchImage())
      selectImage(project,{documentId,layerId,target:'pixels'});
  }));
  const channel=choice('材质引用通道',paintChannels.map(k=>[k,channelSpecs[k].name]),state.channel||'color',()=>{syncDestination(true);ctx.onChange();});
  const destination=choice('材质引用图层',[],'',value=>{destinationChoice=value;syncBind();});
  const bind=button('应用至材质',()=>{const origin=imageSelectionOrigin(project),materialLayerId=destination.value||undefined,newLayerId=materialLayerId?undefined:crypto.randomUUID(),targetChannel=channel.value,imageName=currentDocument(project)?.name;void run(async()=>{
    if(!origin.documentId||!imageName)throw Error('请先打开图像文档');
    if(!canSwitchImage())throw Error('请先完成或取消当前编辑，再应用至材质');
    const warning=uvGuide.bindingWarning(project.document.source.material);
    if(warning&&!window.confirm(warning))return;
    const operations=[{op:'image',action:'bind',documentId:origin.documentId,channel:targetChannel,...(materialLayerId?{materialLayerId}:{newLayerId})}];
    if(newLayerId)operations.push({op:'update',id:newLayerId,patch:{name:('贴图 · '+imageName).slice(0,100)}});
    await project.commands(operations,origin);
    if(!disposed&&project.document?.id===origin.id&&project.imageContext?.documentId===origin.documentId&&channel.value===targetChannel){
      destinationChoice=materialLayerId||newLayerId;
      syncDestination();
    }
  });});
  let destinationDocument=null,destinationProject=null,destinationChannel=null,destinationChoice=null,destinationOptionsKey='',pickerOptionsKey='';
  function syncDestination(force=false){
    const id=project.imageContext?.documentId,doc=project.document;if(!doc)return;
    if(force||destinationProject!==doc.id||destinationDocument!==id||destinationChannel!==channel.value)destinationChoice=null;
    destinationDocument=id;destinationProject=doc.id;destinationChannel=channel.value;
    const linked=id&&doc.paint.layers.find(l=>l.kind==='fill'&&l.documentMaps?.[channel.value]===id);
    const layers=doc.paint.layers.filter(l=>l.kind==='fill'&&!layerLockOwner(doc.paint.layers,l));
    const key=JSON.stringify([doc.id,layers.map(l=>[l.id,l.name,!!l.materialId])]);
    if(destinationOptionsKey!==key){
      destinationOptionsKey=key;
      destination.replaceChildren(new Option('新建材质填充层',''),...layers.map(l=>new Option(l.name+(l.materialId?' · 库材质':''),l.id)));
    }
    const target=destinationChoice??linked?.id;
    destination.value=layers.some(layer=>layer.id===target)?target:'';
    syncSelectMenu(destination);
    syncBind();
  }
  function syncBind(){
    const doc=project.document,id=project.imageContext?.documentId;
    const layer=doc?.paint.layers.find(item=>item.id===destination.value);
    const key=channel.value,bound=layer?.documentMaps?.[key],same=!!id&&bound===id;
    const active=same&&layer.channels?.[key],replacing=bound||layer?.maps?.[key];
    bind.disabled=!currentDocument(project)||writing()||layoutTransform||active;
    bind.textContent=active?'已应用':same?'启用通道':replacing?'替换贴图':'应用至材质';
    bind.setAttribute('aria-label',bind.textContent);
    bind.title=layoutTransform?'请先应用或取消自由变换':active?'修改此贴图会同步到已绑定通道':same?'此通道已绑定当前图像，但尚未启用':
      replacing?'以当前图像文档替换此通道的贴图':'应用至材质';
  }
  const copy=button('复制图像选区',()=>copySelection()),paste=button('粘贴为图像层',()=>pasteSelection());
  const importInput=el('input');
  importInput.type='file';importInput.accept=drawingImageTypes+','+layeredFileTypes;importInput.hidden=true;
  importInput.setAttribute('aria-label','选择要导入的图片');
  const openInput=el('input');openInput.type='file';openInput.accept=importInput.accept;openInput.hidden=true;
  openInput.setAttribute('aria-label','选择图片作为新文档');
  openInput.onchange=()=>{const file=openInput.files[0];openInput.value='';if(file)void run(()=>openPhoto(file));};
  const importButton=chromeButton(button('导入图片至画布',()=>importInput.click()),'importImage');
  importButton.title='图片和 SVG 置入当前画布，SVG 实例展开为路径，裁剪保留为组蒙版。PSD 和 ORA 新建分层画板';
  importInput.onchange=()=>{
    const file=importInput.files[0];
    importInput.value='';
    if(layeredFormat(file))void run(()=>openPhoto(file));
    else if(file)importFile(file);
  };
  const download=button('导出 PNG',()=>downloadDocument(),'导出当前图像 PNG');
  const batchExport=()=>{if(canSwitchImage()&&!exportRequest)showBoardExport(project,signal);};
  const exportMenu=createContextActions('图像导出选项',error=>ctx.error(error));
  const exportOptions=button('',()=>{
    const image=currentDocument(project),origin=imageSelectionOrigin(project);
    if(!image)return;
    const rect=exportGroup.getBoundingClientRect();
    const label=imageColorSpaces.find(([space])=>space===image.colorSpace)[1];
    const colorChoices=imageColorSpaces.filter(([space])=>space!=='linear').map(([space,label])=>({
      label,icon:'colorRange',shortcut:space===image.colorSpace?'原稿':'',run:()=>{
        const current=imageSelectionOrigin(project);
        if(current.id!==origin.id||current.documentId!==origin.documentId)throw Error('图像已切换，请重新选择导出空间');
        return downloadDocument({outputSpace:space});
      }
    }));
    const choices=[{label:'批量导出画板',icon:'exportFile',run:batchExport},
      ...layeredChoices(async format=>{
        const profile=image.colorSpace!=='srgb'&&image.colorSpace!=='linear'&&!isGraySpace(image.colorSpace)?label:undefined;
        const choice=await chooseLayeredCopy(image,format,signal,profile);
        if(!choice||disposed)return;
        const current=imageSelectionOrigin(project);
        if(current.id!==origin.id||current.documentId!==origin.documentId||current.revision!==origin.revision)
          throw Error('画板已变化，请重新选择导出格式');
        return choice==='png'?downloadDocument():downloadDocument(choice);
      },image),
      {label:'16 位 PNG（工作空间）',icon:'image',run:()=>downloadDocument({pngDepth:16})},
      {label:'场景线性 OpenEXR',icon:'rendered',run:async()=>{
      const exr=await chooseExrCopy(image,signal);if(!exr)return;
      const current=imageSelectionOrigin(project);
      if(current.id!==origin.id||current.documentId!==origin.documentId||current.revision!==origin.revision)throw Error('图像已变化，请重新选择输出配置');
      return downloadDocument({exr});
    }}];
    choices.push({label:'Lab D50 · TIFF（白底）',icon:'image',run:async()=>{
      const response=await fetch(new URL('./color-profiles/Lab-D50.icc',import.meta.url),{signal});
      if(!response.ok)throw Error('无法读取内置 Lab D50 配置');
      const profile=await response.blob(),current=imageSelectionOrigin(project);
      if(current.id!==origin.id||current.documentId!==origin.documentId||current.revision!==origin.revision)
        throw Error('图像已变化，请重新选择输出空间');
      return downloadDocument({profile:{file:profile,mode:'LAB',intent:'relative'}});
    }});
    choices.push({label:'按 ICC 导出副本',icon:'exportFile',run:async()=>{
      const profile=await chooseOutputProfile(image,label,signal,(profile,proof,previewSignal)=>
        documentOutput(origin,{profile,proof},previewSignal));
      if(!profile)return;
      const current=imageSelectionOrigin(project);
      if(current.id!==origin.id||current.documentId!==origin.documentId||current.revision!==origin.revision)
        throw Error('图像已变化，请重新选择导出配置');
      return downloadDocument({profile});
    }});
    const selection=origin.layerIds?.length?origin.layerIds:[origin.layerId].filter(Boolean);
    const saveSVG=ids=>{
      if(!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision)
        throw Error('画板或选择已变化，请重新选择导出范围');
      return downloadDrawingSVG(image,ids,project.document.paint,origin,signal);
    };
    const relevant=new Set(selection);
    let boardImage=false,selectedImage=false;
    for(const layer of image.layers){
      if(relevant.has(layer.parentId))relevant.add(layer.id);
      if(layer.kind!=='image'||layer.text||!layerIsVisible(image.layers,layer))continue;
      boardImage=true;
      if(relevant.has(layer.id))selectedImage=true;
    }
    const embedded=show=>show?{shortcut:'含完整原图',title:'SVG 会保留原始 PNG，画框与蒙版外的内容仍可恢复。分享前请先删除敏感像素。'}:{};
    choices.push(null,{label:'矢量画板 SVG',icon:'pen',...embedded(boardImage),run:()=>saveSVG()},
      {label:'选中路径 SVG',icon:'pen',enabled:!!selection.length,...embedded(selectedImage),run:()=>saveSVG(selection)},null,...colorChoices);
    exportMenu.open({clientX:rect.left,clientY:rect.bottom+4},'导出副本 · 原稿 '+label,choices);
  },'图像导出选项');
  exportOptions.classList.add('document-export-options');
  exportMenu.bindTrigger(exportOptions);
  const exportGroup=el('span','document-export-controls');
  exportGroup.append(download,exportOptions);
  download.classList.add('document-export-button');
  download.title='导出当前图像 PNG';
  chromeButton(copy,'copy');chromeButton(paste,'paste');
  copy.title='复制图像选区 · ⌘ / Ctrl + C';paste.title='粘贴为图像层 · ⌘ / Ctrl + V';
  copy.disabled=paste.disabled=importButton.disabled=download.disabled=true;
  let copying=false,cutting=false,importing=false,exportRequest=null;
  const dimensions=choice('图像尺寸操作',[['','尺寸'],['resizeCanvas','画布尺寸'],['cropCanvas','裁切'],['resizeImage','图像尺寸']],'',action=>{
    dimensions.value='';syncSelectMenu(dimensions);if(!action)return;
    const origin=imageSelectionOrigin(project),doc=currentDocument(project);
    void run(async()=>{
      const patch=await editDocumentSize(action,doc,{canvas,signal});
      if(patch)await commandAt(project,origin,{action,patch});
    });
  });
  const backToParent=button('返回原稿',()=>{
    const trail=project.imageContext?.sourceTrail;
    if(!trail?.length)return;
    selectImage(project,{...trail.at(-1),target:'pixels',sourceTrail:trail.slice(0,-1)},{reveal:true});
  });
  backToParent.hidden=true;
  const boardLayouts=new Map(Object.entries(state.boardLayouts??{}).slice(-32));
  const overview=chromeButton(button('画板总览',()=>showBoardOverview({
    layouts:boardLayouts,onChange:ctx.onChange,
    project,signal,limit:imageDocumentLimit,canSwitch:canSwitchImage,batchExport,
    open:id=>tabs.open(id),create:()=>create.click(),
    async edit(documentId,operation){
      const origin=imageSelectionOrigin(project);
      await commandAt(project,origin,{documentId,...operation});
      if(operation.action==='placeDocument'&&!disposed&&stillOnImageSelection(project,origin))
        selectImage(project,{layerId:operation.newLayerId,target:'pixels'},{reveal:true});
      return operation.newDocumentId;
    }
  })),'grid');
  overview.setAttribute('aria-haspopup','dialog');
  overview.title='画板总览 (Shift+Home)';
  overview.setAttribute('aria-keyshortcuts','Shift+Home');
  header.append(backToParent,picker,overview,create,dimensions,channel,destination,bind,copy,paste,importButton,exportGroup);headerControls(ctx,header);
  const options=el('div','document-tool-options'),toolName=el('strong','document-current-tool','抓手');
  const editTarget=el('span','document-edit-target'),targetLayerName=el('span'),targetKind=el('span');
  editTarget.append(targetLayerName,'　',targetKind);
  const parameters=el('div','document-tool-parameters'),viewOptions=el('div','document-view-options');
  const parameterStrip=el('div','document-parameter-strip');
  const scrollBack=chromeButton(button('上一组工具参数',()=>scrollParameters(-1)),'chevron','上一组工具参数');
  const scrollForward=chromeButton(button('下一组工具参数',()=>scrollParameters(1)),'chevron','下一组工具参数');
  scrollBack.classList.add('document-parameter-back');
  scrollForward.classList.add('document-parameter-forward');
  scrollBack.hidden=scrollForward.hidden=true;
  const brushOptions=el('details','document-brush-popup'),brushSummary=el('summary');
  const brushPopup=el('div','document-brush-popup-content');
  brushPopup.tabIndex=-1;brushPopup.setAttribute('role','dialog');brushPopup.setAttribute('aria-label','笔尖参数');
  chromeButton(brushSummary,'settings','笔尖参数');brushSummary.setAttribute('role','button');brushSummary.setAttribute('aria-haspopup','dialog');
  brushSummary.setAttribute('aria-expanded','false');
  brushOptions.append(brushSummary,brushPopup);brushOptions.hidden=true;
  chromeMenu(brushOptions,brushPopup);
  brushOptions.addEventListener('toggle',()=>{
    brushSummary.setAttribute('aria-expanded',String(brushOptions.open));
    if(brushOptions.open&&document.activeElement===brushSummary)brushPopup.focus({preventScroll:true});
  },{signal});
  brushSummary.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!brushOptions.open)return;
    event.preventDefault();event.stopPropagation();brushOptions.open=false;
    if(brushPopup.matches(':popover-open'))brushPopup.hidePopover();
  },{signal});
  parameterStrip.append(scrollBack,parameters,scrollForward,brushOptions);
  const rail=el('aside','document-tools'),toolList=el('div','document-tool-list');
  const stage=el('div','editor-image-stage document-image-stage'),canvas=el('canvas'),empty=el('div','document-empty'),status=el('output','editor-message editor-status-text');
  const uvGuideImage=el('img','document-uv-guide'),uvGuideNotice=el('output','document-uv-guide-notice');
  uvGuideImage.alt='';uvGuideImage.draggable=false;uvGuideImage.hidden=uvGuideNotice.hidden=true;
  uvGuideNotice.setAttribute('role','status');
  const compass=el('div','document-view-compass'),needle=el('span'),degree=el('output');
  needle.innerHTML=workspaceIcons.viewNorth;
  compass.append(needle,degree);compass.setAttribute('aria-hidden','true');compass.hidden=true;
  rail.append(toolList);
  options.setAttribute('role','group');options.setAttribute('aria-label','图像工具选项');
  viewOptions.setAttribute('role','group');viewOptions.setAttribute('aria-label','画布视图');
  function syncParameterEdges(){
    const available=parameterStrip.clientWidth-brushOptions.offsetWidth;
    const overflowing=available>0&&parameters.scrollWidth>available+1;
    scrollBack.hidden=scrollForward.hidden=!overflowing;
    const remaining=parameters.scrollWidth-parameters.clientWidth-parameters.scrollLeft;
    const hasPrevious=overflowing&&parameters.scrollLeft>1,hasNext=overflowing&&remaining>1;
    parameters.toggleAttribute('data-scroll-start',hasPrevious);
    parameters.toggleAttribute('data-scroll-end',hasNext);
    scrollBack.setAttribute('aria-disabled',String(!hasPrevious));
    scrollForward.setAttribute('aria-disabled',String(!hasNext));
  }
  function scrollParameters(direction){
    const control=direction===1?scrollForward:scrollBack;
    if(control.getAttribute('aria-disabled')==='true')return;
    const at=parameters.scrollLeft,max=parameters.scrollWidth-parameters.clientWidth;
    const root=parameters.getBoundingClientRect().left;
    const visible=[...parameters.children].filter(item=>!item.hidden);
    const items=visible.flatMap(item=>item.matches('.editor-toolbar')?[...item.children].filter(child=>!child.hidden):[item]);
    const boundaries=[0,max,...items.map(item=>item.getBoundingClientRect().left-root+at)];
    const target=at+direction*Math.max(48,parameters.clientWidth*.75);
    const next=boundaries.filter(position=>direction*(position-at)>1&&position>=0&&position<=max)
      .reduce((best,position)=>Math.abs(position-target)<Math.abs(best-target)?position:best,direction===1?max:0);
    const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
    parameters.scrollTo({left:next,behavior:reduceMotion?'instant':'smooth'});
  }
  const stripResize=new ResizeObserver(syncParameterEdges);
  stripResize.observe(parameterStrip);
  parameters.addEventListener('scroll',syncParameterEdges,{passive:true,signal});
  parameters.addEventListener('wheel',event=>{
    if(event.deltaX||!event.deltaY||event.ctrlKey||event.metaKey||parameters.scrollWidth<=parameters.clientWidth)return;
    const unit=event.deltaMode===1?16:event.deltaMode===2?parameters.clientWidth:1;
    event.preventDefault();parameters.scrollLeft+=event.deltaY*unit;
  },{passive:false,signal});
  const sampleNotice=el('span','document-sample-status');
  sampleNotice.setAttribute('role','status');sampleNotice.hidden=true;
  rail.setAttribute('aria-label','图像绘制工具');canvas.setAttribute('aria-label','图像文档画布');canvas.tabIndex=0;stage.tabIndex=0;stage.append(canvas,uvGuideImage,uvGuideNotice,empty,compass);
  const startActions=el('div','document-start-actions');
  const symbol=el('span','document-start-icon');symbol.innerHTML=workspaceIcons.image;
  startActions.append(button('新建图像',()=>create.click(),'创建第一个图像文档'),button('打开图像',()=>openInput.click(),'从图片打开图像文档'));
  empty.append(symbol,startActions,el('span','','可拖入 PSD 或 ORA，也可从材质通道打开图像'));
  registerEditorCommands(ctx,signal,()=>stage.focus({preventScroll:true}),()=>writing()||importing?[]:[
    ['绘制',[
      {label:'新建图像',keys:'new image',run:()=>create.click()},
      {label:'打开图像',keys:'open image PSD ORA OpenRaster 分层',run:()=>openInput.click()},
      {label:'画笔',keys:'笔刷 brush',shortcut:'B',enabled:!!currentDocument(project)&&!elements['surface-paint'].disabled,
        reason:currentDocument(project)?'选择可绘制的像素层':'先新建图像',prepare:()=>currentDocument(project)?stage.focus():create.click(),
        run:()=>elements['surface-paint'].click()}
    ]]
  ]);
  function followMaterial(source){
    if(source.kind!=='document'||writing()||importing)return;
    imageView.activate();
    channel.value=paintChannels.includes(source.channel)?source.channel:'color';
    syncSelectMenu(channel);
    if(source.id!==project.imageContext?.documentId){
      const layer=project.document.paint.imageDocuments[source.id].layers.at(-1);
      selectImage(project,{documentId:source.id,layerId:layer?.id??null,target:'pixels'},{reveal:true});
    }
    syncDestination(true);
    destinationChoice=source.layerId;syncDestination();
  }
  const controls=surfaceControls(el('div'),{drawing:true}),elements=controls.elements;
  elements['brush-erase'].checked=state.eraser===true;
  elements['brush-radius'].closest('label').hidden=true;
  elements['brush-mirror-enabled'].closest('label').hidden=true;
  for(const [key,speed] of [['brush-uv-radius',1],['brush-hardness',.5],['brush-opacity',.5],['brush-flow',.5],['brush-spacing',.5]]){
    const input=elements[key];
    input.dataset.scrubNumber='';
    input.dataset.scrubSpeed=String(speed);
  }
  controls.bar.classList.add('document-brush-options');
  elements['brush-uv-radius'].dataset.flow='image.radius';
  for(const key of ['brush-opacity','brush-hardness','brush-flow','brush-spacing','brush-smoothing'])
    elements[key].dataset.flow='image.'+key.slice(6);
  const brushBlend=choice('画笔混合模式',imageBlendGroups.flatMap(([,items])=>items).filter(([id])=>id!=='passThrough'),
    state.brushBlend??'normal',()=>ctx.onChange());
  if(!brushBlend.value)brushBlend.value='normal';
  const blendField=el('label','','模式');
  blendField.append(brushBlend);
  elements['brush-uv-radius'].closest('label').after(blendField);
  enhanceSelectMenu(brushBlend);
  const symmetry=choice('对称绘制',[['off','关闭'],['x','左右'],['y','上下'],['dual','双轴'],['radial','径向']],
    state.symmetry??'off',()=>{radialField.hidden=symmetry.value!=='radial';ctx.onChange();});
  const symmetryField=el('label','','对称绘制'),radialField=el('label','','径向份数');
  const sectors=choice('径向份数',Array.from({length:11},(_,i)=>[String(i+2),String(i+2)]),
    String(state.sectors??6),()=>ctx.onChange());
  symmetryField.append(symmetry);radialField.append(sectors);
  brushPopup.append(symmetryField,radialField);
  enhanceSelectMenu(symmetry);enhanceSelectMenu(sectors);
  function brushSymmetry(){
    const doc=currentDocument(project);
    if(!doc||!symmetry.value||symmetry.value==='off')return null;
    const [l,t,r,b]=documentClip(doc);
    return {mode:symmetry.value,count:Number(sectors.value),center:[(l+r)/2,(t+b)/2]};
  }
  const extendedBrushFields=['brush-smoothing','brush-uv-pressure','brush-pressure-size','brush-tipAngle','brush-roundness','brush-scatter','brush-grain'];
  const brushFields=['brush-hardness','brush-opacity','brush-flow','brush-spacing',...extendedBrushFields].map(key=>{
    const label=elements[key].closest('label'),anchor=document.createComment(key),popupAnchor=document.createComment(key);
    label.before(anchor);brushPopup.append(popupAnchor);
    return {key,label,anchor,popupAnchor};
  });
  let brushImageBusy=false,brushImageOptions='';
  const imageControls=Object.fromEntries(brushImageFields.map(key=>{
    const title=key==='tipAsset'?'图片笔尖':'笔刷纹理';
    const field=el('label','document-brush-image',title);
    const select=choice(title,[],'',value=>{
      painter.setSettings({...painter.getSettings(),[key]:value});
      syncBrushImages();
    });
    field.append(select);brushPopup.append(field);enhanceSelectMenu(select);
    const file=el('input');file.type='file';file.accept=brushImageTypes;file.hidden=true;
    file.setAttribute('aria-label','选择'+title+'文件');host.append(file);
    const upload=button('导入'+title,()=>file.click());
    upload.title='导入不超过 1024 × 1024 的图片';
    file.onchange=()=>{
      const image=file.files[0],origin=project.origin();
      file.value='';
      if(!image||!origin||brushImageBusy)return;
      brushImageBusy=true;syncBrushImages();
      void run(async()=>{
        const prepared=await prepareDrawingImage(image);
        if(Math.max(...prepared.size)>brushImageMaxSize)throw Error('请选择不超过 1024 × 1024 的笔刷图片');
        if(disposed||project.document?.id!==origin.id||project.document.revision!==origin.revision)
          throw Error('工程已变化，请重新选取笔刷图片');
        const asset=await bridge.importBrushImage(prepared.file,origin);
        if(!disposed&&project.document?.id===origin.id){
          painter.setSettings({...painter.getSettings(),[key]:asset.id});
          syncBrushImages();
        }
      }).finally(()=>{brushImageBusy=false;if(!disposed)syncBrushImages();});
    };
    return [key,{select,upload}];
  }));
  const brushUploads=el('div','document-brush-uploads');
  brushUploads.append(...brushImageFields.map(key=>imageControls[key].upload));brushPopup.append(brushUploads);
  function syncBrushImages(){
    const assets=Object.entries(project.document?.paint.assets??{}).filter(([,asset])=>isBrushImage(asset));
    const options=JSON.stringify(assets.map(([id,asset])=>[id,asset.name]));
    const current=painter.getSettings();
    for(const [key,{select,upload}] of Object.entries(imageControls)){
      if(options!==brushImageOptions)select.replaceChildren(new Option(key==='tipAsset'?'圆形':'内置颗粒',''),
        ...assets.map(([id,asset])=>new Option(asset.name,id)));
      const value=assets.some(([id])=>id===current[key])?current[key]:'';
      if(select.value!==value)select.value=value;
      select.disabled=upload.disabled=brushImageBusy||!project.document;
      select.title=value?assets.find(([id])=>id===value)[1].name:'';
      syncSelectMenu(select);
    }
    brushImageOptions=options;
  }
  async function brushTipFromSelection(){
    const region=selection.clip(),origin=imageSelectionOrigin(project);
    if(!region||!canCopy(true)||brushImageBusy)return;
    brushImageBusy=true;syncBrushImages();selectionBrush.disabled=true;
    await run(async()=>{
      const {body}=planClipboardEdit({action:'copy',origin,region,merged:true,cut:false});
      const response=await fetch('/api/projects/'+origin.id+'/paint/image-clipboard',{
        method:'POST',headers:{'Content-Type':'application/json'},signal,
        body:JSON.stringify(body)
      });
      if(response.status===204)throw Error('图像已变化，请重新创建笔尖');
      if(!response.ok)throw Error((await response.json()).error||'无法读取选区像素');
      const bitmap=await createImageBitmap(await response.blob());
      const scale=Math.min(1,brushImageMaxSize/Math.max(bitmap.width,bitmap.height));
      const mask=el('canvas');mask.width=Math.max(1,Math.round(bitmap.width*scale));mask.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=mask.getContext('2d',{willReadFrequently:true});
      try{ctx.drawImage(bitmap,0,0,mask.width,mask.height);}finally{bitmap.close();}
      const frame=ctx.getImageData(0,0,mask.width,mask.height),rgba=frame.data;
      const visible=selectionBrushMask(rgba);
      if(!visible)throw Error('选区没有可用笔尖像素，深色区域会产生笔迹');
      ctx.putImageData(frame,0,0);
      const blob=await new Promise((resolve,reject)=>mask.toBlob(value=>value?resolve(value):reject(Error('无法生成笔尖图片')),'image/png'));
      if(disposed||project.document?.id!==origin.id||project.document.revision!==origin.revision)
        throw Error('工程已变化，请重新创建笔尖');
      const asset=await bridge.importBrushImage(new File([blob],'选区笔尖.png',{type:'image/png'}),origin);
      if(disposed||project.document?.id!==origin.id)return;
      if(canPaintPixels()){
        elements['brush-erase'].checked=false;
        setMode('paint');
      }
      painter.setSettings({...painter.getSettings(),tipAsset:asset.id});
      syncBrushImages();
      if(mode==='paint')brushOptions.open=true;
      status.textContent='已从选区生成笔尖，可在笔尖参数中保存预设';
    }).finally(()=>{brushImageBusy=false;if(!disposed){syncBrushImages();selectionBrush.disabled=false;}});
  }
  const presetForm=el('form','document-brush-preset-form'),presetName=el('input');
  presetName.setAttribute('aria-label','笔刷名称');
  Object.assign(presetName,{required:true,maxLength:100,placeholder:'笔刷名称'});
  const savePreset=el('button','','保存预设');
  savePreset.type='submit';
  function presetOption(name){
    const field=el('label','',name),input=el('input');
    input.type='checkbox';input.setAttribute('aria-label',name);
    field.append(input);brushPopup.append(field);
    return input;
  }
  const saveInk=presetOption('包含前景色'),saveBlend=presetOption('包含混合模式');
  presetForm.append(presetName,savePreset);brushPopup.append(presetForm);
  presetForm.onsubmit=event=>{
    event.preventDefault();
    const name=presetName.value.trim(),origin=project.origin();
    if(!name||!origin||brushImageBusy||painter.isEditing())return;
    void run(async()=>{
      const id=crypto.randomUUID();
      const settings=painter.getSettings();
      if(saveInk.checked)settings.inkColor=bridge.foreground();
      if(saveBlend.checked)settings.brushBlend=brushBlend.value;
      for(const key of brushImageFields)settings[key]=imageControls[key].select.value;
      await project.commands([{op:'library',library:'brushes',id,action:'create',
        patch:{name,graph:defaultBrushGraph(settings)}}],origin);
      presetForm.reset();brushOptions.open=false;
      if(project.document?.id===origin.id)project.selectResource({library:'brushes',id});
      status.textContent='笔刷已保存到当前项目';
    });
  };
  parameters.append(controls.bar);
  options.append(toolName,editTarget,parameterStrip,viewOptions);
  const footer=el('div','editor-status-bar document-status-bar'),clipboardNotice=el('output','document-clipboard-notice');
  const shortcutHints=el('span','editor-shortcut-hints');shortcutHints.setAttribute('aria-hidden','true');
  let clipboardTimer,clipboardRead=null;
  function clearClipboardNotice(){clearTimeout(clipboardTimer);clipboardNotice.textContent='';}
  function reportClipboard(origin,text){
    if(disposed||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return;
    clearClipboardNotice();clipboardNotice.textContent=text;
    clipboardTimer=setTimeout(clearClipboardNotice,3500);
  }
  footer.append(clipboardNotice,status,shortcutHints);
  host.classList.add('document-editor');host.append(options,rail,stage,footer,importInput,openInput);elements['live-uv']=canvas;elements['viewport']=controls.dummy;elements['uv-brush-cursor'].className='area-uv-cursor';stage.append(elements['uv-brush-cursor']);
  let mode=state.tool||'orbit',selectionShape=Object.hasOwn(selectionNames,state.selectionTool)?state.selectionTool:'rect',space=false,nav=null,pan=state.pan||[0,0],zoom=state.zoom||1,selection=null,disposed=false,shown=true,lastImage='',lastTarget=null,lastProject=null,sourceKey='',restoredProject=null;
  let angle=state.angle??0,mirror=state.mirror===true,gamutWarning=state.gamutWarning===true;
  function canWarnGamut(){
    return !project.imageContext?.inspectMask&&hasWideGamut(imageCompositionSpace(currentDocument(project)));
  }
  let lassoShape=state.lassoShape==='polygon'?'polygon':'lasso';
  let navigatorPanel,colorPanel,painter,gradientTool,bucketTool,cloneTool,shapeTool,moveTool,warpTool,canvasText,penTool,edgeTool,pendingImageEdit=null,pendingMoveWindow=null,previewCaption='',fillGroup=state.fillGroup==='bucket'?'bucket':'gradient';
  function layoutBrushOptions(){
    const width=host.clientWidth,compact=width>0&&width<780,small=width>0&&width<440;
    const enabled=['paint','mask','clone','heal','spot'].includes(mode);
    if(!enabled&&brushOptions.open)brushOptions.open=false;
    brushOptions.hidden=!enabled;
    blendField.hidden=mode!=='paint'||elements['brush-erase'].checked||project.imageContext?.target==='mask';
    symmetryField.hidden=mode!=='paint'&&mode!=='mask';
    radialField.hidden=symmetryField.hidden||symmetry.value!=='radial';
    for(const {key,label,anchor,popupAnchor} of brushFields){
      const primary=key==='brush-hardness'||key==='brush-opacity';
      const docked=extendedBrushFields.includes(key)||compact&&(!primary||small);
      if(docked&&label.parentNode!==brushPopup)popupAnchor.after(label);
      else if(!docked&&label.parentNode!==controls.bar)anchor.after(label);
    }
    syncParameterEdges();
  }
  function fitScale(){
    const doc=currentDocument(project);
    return fitCanvasScale(doc?.width??editingSide,doc?.height??editingSide,stage.clientWidth,stage.clientHeight,48);
  }
  function extent(){
    const doc=currentDocument(project);
    return fitScale()*(doc?.width??editingSide)*editingSide/documentFrame(doc)[2];
  }
  // The wheel and keyboard share the same document-pixel range at any panel size.
  function zoomImageAt(factor,x=0,y=0){
    [zoom,pan]=zoomCanvasPose(zoom,pan,zoom*factor,.03,16/fitScale(),x,y);
    layout();
  }
  function updateViewStatus(){
    if(previewCaption){
      const pending=strokeQueue?.failure||strokeQueue?.size>1?`　${strokeQueue.failure?'待恢复':'保存中'} ${strokeQueue.size} 笔`:'';
      const doc=currentDocument(project);
      const label=`${(fitScale()*zoom*100).toFixed(1)}%　文档 ${doc?.width??4096} × ${doc?.height??4096} ${doc?.bitDepth??8} 位　${project.imageContext?.inspectMask?'蒙版　':''}${stage.dataset.nativeDetail?'可见区域原生像素':previewCaption}${gamutWarning&&canWarnGamut()?'　sRGB 色域警告':''}${pending}`;
      if(status.textContent!==label)status.textContent=label;
    }
  }
  function layout(){
    if(!shown)return;
    const doc=currentDocument(project),[x,y,w,h]=documentFrame(doc),scale=fitScale(),size=extent();
    const logicalWidth=scale*(doc?.width??editingSide),logicalHeight=scale*(doc?.height??editingSide);
    const gridHeight=logicalHeight*editingSide/h;
    canvas.style.width=logicalWidth+'px';canvas.style.height=logicalHeight+'px';
    orientImageCanvas(canvas,size*zoom,angle,mirror,gridHeight*zoom,[(x+w/2)/editingSide,(y+h/2)/editingSide]);
    const transform=`translate(-50%,-50%) translate(${pan[0]}px,${pan[1]}px) rotate(${angle}deg) scale(${mirror?-zoom:zoom},${zoom})`;
    canvas.style.transform=transform;
    const moving=canvas.nextElementSibling;
    if(moving?.classList.contains('document-move-plane'))Object.assign(moving.style,{width:canvas.style.width,height:canvas.style.height,transform});
    uvGuideImage.style.width=logicalWidth+'px';uvGuideImage.style.height=logicalHeight+'px';
    uvGuideImage.style.transform=transform;
    angleField.value=angle;
    mirrorView.setAttribute('aria-pressed',String(mirror));
    viewSummary.toggleAttribute('data-oriented',!!angle||mirror);
    if(nav?.rotation){
      const box=stage.getBoundingClientRect(),{center}=nav.rotation;
      compass.style.left=Math.max(32,Math.min(box.width-32,center[0]-box.left))+'px';
      compass.style.top=Math.max(32,Math.min(box.height-58,center[1]-box.top))+'px';
      compass.style.setProperty('--view-angle',angle+'deg');degree.value=angle+'°';
    }
    updateViewStatus();
    navigatorPanel?.refresh();
    painter?.refreshUVCursor();
    live?.interactionResolutionChanged();
    selection?.sync();gradientTool?.layout();cloneTool?.layout();shapeTool?.layout();moveTool?.layout();warpTool?.layout();canvasText?.layout();penTool?.layout();edgeTool?.sync();rulers?.layout();layoutBrushOptions();ctx.onChange();
  }
  const imageOrigin=()=>({id:project.document?.id,revision:project.document?.revision,imageDocumentId:project.imageContext?.documentId});
  const mapOperation=(op,origin)=>op?surfaceToImageCommand(op,origin?.imageDocumentId||project.imageContext?.documentId):null;
  function draft(op,origin){const mapped=mapOperation(op,origin);live.update(mapped);project.draft(mapped);}
  const writing=()=>canvasText?.isEditing()||penTool?.isEditing()||edgeTool?.isEditing()||bridge.busy()||!!pendingImageEdit||strokeQueue.size>0||importing||cutting;
  function submitEdit(operation,origin,onSaved){
    const savedWindow=operation?.action==='layoutLayers'&&!operation.copyIds?live.moveSaveWindow(operation):null;
    pendingMoveWindow=savedWindow;
    const task=(async()=>{
      try{
        const saved=await project.commands(Array.isArray(operation)?operation:[operation],origin);
        if(!disposed){live.finishMove(savedWindow,saved?.revision);await onSaved?.();}
        return true;
      }catch(error){if(!disposed)ctx.error(error);return false;}
      finally{pendingMoveWindow=null;if(!disposed){live.update(null);project.draft(null);}}
    })();
    pendingImageEdit=task;
    sync();
    return task.finally(()=>{
      if(pendingImageEdit===task)pendingImageEdit=null;
      if(!disposed)sync();
    });
  }
  // Keep the original native pixels and layer order while consecutive moves of
  // this selection are being saved. Only the drawing offset is cumulative;
  // each pointer release writes its own relative command and history entry.
  let moveRun=null;
  function matchesMoveRun(run){
    return run&&mode==='move'&&project.document&&project.imageContext&&processImageMoveRun({
      action:'match',origin:run.origin,current:imageSelectionOrigin(project),lastRevision:run.revision
    });
  }
  function settleMove(run){
    if(!matchesMoveRun(run)||run!==moveRun||run.dragging||run.confirmed!==run.steps)return;
    if(!live.finishMove(run.saved,run.revision,run.steps,run.offset)){
      moveRun=null;live.update(null);
    }
  }
  function previewMove(operation){
    selection.previewOffset(operation?.transform?.copy?operation.transform.offset:null);
    const run=moveRun;
    if(matchesMoveRun(run)&&!operation?.copyIds){
      const tr=operation?.transforms?.[0];
      if(!operation||operation.transforms?.length===1&&isMoveSelection(run.saved.state.moveSource,tr)){
        const offset=tr?mapLayoutPoints([run.offset],{pivot:[0,0],offset:tr.offset,scale:1,angle:0})[0]:run.offset;
        const drawn=live.continueMove(run.saved,{...run.operation,transforms:[{...run.operation.transforms[0],offset}]});
        if(drawn){
          run.dragging=!!operation;
          if(!operation)settleMove(run);
          project.draft(operation);return;
        }
      }
    }
    live.update(operation);project.draft(operation);
  }
  function commitMove(operation,origin){
    let run=matchesMoveRun(moveRun)?moveRun:null;
    if(operation.copyIds||operation.transform?.copy){
      const copies=operation.copyIds;
      const roots=copies&&checkImageLayerDuplicate(currentDocument(project).layers,operation.transforms[0].layerIds).roots;
      const submit=revision=>submitEdit(operation,{...origin,revision},()=>{
        if(!stillOnImageSelection(project,origin))return;
        if(copies){
          const index=roots.findIndex(layer=>layer.id===origin.layerId);
          selectImage(project,{layerIds:copies,layerId:copies[index]??copies.at(-1),target:'pixels'},{reveal:true});
        }else return selection.moveBoundary(operation.transform.offset);
      }).finally(()=>selection.previewOffset(null));
      if(!run)return submit(origin.revision);
      return run.tail.then(ok=>{
        if(!ok||!matchesMoveRun(run)){previewMove(null);return false;}
        if(moveRun===run)moveRun=null;
        return submit(run.revision);
      });
    }
    const transform=operation.transforms?.[0];
    const saved=run?.saved??live.moveSaveWindow(operation);
    if(!saved?.local||operation.transforms?.length!==1||
       !isMoveSelection(saved.state.moveSource,transform)){
      if(!run)return submitEdit(operation,origin);
      return run.tail.then(ok=>{
        if(!ok)return false;
        if(moveRun===run)moveRun=null;
        return submitEdit(operation,{...origin,revision:run.revision});
      });
    }
    if(!run){
      run=moveRun={origin,saved,operation,image:currentDocument(project),offset:[0,0],revision:origin.revision,steps:0,confirmed:0};
    }
    const {offset,steps:step,revision,expectedRevision}=processImageMoveRun({
      action:'release',offset:run.offset,delta:transform.offset,steps:run.steps,lastRevision:run.revision
    });
    if(saved.pixelBounds){
      run.pixelBounds=saved.pixelBounds.map((value,i)=>value+offset[i%2]);
    }else{
      const selected=saved.state.moveSource.ids;
      const points=run.image.layers.filter(layer=>selected.has(layer.id)).map(({x,y})=>[x,y]);
      const positions=mapLayoutPoints(points,{pivot:[0,0],offset:transform.offset,scale:1,angle:0});
      let index=0;
      const layers=run.image.layers.map(layer=>{
        if(!selected.has(layer.id))return layer;
        const [x,y]=positions[index++];
        return {...layer,x,y};
      });
      run.image={...run.image,layers};
    }
    run.offset=offset;run.steps=step;run.revision=revision;
    run.dragging=false;
    const previous=run.tail;
    const task=(async()=>{
      if(previous&&!await previous)return false;
      try{
        const receipt=await project.commands([operation],{id:origin.id,revision:expectedRevision});
        run.confirmed=step;
        if(!disposed&&moveRun===run&&!run.dragging&&step===run.steps){project.draft(null);settleMove(run);}
        return !!receipt;
      }catch(error){
        if(!disposed){if(moveRun===run){moveRun=null;live.update(null);}ctx.error(error);}
        return false;
      }
    })();
    pendingImageEdit=run.tail=task;
    syncImageActions(currentDocument(project),project.imageContext,currentLayer(project));
    moveTool.layout();
    return task.finally(()=>{
      if(pendingImageEdit===task)pendingImageEdit=null;
      if(!disposed)sync();
    });
  }
  function save(op,origin){
    return submitEdit(mapOperation(op,origin),{id:origin.id||origin.projectId,revision:origin.revision});
  }
  let channels;
  const plane=()=>channels?.channel??'color';
  // Local tile/opacity previews composite all components. Let the native
  // document renderer handle isolated planes, including stroke previews.
  const isolated=image=>plane()!=='color'||image?.layers.some(item=>item.writeChannel);
  const usesBrushTiles=()=>{
    if(!['paint','mask'].includes(mode)||symmetry.value!=='off')return false;
    if(mode==='paint'&&currentLayer(project)?.kind!=='pixel')return false;
    if(mode==='paint'&&!elements['brush-erase'].checked&&brushBlend.value!=='normal')return false;
    const doc=currentDocument(project),radius=Number(elements['brush-uv-radius'].value)*brushGridScale(doc);
    return radius>=1&&radius<=512&&!isolated(doc);
  };
  const brushTiles=createBrushTiles(()=>{
    if(!usesBrushTiles())return null;
    const image=currentDocument(project),layer=currentLayer(project);
    if(disposed||!shown||!image||!layer)return null;
    const [x,y,w,h]=documentFrame(image);
    const {layers,patchable:aligned}=imageLivePatchPlan(image);
    if(layers.get(layer.id)?.adjusted)return null;
    const frameBox=aligned?[x,y,w,h]:null;
    return {id:project.document.id,revision:project.document.revision,doc:project.imageContext.documentId,
      layer,frameBox,radius:Number(elements['brush-uv-radius'].value)*brushGridScale(image),
      empty:image.layers.every(l=>!l.visible||l.kind==='pixel'&&!l.raster&&!l.strokes?.length&&!l.maskStrokes?.length&&!l.maskGradient&&!l.maskRaster&&!l.parentId&&!Object.values(l.styles??{}).some(e=>e.enabled)),
      // A sole, unmasked pixel layer is already available in the saved native frame.
      // Its bytes are used for feedback only. The worker confirms the saved pixels.
      flatFrame:layer.kind==='pixel'&&layer.opacity===1&&layer.blend==='normal'&&!layer.maskEnabled&&
        !layer.parentId&&!layer.clipped&&!layer.blendIf&&!layer.edgeDecontaminate&&!layer.warp&&
        !Object.values(layer.styles??{}).some(effect=>effect.enabled)&&image.layers.every(l=>l===layer||!l.visible||!l.opacity)&&
        !project.imageContext.inspectMask&&aligned?live.getFrame():undefined,
      tip:imageControls.tipAsset.select.value,texture:imageControls.textureAsset.select.value,space:imageCompositionSpace(image),inspect:!!project.imageContext.inspectMask,center:[(x+w/2)/4096,(y+h/2)/4096]};
  },()=>live.brushTileReady());
  function preparePointerTile(event){
    if(event.target===canvas&&usesBrushTiles())brushTiles.prepare(canvasPoint(canvas,event),!!event.buttons);
  }
  stage.addEventListener('pointermove',preparePointerTile,{capture:true,signal:life.signal});
  stage.addEventListener('pointerdown',event=>{
    if(event.button===0&&event.target===canvas&&usesBrushTiles())brushTiles.prepare(canvasPoint(canvas,event));
  },{capture:true,signal:life.signal});
  let moveSelection,freeTransform=false,layoutTransform=false,layoutWaiting=false,layoutLinked=true,returnTool=null;
  function selectedMoveSource(image,ids,doc){
    const key=ids.join(',');
    if(moveSelection?.image!==image||moveSelection.key!==key||moveSelection.revision!==doc.revision){
      moveSelection={image,key,revision:doc.revision,source:moveSource(image,ids,doc.paint.assets)};
    }
    return moveSelection.source;
  }
  const nativeDetail=createNativeDetail(canvas,stage,updateViewStatus);
  const live=createLiveView({nativeDetail,opacityPreview:true,localBrush:(edits,displayed)=>usesBrushTiles()?brushTiles.render(edits,displayed):null,rgba:true,viewport:{showLivePaint(){}},canvas,guide:el('canvas'),
    context:()=>{
      const doc=project.document,c=project.imageContext;
      const image=currentDocument(project);
      if(!doc||!image)return null;
      const prefs=bridge.preferences();
      // Beyond 50% document scale, one 512px sample covers at least four CSS pixels.
      const fastSize=extent()*zoom>=2048?1024:zoom>=1.75?512:256;
      let visiblePixels;
      const plan=imageLivePatchPlan(image),{layers}=plan,standard=!isolated(image);
      const patchable=standard&&plan.patchable,localEdits=standard&&plan.localEdits;
      const {layer:selected,bleed:strokeBleed=0,adjusted}=layers.get(c.layerId)??{};
      if(patchable&&extent()*zoom>=4096*.9)
        visiblePixels=canvasCoordinates(canvas).visiblePixels(stage.getBoundingClientRect());
      return {id:doc.id,revision:doc.revision,documentId:c.documentId,inspectMask:c.inspectMask?c.layerId:null,channel:plane(),
        colorSpace:imageCompositionSpace(image),gamutWarning:gamutWarning&&canWarnGamut(),imageGeometry:imageViewGeometry(image),
        displayScale:fitScale()*zoom,warpMode:mode==='warp',
        moveSource:standard&&prefs.autoDetail&&(mode==='move'||mode==='warp'||freeTransform)&&c.layerId&&!c.inspectMask&&c.target!=='mask'&&selectedMoveSource(image,c.layerIds?.length?c.layerIds:[c.layerId],doc),
        nativeCanvas:prefs.autoDetail,patchLayer:localEdits?selected?.id:null,maskEnabled:selected?.maskEnabled,
        imageDocument:image,opacityLayer:standard?selected?.id:null,savedBounds:patchable&&!c.inspectMask?previous=>savedLayerDamage(previous,image,doc.paint.assets):undefined,
        draftBounds:patchable?op=>layoutDamage(image.layers,doc.paint.assets,op):undefined,
        fastSize,visiblePixels,strokeBleed,filteredStroke:adjusted&&localEdits,detailTile:plan.detailTile,detail:prefs.autoDetail,detailDelay:prefs.detailDelay,key:JSON.stringify([doc.id,doc.revision,c.documentId,c.inspectMask?c.layerId:null])};
    },
    onFrame:frame=>{
      navigatorPanel?.refresh(true);
      stage.dataset.strokeWindow=frame.window?.join(',')??'';
      if(moveRun&&!frame.request.operation&&frame.request.size===editingSide&&
        frame.request.revision===moveRun.revision&&moveRun.confirmed===moveRun.steps){
        const pixelMove=!!moveRun.pixelBounds;
        moveRun=null;
        queueMicrotask(()=>{
          if(disposed||moveRun)return;
          live.refresh();
          if(pixelMove)moveTool.layout();
        });
      }
    },
    onStatus:(text,error,detail)=>{if(disposed)return;if(!detail){previewCaption='';status.title=status.textContent=text;return;}const {size=0,revision,phase,message,failedSize}=detail;stage.dataset.previewSize=String(size);stage.dataset.previewRevision=String(revision??'');stage.dataset.previewPhase=phase||'';status.title=message||text;
      if(sampleNotice.dataset.pending&&sampleFrame(imageOrigin()))showSampleNotice();
      const [pw,ph]=previewDimensions(currentDocument(project),size);
      const actual=size?`实际预览 ${pw} × ${ph}${size===4096&&pw===4096&&ph===4096?' 4K':''}`:phase==='error'||phase==='retrying'?'':phase==='ready'?'画布就绪':'正在渲染画布…';
      const suffix=phase==='refining'&&size>0&&size!==editingSide?'正在更新图像…':phase==='retrying'?'预览暂不可用，正在重试…':phase==='error'?`${failedSize===4096?'全尺寸更新失败':'预览更新失败'} · 点击重试`:'';
      const target=detail.displaySpace==='display-p3'?'Display P3':detail.displaySpace==='srgb'?'sRGB':'';
      previewCaption=[actual,target&&target+' 预览',suffix].filter(Boolean).join('　');status.tabIndex=phase==='error'?0:-1;if(phase==='error')status.setAttribute('role','button');else status.removeAttribute('role');updateViewStatus();}});
  updateTextureUsage(live,{get sources(){return live.pixelBuffers();},textures:[]});
  signal.addEventListener('abort',()=>updateTextureUsage(live,null),{once:true});
  // Keep the actual selection until the new layer exists. The draft, its
  // preview and any subsequent queued dabs share a single destination ID.
  let pendingBrushLayer=null;
  function brushSelectionOrigin(){
    const origin=imageSelectionOrigin(project);
    if(pendingBrushLayer&&stillOnImageSelection(project,pendingBrushLayer.source))
      origin.layerId=pendingBrushLayer.id;
    return origin;
  }
  function finishBrushLayer(){
    if(!pendingBrushLayer||strokeQueue.size||strokeQueue.saving||painter.isEditing())return;
    const {source,id}=pendingBrushLayer;
    pendingBrushLayer=null;
    if(shown&&stillOnImageSelection(project,source)&&currentDocument(project)?.layers.some(layer=>layer.id===id&&layer.kind==='pixel')){
      painter.adoptBrushLayer(source,id);
      selectImage(project,{layerId:id,target:'pixels'});
    }
  }
  // A long stroke can be stored as a compressed block on confirmation.
  // Remember only its endpoint and a reference to that immutable block.
  let compressedTip=null;
  function brushTail(){
    const draft=strokeQueue.size&&strokeQueue.operations(brushSelectionOrigin()).at(-1)?.stroke;
    const layer=currentLayer(project);
    if(draft)return project.imageContext?.target==='mask'?
      {stamps:draft.stamps,maskSpace:layer?.maskTransform,maskWarpIndex:layer?.maskWarpSteps?.length}:draft;
    const last=layer?.[project.imageContext?.target==='mask'?'maskStrokes':'strokes']?.at(-1);
    if(!last?.strokeBlock)return last;
    return compressedTip?.block===last.strokeBlock?compressedTip.stroke:null;
  }
  let brushPreview=[],brushPreviewRevision=null;
  function syncStrokePreview(){
    if(disposed||!shown)return;
    const origin=brushSelectionOrigin(),operations=strokeQueue.operations(origin);
    stage.dataset.pendingStrokes=String(strokeQueue.size);
    if(!operations.length&&!brushPreview.length)return;
    if(brushPreviewRevision===origin.revision&&operations.length===brushPreview.length&&operations.every((op,i)=>op===brushPreview[i]))return;
    brushPreview=operations;
    brushPreviewRevision=origin.revision;
    const operation=operations.length>1?operations:operations[0]||null;
    const confirmed=strokeQueue.confirmedOperation(origin.revision);
    if(confirmed?.stroke?.stamps?.length){
      const image=currentDocument(project),selected=currentLayer(project);
      const layer=selected?.id===confirmed.layerId?selected:image?.layers.find(item=>item.id===confirmed.layerId);
      const mask=confirmed.target==='mask',block=(mask?layer?.maskStrokes:layer?.strokes)?.at(-1)?.strokeBlock;
      if(block){
        const {erase,stamps}=confirmed.stroke;
        compressedTip={block,stroke:{erase,stamps:[stamps.at(-1)],maskSpace:mask&&layer.maskTransform,maskWarpIndex:mask?layer.maskWarpSteps?.length:0}};
      }
    }
    brushTiles.advance(confirmed);
    live.update(operation,confirmed);
    project.draft(operation);
  }
  const recovery=el('div','document-save-recovery'),saveMessage=el('output');
  saveMessage.setAttribute('role','alert');
  const retryStroke=button('重试保存笔触',()=>retryStrokeSave());
  const rebaseStroke=button('按最新修订保存',()=>{
    if(window.confirm('把待保存的笔触应用到当前工程的最新修订？'))retryStrokeSave({rebase:true});
  });
  const discardStroke=button('放弃待保存笔触',()=>{
    const id=project.document?.id;
    if(window.confirm('放弃留在本窗口中的待保存笔触？已经写入工程的笔触仍会保留。')&&strokeQueue.discard())
      bridge.strokeSaveSettled(id);
  });
  recovery.hidden=true;recovery.append(saveMessage,retryStroke,rebaseStroke,discardStroke);stage.append(recovery);
  async function retryStrokeSave(options){
    if(drawingGesture())return;
    const id=project.document?.id;
    const saved=await strokeQueue.retry(options);
    if(saved)bridge.strokeSaveSettled(id);
    return saved;
  }
  let pendingCaption=false,switchReason='';
  function imageSwitchReason(){
    return canSwitchImage()?'':switchReason||'请先完成或取消编辑，再切换画板';
  }
  function syncDocumentSwitch(){
    // The server revision can advance before this editor receives the stroke.
    // Keep both document switchers consistent with canSwitchImage until then.
    const reason=strokeQueue.failure?'请先处理待保存笔触':strokeQueue.size?'笔触保存中，暂不可切换画板':
      pendingImageEdit?'图像保存中，暂不可切换画板':'';
    if(switchReason===reason)return;
    switchReason=reason;
    picker.disabled=!!reason;picker.title=reason;syncSelectMenu(picker);
    tabs.setBlocked(reason);
  }
  function syncStrokeSave(){
    const failure=strokeQueue.failure;
    ctx.root.toggleAttribute('data-saving-strokes',strokeQueue.saving);
    syncDocumentSwitch();
    const caption=!!failure||strokeQueue.size>1;
    if(shown&&(caption||pendingCaption))updateViewStatus();
    pendingCaption=caption;
    recovery.hidden=!failure;
    if(failure){
      const [,docId,layerId,target]=strokeQueue.target;
      const layer=project.document?.paint.imageDocuments?.[docId]?.layers.find(item=>item.id===layerId);
      const name=layer?.name??(pendingBrushLayer?.id===layerId?'新建像素层':layerId);
      saveMessage.textContent=`${name}　${target==='mask'?'蒙版':'内容'}，${strokeQueue.size} 笔待保存。 ${failure.message}${journal.unavailable?' '+unavailableStrokeJournal:''}`;
    }
    rebaseStroke.hidden=!strokeQueue.canRebase;
    retryStroke.disabled=rebaseStroke.disabled=discardStroke.disabled=drawingGesture();
    bridge.saveStateChanged();
  }
  const journal=createStrokeDraftJournal(id=>`arachne-image-stroke-draft:${id}:${ctx.workspaceName}:${ctx.areaId}`);
  let strokeControlsFrame=0;
  function syncStrokeControls(){
    syncStrokeSave();
    if(strokeControlsFrame)return;
    strokeControlsFrame=requestAnimationFrame(()=>{
      strokeControlsFrame=0;
      if(disposed)return;
      finishBrushLayer();
      if(!shown||!project.document)return;
      if(!['paint','mask'].includes(mode)||strokeQueue.failure||!currentDocument(project)){
        sync();return;
      }
      // Pixel feedback and project revisions already have separate listeners.
      // A queue notification only changes which controls can accept edits.
      painter.render();
      channels.sync();
      syncImageActions(currentDocument(project),project.imageContext,currentLayer(project));
      selection.sync();renderSelectionLibrary();syncClipboard();
    });
  }
  const strokeQueue=createImageStrokeQueue({read:()=>project.document,readLatest:bridge.readStrokeProject,
    write:(operation,origin)=>project.commands([operation],origin),
    onPreview:syncStrokePreview,onStateChange:syncStrokeControls,
    onError:error=>{if(!disposed&&!strokeQueue.failure)ctx.error(error);},
    onDraftChange:journal.write
  });
  function showSampleNotice(text='',pending=false){
    sampleNotice.textContent=text;sampleNotice.hidden=!text;
    if(pending)sampleNotice.dataset.pending='true';else delete sampleNotice.dataset.pending;
  }
  let adjustmentPick=null;
  function stopAdjustmentPick(){
    if(!adjustmentPick)return false;
    adjustmentPick.controller.abort();
    adjustmentPick=null;
    stage.removeAttribute('data-adjustment-pick');
    showSampleNotice();
    return true;
  }
  function currentAdjustmentPick(pick){
    const {origin}=pick,current=imageSelectionOrigin(project);
    return shown&&imageView.isActive()&&origin.id===current.id&&origin.revision===current.revision&&
      origin.documentId===current.documentId&&origin.layerId===current.layerId&&current.target!=='mask';
  }
  stage.addEventListener('pointerdown',event=>{
    const pick=adjustmentPick;
    if(!pick||event.button!==0||event.target!==canvas||space||nav)return;
    if(!currentAdjustmentPick(pick)){stopAdjustmentPick();return;}
    const point=canvasPoint(canvas,event);
    if(point.some(n=>n<0||n>1))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(pick.sampling)return;
    pick.sampling=true;
    showSampleNotice('正在读取调整前的颜色…');
    const {origin,controller}=pick,size=512;
    void run(async()=>{
      try{
        const response=await fetch('/api/projects/'+origin.id+'/paint/image-live',{
          method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
          body:JSON.stringify({revision:origin.revision,documentId:origin.documentId,beforeImageLayer:origin.layerId,resolution:size,hueSample:point})
        });
        if(response.status===204)throw Error('贴图已变化，请重新取色');
        if(!response.ok)throw Error((await response.json()).error);
        const hue=await response.json();
        if(adjustmentPick!==pick||!currentAdjustmentPick(pick))return;
        if(hue===null){
          showSampleNotice('此处没有可用色相　请选择有颜色的区域');
          return;
        }
        stopAdjustmentPick();
        await pick.apply(hue);
      }catch(error){
        if(adjustmentPick!==pick&&controller.signal.aborted&&error.name==='AbortError')return;
        if(adjustmentPick===pick)stopAdjustmentPick();
        throw error;
      }finally{pick.sampling=false;}
    });
  },{signal,capture:true});
  function sampleFrame(origin){
    const frame=live.getFrame(),request=frame?.request;
    if(!request)return null;
    const {id,revision,documentId,inspectMask,operation}=request;
    return planImageFill({action:'sampleFrame',frame:{id,revision,documentId,inspectMask:!!inspectMask,draft:!!operation},
      target:{id:origin.id,revision:origin.revision,documentId:origin.imageDocumentId}})?frame:null;
  }
  const sampler=drawingSampler({canvas,stage,parameters,signal,choice,settings:state.sampling,changed:ctx.onChange,
    notice:showSampleNotice,onPendingChange:syncToolHints,commit:color=>{bridge.setForeground(color);syncColors();},
    context:()=>({...imageOrigin(),frame:sampleFrame(imageOrigin()),doc:currentDocument(project),
      layerId:currentLayer(project)?.id,before:bridge.foreground(),nativeDetail})});
  const sampleImage=sampler.sample;
  status.onclick=()=>{if(stage.dataset.previewPhase==='error')live.retryDetail();};status.onkeydown=event=>{if(stage.dataset.previewPhase==='error'&&['Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();live.retryDetail();}};
  function brushAbove(layer){
    return project.imageContext?.target!=='mask'&&plane()==='color'&&!(project.imageContext?.layerIds?.length>1)&&
      canPaintAbove(currentDocument(project),layer);
  }
  function brushContext(){
    const layer=editableImageLayer(project),origin=imageOrigin(),maskTarget=project.imageContext?.target==='mask';
    const ink=plane()!=='color'&&!maskTarget?channels.ink:bridge.foreground();
    const busy=channels?.pending||plane()!=='color'&&!maskTarget&&layer?.writeChannel!==plane()||
      !!pendingImageEdit||importing||cutting||bridge.busy()&&!strokeQueue.saving||!strokeQueue.accepts(brushSelectionOrigin());
    return {...origin,brushTail,newPixel:brushAbove(layer),pendingSample:selection?.pendingSample(),busy,enabled:false,uvEnabled:!!layer&&!busy,imageTool:mode,brushRadius:Number(elements['brush-uv-radius'].value)*brushGridScale(currentDocument(project))/4096,brushBlend:brushBlend.value,symmetry:brushSymmetry(),brushColor:ink,brushAssets:project.document?.paint.assets,
      maskValue:maskTarget&&elements['brush-erase'].checked?maskGray(bridge.colorPair('mask').background):bridge.maskInk(),maskTarget,
      layer:layer?{...layer,kind:layer.kind==='pixel'?'paint':'image',channels:{color:true,metallic:false,roughness:false},
        values:{color:ink,metallic:0,roughness:.5}}:null};
  }
  function imageStroke(op,origin,commit){
    const operation=mapOperation(op,origin),sample=origin?.pendingSample;
    function publish(){
      if(!operation){
        strokeQueue.preview(null,origin);
        if(pendingBrushLayer){
          if(!pendingBrushLayer.submitted)pendingBrushLayer=null;
          else syncStrokeControls();
        }
        return;
      }
      if(!origin.newPixel)return commit?strokeQueue.submit(operation,origin):strokeQueue.preview(operation,origin);
      if(project.document?.id!==origin.id||project.imageContext?.documentId!==operation.documentId||
         project.imageContext?.layerId!==operation.layerId||!brushAbove(currentLayer(project)))return;
      const entry=pendingBrushLayer??={id:crypto.randomUUID(),source:imageSelectionOrigin(project),submitted:false};
      if(!stillOnImageSelection(project,entry.source))return;
      if(!entry.submitted)operation.sourceLayerId=operation.layerId;
      operation.layerId=entry.id;
      if(!commit)strokeQueue.preview(operation,origin);
      else{
        const count=strokeQueue.size;
        strokeQueue.submit(operation,origin);
        if(strokeQueue.size>count)entry.submitted=true;
      }
    }
    if(!sample||!operation){publish();return;}
    function apply(clip){
      if(!clip||disposed||project.document?.id!==origin.id||project.document.revision!==origin.revision){
        if(commit&&!disposed)ctx.error(Error('选区为空、已取消或目标修订已变化，未应用该笔触'));
        return;
      }
      Object.assign(operation.stroke,clip);
      publish();
    }
    if(sample.clip)apply(sample.clip);
    else if(commit)void sample.done.then(apply);
  }
  painter=createSurfaceTools({viewport:{},host:controls.dummy,uvHost:stage,elements,settingsKey:'arachne-document-brush:'+ctx.areaId,preserveUnavailableMode:true,stickySample:true,sampleAnyLayer:true,isHandHeld:()=>space||!!nav,uvClip:()=>selection?.pendingSample()?null:selection?.clip(),onIdle:stroke=>{if(stroke)syncStrokeControls();else{sync();syncStrokeSave();}},
    onStrokeLimit:()=>reportClipboard(imageSelectionOrigin(project),'单笔断点已达上限，请抬笔后继续绘制'),
    context:brushContext,uvPixelScale:()=>brushGridScale(currentDocument(project)),uvBounds:()=>documentClip(currentDocument(project)),cloneTool:()=>cloneTool,
    preview:(op,origin)=>imageStroke(op,origin,false),
    commit:(op,origin)=>imageStroke(op,origin,true),sample:sampleImage,place:()=>{}});
  bindGesture(stage,'image.transform',async(value,play,signal,issue)=>{
    if(!project.document.paint.imageDocuments?.[value.document])throw Error('图像文档不存在');
    selectImage(project,{documentId:value.document,layerId:value.ids.at(-1),layerIds:value.ids,
      target:value.mask?'mask':'pixels'},{reveal:true});
    setMode('move');
    await moveTool.replay(value,play,signal,issue);
  });
  bindGesture(canvas,'image.brush',async(value,play,signal,issue)=>{
    const image=project.document.paint.imageDocuments?.[value.document];
    if(!image?.layers?.some(l=>l.id===value.layer))throw Error('找不到笔触所在的图像或图层');
    selectImage(project,{documentId:value.document,layerId:value.layer,layerIds:[value.layer],
      target:value.plane==='mask'?'mask':'pixels'},{reveal:true});
    setMode(value.plane==='mask'?'mask':'paint');
    await painter.replayStroke(value,play,signal,issue);
  });
  const brushBinding=createBrushBinding({project,painter,onApplied:settings=>{
    if(settings.inkColor){bridge.setColor('paint','foreground',settings.inkColor);syncColors();}
    if(settings.brushBlend){brushBlend.value=settings.brushBlend;syncSelectMenu(brushBlend);}
  }});
  selectionControls(elements,parameters,stage);
  elements['uv-ellipse-tool']=button(selectionNames.ellipse);
  elements['uv-polygon-tool']=button(selectionNames.polygon);
  elements['uv-wand-tool']=button(selectionNames.wand);
  elements['uv-color-range-tool']=button(selectionNames.colorRange);
  const selectionModes=el('div','document-selection-modes');
  selectionModes.setAttribute('role','group');
  selectionModes.setAttribute('aria-label','选区模式');
  elements.selectionModes=[
    ['replace','新建选区','marquee',''],
    ['add','添加到选区','marqueeAdd','Shift'],
    ['subtract','从选区减去','marqueeSubtract','Alt / Option'],
    ['intersect','与选区相交','marqueeIntersect','Shift + Alt / Option']
  ].map(([mode,label,icon,shortcut])=>{
    const control=chromeButton(button(label,()=>{}),icon);
    control.dataset.selectionMode=mode;
    control.title=shortcut?label+' · '+shortcut:label;
    selectionModes.append(control);
    return control;
  });
  const wandOptions=el('div','document-wand-options');
  const toleranceField=el('input');
  Object.assign(toleranceField,{type:'number',min:0,max:255,step:1,value:state.wand?.tolerance??32});
  toleranceField.setAttribute('aria-label','魔棒容差');
  toleranceField.dataset.scrubNumber='';toleranceField.dataset.scrubSpeed='1';
  const toleranceLabel=el('label','','容差');toleranceLabel.append(toleranceField);
  const contiguousField=el('input');
  Object.assign(contiguousField,{type:'checkbox',checked:state.wand?.contiguous!==false});
  contiguousField.setAttribute('aria-label','连续区域');
  const contiguousLabel=el('label','','连续区域');contiguousLabel.append(contiguousField);
  const wandSource=choice('魔棒取样来源',[['layer','当前层'],['merged','可见合成']],state.wand?.merged?'merged':'layer',()=>ctx.onChange());
  toleranceField.onchange=contiguousField.onchange=()=>ctx.onChange();
  wandOptions.append(toleranceLabel,contiguousLabel,wandSource);
  const readWand=()=>({tolerance:toleranceField.validity.valid&&Number.isFinite(toleranceField.valueAsNumber)?toleranceField.valueAsNumber:32,
    contiguous:contiguousField.checked,merged:wandSource.value==='merged'});
  const rangeOptions=el('div','document-wand-options');
  const fuzzinessField=el('input');
  Object.assign(fuzzinessField,{type:'number',min:0,max:255,step:1,value:state.colorRange?.tolerance??50});
  fuzzinessField.setAttribute('aria-label','颜色范围模糊度');
  fuzzinessField.dataset.scrubNumber='';fuzzinessField.dataset.scrubSpeed='1';
  fuzzinessField.onchange=()=>ctx.onChange();
  const fuzzinessLabel=el('label','','模糊度');
  fuzzinessLabel.title='提高模糊度可选中更多相近色，并保留过渡';
  fuzzinessLabel.append(fuzzinessField);
  const rangeSource=choice('颜色范围取样来源',[['merged','可见合成'],['layer','当前层']],state.colorRange?.merged===false?'layer':'merged',()=>ctx.onChange());
  rangeOptions.append(fuzzinessLabel,rangeSource);
  const readRange=()=>({tolerance:fuzzinessField.validity.valid&&Number.isFinite(fuzzinessField.valueAsNumber)?fuzzinessField.valueAsNumber:50,
    merged:rangeSource.value==='merged'});
  const invertSelectionButton=button('反选',()=>{});
  invertSelectionButton.title='反选 · Ctrl Shift I / ⌘⇧I';
  invertSelectionButton.setAttribute('aria-keyshortcuts','Control+Shift+I Meta+Shift+I');
  elements['uv-selection-inverse']=invertSelectionButton;
  elements['uv-selection-fill-material'].textContent='填充前景色';
  const featherLabel=el('label','','羽化'),featherInput=el('input');
  Object.assign(featherInput,{type:'number',min:0,max:maxUVFeather,step:1,value:0});
  featherInput.setAttribute('aria-label','选区羽化');
  featherInput.dataset.scrubNumber='';
  featherInput.dataset.scrubSpeed='1';
  featherInput.dataset.scrubSuffix=' px';
  featherLabel.title='按图像像素软化选区边缘';
  featherLabel.append(featherInput);
  elements['uv-selection-feather']=featherInput;
  elements['uv-selection-options'].prepend(selectionModes,wandOptions,rangeOptions,featherLabel);
  const transformOptions=elements['uv-transform-options'];
  transformOptions.classList.add('document-selection-transform');
  // A pointer toggle belongs to the current transform. Return Enter and
  // Escape to the stage, while leaving keyboard navigation on the control.
  for(const id of ['uv-flip-x','uv-flip-y','uv-transform-copy']){
    elements[id].addEventListener('click',event=>{
      if(event.detail&&selection.isTransforming())stage.focus({preventScroll:true});
    },{signal});
  }
  for(const field of transformOptions.querySelectorAll('[data-transform-field]')){
    field.dataset.scrubNumber='';
    const position=field.dataset.transformField==='x'||field.dataset.transformField==='y';
    field.dataset.scrubSpeed=position?'4':'0.5';
  }
  const fitSelectionButton=button('适应选区',()=>{if(fitSelection())stage.focus({preventScroll:true});});
  fitSelectionButton.title='适应选区 · Ctrl Shift 0 / ⌘⇧0';
  fitSelectionButton.setAttribute('aria-keyshortcuts','Control+Shift+0 Meta+Shift+0');
  fitSelectionButton.disabled=true;
  elements['uv-selection-fit']=fitSelectionButton;
  const transformBoundary=button('变换选区边界',()=>{});
  transformBoundary.title='缩放或旋转选区边界，保留图层内容';
  elements['uv-transform-boundary']=transformBoundary;
  const refineMenu=el('details','document-selection-library'),refineSummary=el('summary','','修改选区');
  refineSummary.setAttribute('aria-haspopup','dialog');refineSummary.setAttribute('aria-expanded','false');
  const refinePopup=el('div','document-brush-popup-content document-selection-library-popup');
  refinePopup.setAttribute('role','dialog');refinePopup.setAttribute('aria-label','修改选区');
  const refineRadius=el('input');
  Object.assign(refineRadius,{type:'number',min:1,max:256,step:1,value:state.selectionRefineRadius??12});
  refineRadius.setAttribute('aria-label','修改半径');
  refineRadius.onchange=()=>ctx.onChange();
  const refineLabel=el('label','','半径（像素）');refineLabel.append(refineRadius);refinePopup.append(refineLabel);
  for(const [operation,label] of [['expand','扩展'],['contract','收缩'],['smooth','平滑']])
    refinePopup.append(button(label,()=>{
      if(!refineRadius.validity.valid||!Number.isFinite(refineRadius.valueAsNumber))return;
      void selection.refine(operation,refineRadius.valueAsNumber);
      refineMenu.open=false;stage.focus({preventScroll:true});
    }));
  const selectionBrush=button('从选区创建笔尖',()=>{refineMenu.open=false;void brushTipFromSelection();});
  // Pixel fills use editable brush coverage. A separate solid layer keeps
  // the original alpha mask editable without constraining future strokes.
  function exactFillMask(){
    const board=currentDocument(project),region=selection.snapshot();
    if(!board||!region||writing()||selection.isDragging()||selection.isTransforming())return;
    const mask=selectionMask(region,true,board,project.document.paint.assets);
    if(mask.action!=='createMask')return mask;
  }
  const exactFill=button('新建精确填充层',()=>{
    refineMenu.open=false;
    const mask=exactFillMask();
    if(!mask||!canInsertImage(project))return;
    const origin=imageSelectionOrigin(project),layerId=crypto.randomUUID();
    const base={op:'image',documentId:origin.documentId,layerId};
    const patch=solidBoardLayer(currentDocument(project),'纯色填充',bridge.colorPair('paint').foreground);
    void submitEdit([{...base,action:'addLayer',kind:'shape',...imageInsertion(project),patch},{...base,...mask}],
      origin,()=>selectAddedLayer(project,origin,layerId));
  });
  exactFill.title='以前景色新建纯色图层，用原图透明度或蒙版保留细节';
  exactFill.hidden=true;
  refinePopup.append(exactFill,selectionBrush);
  refineMenu.append(refineSummary,refinePopup);chromeMenu(refineMenu,refinePopup);
  refineMenu.addEventListener('toggle',()=>{
    refineSummary.setAttribute('aria-expanded',String(refineMenu.open));
    if(refineMenu.open){
      exactFill.hidden=!exactFillMask();
      exactFill.disabled=!canInsertImage(project);
      selectionBrush.disabled=brushImageBusy||!selection.clip()||!canCopy(true);
      selectionBrush.title=selectionBrush.disabled?'请先选取包含可见像素的区域':'使用选区内的深色像素创建笔尖';
    }
  },{signal});
  const selectionLibrary=el('details','document-selection-library');
  const selectionSummary=el('summary','','已存选区');
  selectionSummary.setAttribute('aria-haspopup','dialog');
  selectionSummary.setAttribute('aria-expanded','false');
  const libraryPopup=el('div','document-brush-popup-content document-selection-library-popup');
  libraryPopup.setAttribute('role','dialog');
  libraryPopup.setAttribute('aria-label','已存选区');
  const libraryList=el('div','document-selection-library-list');
  const libraryForm=el('form','document-selection-library-form');
  const selectionName=el('input');
  Object.assign(selectionName,{type:'text',placeholder:'选区名称',maxLength:100,required:true});
  selectionName.setAttribute('aria-label','选区名称');
  const saveSelectionButton=el('button','','保存');
  saveSelectionButton.type='submit';
  libraryForm.append(selectionName,saveSelectionButton);
  libraryPopup.append(libraryList,libraryForm);
  selectionLibrary.append(selectionSummary,libraryPopup);
  chromeMenu(selectionLibrary,libraryPopup);
  let selectionListKey='';
  function renderSelectionLibrary(){
    if(!selectionLibrary.open)return;
    const names=currentDocument(project)?.selections??[];
    const busy=writing(),key=JSON.stringify([project.document?.id,project.imageContext?.documentId,names,busy]);
    if(key!==selectionListKey){
      selectionListKey=key;
      libraryList.replaceChildren();
      if(!names.length)libraryList.append(el('span','document-muted','暂无已存选区'));
      for(const saved of names){
        const row=el('div','document-selection-library-row');
        const load=button(saved.name,()=>{
          try{
            const mask=savedSelectionMask(saved,currentDocument(project),project.document.paint.assets);
            if(!selection.loadSelection(saved,mask))return;
          }catch(error){ctx.error(error);return;}
          selectionLibrary.open=false;
          stage.focus({preventScroll:true});
        },'载入选区 '+saved.name);
        const remove=chromeButton(button('删除选区 '+saved.name,()=>{
          const origin=imageSelectionOrigin(project);
          void submitEdit({op:'image',action:'deleteSelection',documentId:origin.documentId,patch:{name:saved.name}},origin);
        }),'trash');
        load.disabled=remove.disabled=busy;
        row.append(load,remove);libraryList.append(row);
      }
    }
    saveSelectionButton.disabled=selectionName.disabled=busy||!selection?.clip();
    selectionName.placeholder=selectionName.disabled?'先在画布上建立选区':'选区名称';
  }
  selectionLibrary.addEventListener('toggle',()=>{
    selectionSummary.setAttribute('aria-expanded',String(selectionLibrary.open));
    if(selectionLibrary.open){renderSelectionLibrary();if(!selectionName.disabled)selectionName.focus();}
  },{signal});
  libraryForm.onsubmit=event=>{
    event.preventDefault();
    const origin=imageSelectionOrigin(project),region=selection.snapshot(),name=selectionName.value.trim();
    if(!region||!name||writing())return;
    const nativeStack=savedSelectionStack(region,currentDocument(project));
    void submitEdit({op:'image',action:'saveSelection',documentId:origin.documentId,...(nativeStack&&{nativeStack}),
      patch:{name,...region}},origin,()=>{selectionName.value='';});
  };
  const coverageToggle=button('覆盖预览',()=>{
    coverageToggle.setAttribute('aria-pressed',String(coverageToggle.getAttribute('aria-pressed')!=='true'));
    edgeTool?.sync();ctx.onChange();
  });
  coverageToggle.setAttribute('aria-pressed',String(state.selectionCoverage===true));
  coverageToggle.title='用半透明红色显示实际选区覆盖，包括羽化边缘';
  elements['uv-selection-options'].append(coverageToggle,invertSelectionButton,fitSelectionButton,transformBoundary,refineMenu,selectionLibrary);
  parameters.append(transformOptions,elements['uv-selection-options'],sampleNotice);
  // Selection writes address exactly one layer. Never use the primary row
  // as an implicit target for a destructive operation on a multi-selection.
  const multipleLayers=()=>project.imageContext?.layerIds?.length>1;
  function blockedPixelEdit(action){
    if(!multipleLayers())return false;
    reportClipboard(imageSelectionOrigin(project),action+'前，请只选择一个图层');
    return true;
  }
  function fillRegion(region,origin,mask,color){
    if(blockedPixelEdit('填充'))return true;
    if(!region||!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision){
      ctx.error(Error('选区为空或编辑目标已变化，未应用填充'));return false;
    }
    const {clip,...shape}=region;
    const op=painter.fillUV(clip,mask?'mask':'material',maskGray(color),shape,{opacity:1,color});
    if(op)void save(op,{...origin,imageDocumentId:origin.documentId});
    return !!op;
  }
  const selectionActions=createSelectionActions({host,enabled:state.selectionActions!==false,selection:()=>selection,
    onChange:ctx.onChange,
    fill:()=>fillRegion(selection.clip(),imageSelectionOrigin(project),colorTarget()==='mask',bridge.colorPair(colorTarget()).foreground),
    maskSelection:reveal=>{
      if(blockedPixelEdit('编辑蒙版'))return;
      const origin=imageSelectionOrigin(project),layer=editableImageLayer(project),region=selection.clip();
      if(!region||!layer?.visible||layer.locked||writing()||selection.isDragging()||selection.isTransforming())return;
      const existing=hasImageLayerMask(layer);
      if(existing&&!layer.maskEnabled)return;
      const {clip:rect,...shape}=region;
      // A mask stroke preserves the original bitmap, gradient, mask space
      // and fractional coverage. No foreground-color or brush state involved.
      const edit=existing?{action:'stroke',target:'mask',stroke:{uv:true,opacity:1,value:Number(reveal),rect,...shape}}:
        selectionMask(selection.snapshot(),reveal,currentDocument(project),project.document.paint.assets);
      void submitEdit({op:'image',documentId:origin.documentId,layerId:layer.id,...edit},
        origin,()=>{if(origin.target!=='mask'&&stillOnImageSelection(project,origin))selectImage(project,{target:'mask'});});
    }});
  selection=bridge.createSelection({pane:stage,canvas,elements,isHandHeld:()=>space||!!nav,
    onSelectionActions:selectionActions.update,
    context:()=>{
      const layer=editableImageLayer(project),origin=imageOrigin(),editable=!!layer&&layer.visible&&!layer.locked&&!writing();
      const pixels=project.imageContext?.target!=='mask';
      const asset=layer?.kind==='image'?(layer.embedded??project.document.paint.assets[layer.asset]):layer?.shape;
      const image=asset?{x:layer.x,y:layer.y,scale:layer.scale,rotation:layer.rotation,
        stretch:layer.stretch,size:[asset.width,asset.height]}:null;
      const doc=currentDocument(project);
      // Selection transforms write one layer. Whole-layer transforms have a
      // separate batch plan and can still act on a multi-layer selection.
      const multi=multipleLayers(),transformReason=multi?'变换选区内容前，请只选择一个图层':
        layer?.locked?'请先解锁图层':layer&&!layer.visible?'请先显示图层':
        layerLockOwner(doc?.layers,layer,'positionLocked')?'图层位置已锁定':
        layer?.alphaLocked?'请先解锁透明像素':undefined;
      return {...origin,id:layer?.id,projectId:origin.id,active:!!doc,interactive:!writing()&&!drawingGesture()&&!nav,image,
        canvasRect:documentClip(doc),canvasSize:doc&&[doc.width,doc.height],editTarget:pixels?'pixels':'mask',
        canSampleLayer:!!layer&&layer.kind!=='adjustment',
        canTransform:editable&&pixels&&!transformReason&&(!!image||layer.kind==='pixel'&&!!(layer.raster||layer.strokes?.length)),
        transformReason,
        pixelWriteReason:multi?'请只选择一个图层':'',
        canClear:editable&&!multi&&pixels&&layer.kind==='pixel'&&!layer.alphaLocked,
        canFillMaterial:editable&&!multi&&pixels&&layer.kind==='pixel',canFillMask:editable&&!multi,hasMask:hasImageLayerMask(layer),maskEnabled:layer?.maskEnabled};
    },
    startLayerTransform:startImageTransform,
    onSelectionDisplay:()=>{if(coverageToggle.getAttribute('aria-pressed')==='true')edgeTool?.sync();},
    activate:()=>{setMode('select');return true;},
    onTransformState:(active,boundary)=>{
      syncToolName(active,boundary);
      const enabled=active&&!boundary;
      if(enabled!==freeTransform){
        freeTransform=enabled;
        live.refresh();
      }
    },selectionMode:state.selectionMode,selectionFeather:state.selectionFeather,onMode:ctx.onChange,onError:ctx.error,
    wandOptions:{host:wandOptions,read:readWand,rangeHost:rangeOptions,readRange,refine:refineMenu},
    requestSelection:async(request,origin,signal,previous)=>{
      const nativeStack=nativeSelectionStack(previous,request,currentDocument(project),project.document.paint.assets);
      if(nativeStack)request={...request,nativeStack};
      const response=await fetch('/api/projects/'+origin.projectId+'/paint/image-select',{method:'POST',signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,revision:origin.revision,documentId:origin.imageDocumentId})});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'无法计算选区');
      if(project.document?.revision===origin.revision)
        rememberSelectionAlpha(result.selection,request,currentDocument(project),project.document.paint.assets);
      return result.selection;
    },
    preview:op=>draft(op),commit:(op,origin)=>save(op,{...origin,id:origin.projectId}),
    fillOperation:(rect,target,value,shape)=>painter.fillUV(rect,target,value,shape,{opacity:1})});
  for(const [id,label,icon,key] of [['uv-select-tool',selectionNames.rect,'marquee','M'],['uv-ellipse-tool',selectionNames.ellipse,'ellipseMarquee','Shift+M'],['uv-lasso-tool',selectionNames.lasso,'drawLasso','L'],['uv-polygon-tool',selectionNames.polygon,'polygonLasso','Shift+L'],['uv-wand-tool',selectionNames.wand,'wand','W'],['uv-color-range-tool',selectionNames.colorRange,'drawColorRange','Shift+W'],['uv-transform-tool','自由变换','drawTransform','Control+T Meta+T'],['surface-orbit','抓手','hand','H'],['surface-paint','画笔','drawBrush','B'],['uv-eraser-tool','橡皮擦','drawEraser','E'],['surface-sample','取样','drawEyedropper','I']]){
    const control=elements[id];control.textContent=label;chromeButton(control,icon,label);
    control.title=label+' · '+key;control.setAttribute('aria-keyshortcuts',key);
  }
  function syncBrushKeys(){
    const keys=bridge.preferences().bindings;
    if(!keys)return;
    for(const [id,title,action] of [['surface-paint','画笔','brush'],['uv-eraser-tool','橡皮擦','eraser'],['surface-orbit','抓手','hand']]){
      elements[id].title=title+' · '+keys[action];elements[id].setAttribute('aria-keyshortcuts',keys[action]);
    }
  }
  syncBrushKeys();
  const cropTool=chromeButton(button('裁剪工具',()=>{
    const doc=currentDocument(project),origin=imageSelectionOrigin(project);
    if(!doc||!canSwitchImage())return;
    sampler.cancel();
    cropDrawing({stage,canvas,doc,signal,choice,onError:ctx.error,commit:async(patch,angle)=>{
      if(!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision)
        throw Error('图像已变化，请重新裁剪');
      const documentId=angle?crypto.randomUUID():origin.documentId,layerId=crypto.randomUUID();
      const operations=[];
      if(angle)operations.push({op:'image',action:'straightenCopy',documentId:origin.documentId,
        newDocumentId:documentId,newLayerId:layerId,patch:{rotation:angle}});
      if(patch.width!==doc.width||patch.height!==doc.height)
        operations.push({op:'image',action:'cropCanvas',documentId,patch});
      await project.commands(operations,origin);
      if(disposed||!stillOnImageSelection(project,origin))return;
      selection.clear();
      if(angle)selectImage(project,{documentId,layerId,layerIds:[layerId],target:'pixels'});
      fitCanvas.click();
    }});
  }),'cropDrawing');
  cropTool.title='裁剪工具 · C';cropTool.setAttribute('aria-keyshortcuts','C');
  const maskTool=chromeButton(button('快速蒙版',()=>{
    if(!canSwitchImage()||!currentDocument(project))return;
    sampler.cancel();
    quickMask({canvas,stage,selection,signal,origin:imageSelectionOrigin(project),doc:currentDocument(project),
      brush:painter.getSettings(),onError:ctx.error});
  }),'quickMask');
  maskTool.title='快速蒙版 · Q';maskTool.setAttribute('aria-keyshortcuts','Q');
  const zoomTool=chromeButton(button('缩放工具',()=>{selection.stop();setMode('zoom');stage.focus({preventScroll:true});}),'search');
  zoomTool.title='缩放工具 · Z · 左右拖动缩放，Alt 单击缩小';
  zoomTool.setAttribute('aria-keyshortcuts','Z');
  const rotateView=chromeButton(button('旋转视图',()=>{selection.stop();setMode('rotateView');stage.focus({preventScroll:true});}),'rotateView');
  rotateView.title='旋转视图 · R · 拖动旋转 · Shift 每 15°';
  rotateView.setAttribute('aria-keyshortcuts','R');
  rotateView.ondblclick=()=>resetOrientation();
  const moveButton=chromeButton(button('移动图层',()=>{
    selection.stop();setMode('move');stage.focus({preventScroll:true});
  }),'move');
  moveButton.title='移动图层 · V · 单击画布选层 · Shift 加选';
  moveButton.setAttribute('aria-keyshortcuts','V');
  const warpButton=chromeButton(button('图层变形',()=>{
    selection.stop();setMode('warp');warpTool.begin();stage.focus({preventScroll:true});
  }),'drawWarp');
  warpButton.title='图层变形 · 斜切、四角扭曲、透视、平滑网格';
  for(const id of ['surface-paint','uv-eraser-tool'])elements[id].title+=' · Control + Option 拖动调节笔尖';
  const edgeButton=chromeButton(button('局部修边',()=>{selection.stop();setMode('refineEdge');stage.focus({preventScroll:true});}),'edgeRefine');
  edgeButton.title='沿当前选区边缘局部收边、扩边或软化';
  const penButton=chromeButton(button('钢笔工具',()=>{selection.stop();setMode('pen');stage.focus({preventScroll:true});}),'penPath');
  penButton.title='钢笔工具 · P';penButton.setAttribute('aria-keyshortcuts','P');
  const textTool=button('文字工具',()=>{selection.stop();setMode('text');});
  chromeButton(textTool,'text');textTool.title='文字工具 · T · 单击文字编辑 · Shift 单击强制新建';textTool.setAttribute('aria-keyshortcuts','T');
  const shapeButton=button('形状工具',()=>{selection.stop();setMode('shape');stage.focus({preventScroll:true});});
  chromeButton(shapeButton,'drawShape');shapeButton.title='形状工具 · U / Shift+U · Shift 等比 · Alt 从中心';
  shapeButton.setAttribute('aria-keyshortcuts','U Shift+U');
  const gradientButton=button('渐变工具',()=>{selection.stop();setMode('gradient');stage.focus({preventScroll:true});});
  chromeButton(gradientButton,'drawGradient');gradientButton.title='渐变工具 · G / Shift+G';gradientButton.setAttribute('aria-keyshortcuts','G Shift+G');
  const bucketButton=button('油漆桶',()=>{selection.stop();setMode('bucket');stage.focus({preventScroll:true});});
  chromeButton(bucketButton,'paintBucket');bucketButton.title='油漆桶 · G / Shift+G · 取样当前像素层';
  bucketButton.setAttribute('aria-keyshortcuts','G Shift+G');
  const cloneButton=button('仿制图章',()=>{
    selection.stop();elements['brush-erase'].checked=false;setMode('clone');stage.focus({preventScroll:true});
  });
  chromeButton(cloneButton,'cloneStamp');
  cloneButton.title='仿制图章 · S · Alt / Option 单击取样';
  cloneButton.setAttribute('aria-keyshortcuts','S');
  function repairTool(name,mode,icon){
    const control=chromeButton(button(name,()=>{
      selection.stop();elements['brush-erase'].checked=false;setMode(mode);stage.focus({preventScroll:true});
    }),icon);
    control.title=name+(mode==='heal'?' · Shift + J · Alt / Option 单击取样':' · J');
    control.setAttribute('aria-keyshortcuts',mode==='heal'?'Shift+J':'J');
    return control;
  }
  const spotButton=repairTool('污点修复画笔','spot','drawSpotRepair'),healButton=repairTool('修复画笔','heal','healBrush');
  installDrawingToolbar(rail,toolList,[
    ['移动与选区',{move:moveButton,rect:elements['uv-select-tool'],ellipse:elements['uv-ellipse-tool'],
      lasso:elements['uv-lasso-tool'],polygon:elements['uv-polygon-tool'],wand:elements['uv-wand-tool'],
      colorRange:elements['uv-color-range-tool'],refineEdge:edgeButton,quickMask:maskTool}],
    ['绘制与修复',{brush:elements['surface-paint'],eraser:elements['uv-eraser-tool'],clone:cloneButton,spot:spotButton,heal:healButton}],
    ['变换',{crop:cropTool,transform:elements['uv-transform-tool'],warp:warpButton}],
    ['填充与取样',{gradient:gradientButton,bucket:bucketButton,sample:elements['surface-sample']}],
    ['路径、文字与形状',{pen:penButton,text:textTool,shape:shapeButton}],
    ['画布导航',{hand:elements['surface-orbit'],rotate:rotateView,zoom:zoomTool}]
  ],{
    marquee:[[elements['uv-select-tool'],'marquee'],[elements['uv-ellipse-tool'],'ellipseMarquee']],
    lasso:[[elements['uv-lasso-tool'],'drawLasso'],[elements['uv-polygon-tool'],'polygonLasso']],
    sample:[[elements['uv-wand-tool'],'wand'],[elements['uv-color-range-tool'],'drawColorRange']],
    repair:[[spotButton,'drawSpotRepair'],[healButton,'healBrush']],
    fill:[[gradientButton,'drawGradient'],[bucketButton,'paintBucket']],
    view:[[elements['surface-orbit'],'hand'],[rotateView,'rotateView']]
  },signal,ctx.error);
  for(const [id,shape] of [['uv-select-tool','rect'],['uv-ellipse-tool','ellipse'],['uv-lasso-tool','lasso'],['uv-polygon-tool','polygon'],['uv-wand-tool','wand'],['uv-color-range-tool','colorRange']]){
    elements[id].addEventListener('click',()=>{
      selectionShape=shape;
      if(shape==='lasso'||shape==='polygon')lassoShape=shape;
      syncToolName();ctx.onChange();
    });
  }
  elements['surface-orbit'].onclick=()=>{selection.stop();setMode('orbit');};elements['surface-paint'].onclick=()=>{
      if(plane()!=='color'){void channels.start();return;}
      selection.stop(true);elements['brush-erase'].checked=false;setMode(project.imageContext?.target==='mask'?'mask':'paint');};elements['uv-eraser-tool'].onclick=()=>{selection.stop(true);elements['brush-erase'].checked=true;setMode(project.imageContext?.target==='mask'?'mask':'paint');};elements['surface-sample'].onclick=()=>{if(project.imageContext?.target!=='mask'){selection.stop();setMode('sample');}};
  const colors=el('div','document-colors'),swatches=el('div','document-color-swatches'),actions=el('div','document-color-actions');
  colors.setAttribute('role','group');colors.setAttribute('aria-label','前景色和背景色');
  const front=el('input','document-color-front'),back=el('input','document-color-back');
  front.type=back.type='color';
  front.setAttribute('aria-label','图像前景色');front.title='图像前景色';
  back.setAttribute('aria-label','图像背景色');back.title='图像背景色';
  swatches.append(front,back);
  for(const [key,label,icon] of [
    ['d','恢复图像黑白','drawDefaultColors'],
    ['x','交换图像前景色和背景色','drawSwapColors']
  ]){
    const action=chromeButton(button(label,()=>colorKey(key)),icon);
    action.setAttribute('aria-keyshortcuts',key.toUpperCase());action.title=label+' · '+key.toUpperCase();
    actions.append(action);
  }
  colors.append(swatches,actions);rail.append(colors);
  brushPalette(stage,{signal,painter,bridge,project,mode:()=>mode,changed:syncColors,
    tools:()=>[['画笔',()=>elements['surface-paint'].click()],['橡皮擦',()=>elements['uv-eraser-tool'].click()],
      ...(colorTarget()==='mask'?[]:[['取样',()=>elements['surface-sample'].click()]]),['抓手',()=>elements['surface-orbit'].click()]]});
  function colorTarget(){return project.imageContext?.target==='mask'?'mask':'paint';}
  function syncColors(){
    const target=colorTarget(),pair=bridge.colorPair(target);
    front.value=pair.foreground;back.value=pair.background;
    for(const input of [front,back]){
      input.toggleAttribute('data-color-gray',target==='mask');
      setWorkingSwatch(input,target==='mask'?null:imageCompositionSpace(currentDocument(project)));
    }
    gradientTool?.sync();colorPanel?.sync();
  }
  front.oninput=()=>{bridge.setColor(colorTarget(),'foreground',front.value);syncColors();};back.oninput=()=>{bridge.setColor(colorTarget(),'background',back.value);syncColors();};
  function colorKey(key){bridge.colorKey(key,colorTarget());syncColors();painter.render();}
  function temporaryHand(){return space||nav&&!nav.rotation&&!nav.scrub&&mode!=='orbit';}
  function toolHints(transforming){
    if(nav){
      if(nav.rotation)return [['Esc','取消旋转'],['Shift','每 15° 吸附']];
      if(nav.scrub)return [['Esc','取消缩放'],['左右拖动','缩放']];
      return [['Esc','取消平移'],['滚轮','缩放']];
    }
    if(space||mode==='orbit'&&!transforming)return [['拖动','平移'],['滚轮','缩放'],['Home','适应画布']];
    if(sampler.pending())return [['Esc','取消取样']];
    if(layoutWaiting)return [['Esc','取消等待']];
    if(layoutTransform)return [['Enter','应用'],['Esc','取消'],['Shift',layoutLinked?'自由缩放':'等比缩放'],['Alt','中心缩放'],['右键','变换菜单']];
    if(transforming)return [['Enter','确认'],['Esc','取消'],['Shift','等比']];
    const size=['[ / ]','笔刷大小'];
    switch(mode){
      case 'zoom':return [['左右拖动','缩放'],['Alt+单击','缩小'],['单击','放大']];
      case 'rotateView':return [['拖动','旋转视图'],['Shift','每 15° 吸附']];
      case 'pen':return penTool?.hints()??[];
      case 'text':return canvasText?.hints()??[];
      case 'refineEdge':return edgeTool?.hints()??[];
      case 'clone':case 'heal':return [['Alt+单击','设置取样点'],size];
      case 'spot':return [size,['拖动','修复污点']];
      case 'sample':return [['单击','取样前景色'],['X','交换前背景色']];
      case 'paint':case 'mask':return [size,...(mode==='paint'?[['Alt','吸色']]:[]),['X','交换前背景色']];
      case 'move':return [...(colorTarget()==='mask'?[]:[['Alt+拖动','复制']]),['Shift','限制方向'],['Esc','取消']];
      default:return [['B','画笔'],['M','选区'],['V','移动'],['X','交换前背景色']];
    }
  }
  function syncToolHints(transforming=selection?.isTransforming()){
    setShortcutHints(shortcutHints,toolHints(transforming||layoutTransform));
  }
  function syncToolName(transforming=selection?.isTransforming(),boundary=selection?.isTransformingBoundary()){
    transforming||=layoutTransform;
    const layer=currentLayer(project);
    const moveName=colorTarget()!=='mask'?'移动图层':layer?.maskLinked===false?'移动蒙版':'移动图层和蒙版';
    moveButton.title=colorTarget()==='mask'?moveName+' (V)，点击链条切换联动':'移动图层 · V · Alt 拖动或方向键复制 · Shift 加选或限制方向 · 双击文字编辑';
    const caption=temporaryHand()?'临时抓手':layoutWaiting?'读取边界…':transforming?(boundary?'变换选区边界':'自由变换'):{zoom:'缩放',orbit:'抓手',rotateView:'旋转视图',move:moveName,warp:'图层变形',paint:elements['brush-erase'].checked?'橡皮擦':'画笔',mask:elements['brush-erase'].checked?'蒙版橡皮擦':'蒙版画笔',select:selectionNames[selectionShape],sample:'取样',refineEdge:'局部修边',pen:'钢笔',text:'文字',gradient:'渐变',bucket:'油漆桶',clone:'仿制图章',heal:'修复画笔',spot:'污点修复画笔',shape:'形状'}[mode];
    editTarget.hidden=!layer;
    if(layer){
      const label=project.imageContext?.target==='mask'?'蒙版':
        mode==='paint'&&!elements['brush-erase'].checked&&brushAbove(layer)?'落笔新建像素层':layer.writeChannel?layer.writeChannel.toUpperCase()+' 通道':'图层内容';
      if(targetLayerName.textContent!==layer.name)targetLayerName.textContent=layer.name;
      if(targetKind.textContent!==label)targetKind.textContent=label;
      editTarget.title=layer.name+' · '+label;
    }
    syncToolHints(transforming);
    if(ctx.root.dataset.statusTool!==caption)ctx.root.dataset.statusTool=caption;
    if(toolName.textContent===caption)return;
    const hand=toolName.textContent==='临时抓手'||caption==='临时抓手';
    toolName.textContent=caption;
    if(!hand)parameters.scrollLeft=0;
    syncParameterEdges();
  }
  let restoringShortcut=false;
  function setMode(next){
    if(canvasText?.isEditing()&&next!==mode)return;
    stopAdjustmentPick();
    const previous=mode;
    if(previous!==next&&!restoringShortcut)sampler.cancel();
    mode=next;showSampleNotice();
    options.toggleAttribute('data-move-tool',next==='move');
    if(next==='bucket'||next==='gradient')fillGroup=next;
    stage.toggleAttribute('data-text-placement',next==='text');
    stage.toggleAttribute('data-rotate-view',next==='rotateView');
    rotateView.setAttribute('aria-pressed',String(next==='rotateView'));
    sampler.activate(next==='sample');
    zoomTool.setAttribute('aria-pressed',String(next==='zoom'));
    stage.toggleAttribute('data-zoom-tool',next==='zoom');
    painter.setMode(['zoom','rotateView','select','move','warp','pen','refineEdge','text','gradient','bucket','shape'].includes(next)?'orbit':next);
    moveButton.setAttribute('aria-pressed',String(next==='move'));
    moveTool?.setActive(next==='move');
    if(previous!==next&&[previous,next].some(tool=>tool==='move'||tool==='warp')&&!pendingMoveWindow)live.refresh();
    warpButton.setAttribute('aria-pressed',String(next==='warp'));
    warpTool?.setActive(next==='warp');
    textTool.setAttribute('aria-pressed',String(next==='text'));
    penButton.setAttribute('aria-pressed',String(next==='pen'));penTool?.setActive(next==='pen');
    edgeButton.setAttribute('aria-pressed',String(next==='refineEdge'));edgeTool?.setActive(next==='refineEdge');
    shapeButton.setAttribute('aria-pressed',String(next==='shape'));
    gradientButton.setAttribute('aria-pressed',String(next==='gradient'));
    bucketButton.setAttribute('aria-pressed',String(next==='bucket'));
    cloneButton.setAttribute('aria-pressed',String(next==='clone'));
    healButton.setAttribute('aria-pressed',String(next==='heal'));spotButton.setAttribute('aria-pressed',String(next==='spot'));
    gradientTool?.setActive(next==='gradient');
    bucketTool?.setActive(next==='bucket');
    cloneTool?.setActive(['clone','heal','spot'].includes(next)?next:'');
    shapeTool?.setActive(next==='shape');
    syncBrushImages();
    syncToolName();
    controls.bar.hidden=!['paint','mask','clone','heal','spot'].includes(next);painter.render();canvasText?.layout();rulers?.sync();layoutBrushOptions();ctx.onChange();
  }
  function setAngle(value){
    angle=Number((((value+180)%360+360)%360-180).toFixed(1));
    layout();
  }
  function resetOrientation(){
    mirror=false;setAngle(0);
  }
  const fitCanvas=button('适应画布',()=>{
    const doc=currentDocument(project);
    [zoom,pan]=fitOrientedCanvasRegion([doc?.width??editingSide,doc?.height??editingSide],
      [stage.clientWidth,stage.clientHeight],[0,0],angle,false);
    zoom/=fitScale();layout();
  });
  const actualSize=button('实际像素',()=>{zoom=1/fitScale();pan=[0,0];layout();});
  fitCanvas.dataset.flow='image.fit';actualSize.dataset.flow='image.actual';
  const viewMenu=el('details','document-brush-popup document-orientation-menu'),viewSummary=el('summary');
  const viewPopup=el('div','document-brush-popup-content document-orientation-popup');
  viewPopup.setAttribute('role','dialog');viewPopup.setAttribute('aria-label','画布视图');
  chromeButton(viewSummary,'rotateView','画布视图');
  viewSummary.setAttribute('role','button');viewSummary.setAttribute('aria-haspopup','dialog');viewSummary.setAttribute('aria-expanded','false');
  const angleField=el('input'),angleLabel=el('label','','视图角度');
  Object.assign(angleField,{type:'number',min:-180,max:180,step:.1,value:angle});
  angleField.setAttribute('aria-label','视图角度');angleField.dataset.scrubNumber='';angleField.dataset.scrubSuffix='°';
  angleField.oninput=()=>{if(Number.isFinite(angleField.valueAsNumber))setAngle(angleField.valueAsNumber);};
  angleLabel.append(angleField);
  const mirrorView=chromeButton(button('水平镜像视图',()=>{mirror=!mirror;layout();}),'mirrorView');
  mirrorView.append('水平镜像视图');
  const resetView=button('复位视图方向',resetOrientation);
  const gamutLabel=el('label','','sRGB 色域警告'),gamutToggle=el('input');
  gamutToggle.type='checkbox';gamutToggle.checked=gamutWarning;
  gamutLabel.title='橙色标出超出 sRGB 的颜色，透明度保留';
  gamutToggle.onchange=()=>{
    gamutWarning=gamutToggle.checked;live.displayChanged();navigatorPanel.refresh(true);updateViewStatus();ctx.onChange();
  };
  gamutLabel.append(gamutToggle);
  const rulerLabel=el('label','','显示标尺 (Ctrl+R)'),rulerCheck=el('input');
  rulerCheck.type='checkbox';
  const guidesLabel=el('label','','显示参考线 (Ctrl+;)'),guidesCheck=el('input');
  guidesCheck.type='checkbox';
  viewPopup.append(angleLabel,mirrorView,resetView,gamutLabel,rulerLabel,guidesLabel,selectionActions.toggle);viewMenu.append(viewSummary,viewPopup);
  viewMenu.addEventListener('toggle',()=>viewSummary.setAttribute('aria-expanded',String(viewMenu.open)),{signal});
  chromeMenu(viewMenu,viewPopup);
  chromeButton(fitCanvas,'fit');fitCanvas.append(el('span','document-fit-label','适应画布'));
  fitCanvas.title='适应画布 · Ctrl 0 / ⌘0';fitCanvas.setAttribute('aria-keyshortcuts','Control+0 Meta+0');
  actualSize.title='实际像素 · Ctrl 1 / ⌘1';actualSize.setAttribute('aria-keyshortcuts','Control+1 Meta+1');
  const rulerToggle=chromeButton(button('标尺',()=>rulers.setVisible(!rulers.visible)),'ruler');
  rulerToggle.classList.add('document-ruler-toggle');
  rulerToggle.title='显示/隐藏标尺 · Ctrl R / ⌘R · 从标尺拖出参考线，右键切换单位';
  rulerToggle.setAttribute('aria-keyshortcuts','Control+R Meta+R');
  const uvToggle=chromeButton(button('原 UV 参考',()=>{}),'grid');
  uvToggle.classList.add('document-uv-toggle');
  const uvOptions=chromeButton(button('UV 参考选项',()=>{}),'chevron');
  uvOptions.classList.add('document-uv-options');
  const uvGuide=createImageUVGuide({submitEdit,writing,options:uvOptions,saved:state.uvGuideTarget,report:ctx.error,image:uvGuideImage,toggle:uvToggle,notice:uvGuideNotice,onChange:ctx.onChange,enabled:state.uvGuide===true,
    read:()=>({doc:project.document,documentId:project.imageContext?.documentId,
      visible:shown&&!!currentDocument(project)&&!project.imageContext?.inspectMask})});
  function openUVBoard(documentId,layerId,selectionName){
    imageView.activate();
    selectImage(project,{documentId,layerId,target:'pixels'},{reveal:true});
    if(project.imageContext?.documentId!==documentId)return;
    uvGuide.restore();
    resetOrientation();fitCanvas.click();
    setMode('paint');
    if(selectionName){
      const saved=currentDocument(project)?.selections?.find(item=>item.name===selectionName);
      const mask=savedSelectionMask(saved,currentDocument(project),project.document.paint.assets);
      if(!saved||!selection.loadSelection(saved,mask))throw Error('已保存 UV 选区，请到绘制工作区从「已存选区」载入');
    }
    stage.focus({preventScroll:true});
  }
  function syncRulerControls(){
    rulerToggle.setAttribute('aria-pressed',String(rulers.visible));
    rulerCheck.checked=rulers.visible;
    guidesCheck.checked=rulers.guidesVisible;
  }
  const rulers=createImageRulers({
    stage,canvas,
    getDocument:()=>currentDocument(project),
    getDocumentId:()=>project.imageContext?.documentId,
    getMode:()=>mode,
    getAngle:()=>angle,
    saved:state.rulers,legacy:state.move,projectId:project.document?.id,
    onChange:()=>{syncRulerControls();ctx.onChange();},
    onError:ctx.error,
    signal
  });
  rulerLabel.append(rulerCheck);guidesLabel.append(guidesCheck);
  rulerCheck.onchange=()=>rulers.setVisible(rulerCheck.checked);
  guidesCheck.onchange=()=>rulers.setGuidesVisible(guidesCheck.checked);
  syncRulerControls();
  const dock=drawingDock({host,signal,toolbar:viewOptions,el,button,state:state.panels,changed:ctx.onChange});
  colorPanel=drawingColors({dock,el,button,project,signal,run,
    read:()=>{
      const mask=colorTarget()==='mask',space=mask?'srgb':imageCompositionSpace(currentDocument(project));
      return {space,gray:mask||isGraySpace(space),color:bridge.colorPair(colorTarget()).foreground};
    },
    apply:hex=>{bridge.setColor(colorTarget(),'foreground',hex);syncColors();painter.render();}
  });
  const compPanel=drawingComps({dock,el,button,project,run,read:()=>currentDocument(project),ready:canSwitchImage});
  navigatorPanel=drawingNavigator({dock,el,button,stage,canvas,signal,
    read:()=>({doc:currentDocument(project),scale:fitScale()*zoom}),
    center:offset=>{pan=offset;layout();},zoom:zoomImageAt,fit:()=>fitCanvas.click()
  });
  viewOptions.append(viewMenu,rulerToggle,uvToggle,uvOptions,fitCanvas,actualSize);
  channels=createChannelPanel({
    el,button,stage,toolbar:viewOptions,signal,report:ctx.error,
    context:()=>({id:project.document?.id+'/'+project.imageContext?.documentId,
      image:currentDocument(project),layer:editableImageLayer(project),graySpace:isGraySpace(imageCompositionSpace(currentDocument(project))),
      mask:project.imageContext?.target==='mask',busy:writing()||drawingGesture()||selection.isTransforming()}),
    change:key=>{
      painter.cancel({preserveMode:true});
      if(key!=='color'&&currentLayer(project)?.writeChannel!==key)setMode('orbit');
      sync();navigatorPanel.refresh(true);
    },
    read:imageChannel=>documentOutput(imageSelectionOrigin(project),{imageChannel},signal),
    async paint(writeChannel){
      const origin=imageSelectionOrigin(project),image=currentDocument(project);
      const top=image.layers.at(-1);
      let layerId=top?.id;
      if(top?.writeChannel!==writeChannel||top.kind!=='pixel'||!top.visible||top.locked||top.parentId){
        layerId=crypto.randomUUID();
        await commandAt(project,origin,{action:'addLayer',kind:'pixel',layerId,
          patch:{writeChannel,name:writeChannel.toUpperCase()+' · 通道绘制'}});
      }
      if(disposed||!stillOnImageSelection(project,origin)||writeChannel!==plane())return;
      selectImage(project,{layerId,layerIds:[layerId],target:'pixels'});
      selection.stop(true);elements['brush-erase'].checked=false;setMode('paint');
      stage.focus({preventScroll:true});
    },
    async replace(writeChannel,file){
      const origin=imageSelectionOrigin(project),layerId=crypto.randomUUID();
      importing=true;
      try{
        await bridge.importDocumentAsset(file,origin,layerId,{writeChannel});
        if(!disposed){selectAddedLayer(project,origin,layerId);setMode('orbit');}
      }finally{importing=false;if(!disposed)sync();}
    }
  });
  function fitSelection(){
    const bounds=selection.bounds();
    if(!bounds||selection.isDragging()||selection.isTransforming())return false;
    const [left,top,right,bottom]=bounds,doc=currentDocument(project);
    const [x,y,fw,fh]=documentFrame(doc),scale=fitScale(),width=extent(),height=scale*doc.height*editingSide/fh;
    const center=[((left+right)/2-(x+fw/2)/editingSide)*width,((top+bottom)/2-(y+fh/2)/editingSide)*height];
    [zoom,pan]=fitOrientedCanvasRegion([(right-left)*width,(bottom-top)*height],
      [stage.clientWidth,stage.clientHeight],center,angle,mirror,.03,16/scale);
    layout();
    return true;
  }
  function drawingGesture(){return painter.isEditing()||bucketTool?.isEditing()||gradientTool?.isEditing()||shapeTool?.isEditing()||moveTool?.isEditing()||warpTool?.isEditing()||canvasText?.isEditing()||penTool?.isEditing()||edgeTool?.isEditing()||rulers?.isDragging();}
  function pointerAngle(event,center){
    return Math.atan2(event.clientY-center[1],event.clientX-center[0])*180/Math.PI;
  }
  stage.addEventListener('pointerdown',event=>{
    if(nav||canvas.hidden||event.target.closest('button,input,select,textarea,.document-rulers,.document-guide-line')||drawingGesture()||selection.isDragging())return;
    const scrubbing=mode==='zoom'&&!space&&event.button===0;
    const rotating=mode==='rotateView'&&!space&&event.button===0;
    const panning=event.button===1||event.button===0&&(space||mode==='orbit'&&!event.target.closest('svg'));
    if(!scrubbing&&!rotating&&!panning)return;
    stage.focus({preventScroll:true});
    nav={pointer:event.pointerId,x:event.clientX,y:event.clientY,pan,initial:{pan,zoom,angle}};
    if(scrubbing){
      const r=stage.getBoundingClientRect();
      nav.scrub={x:event.clientX-r.x-r.width/2,y:event.clientY-r.y-r.height/2,out:event.altKey};
    }
    if(rotating){
      const {center}=canvasCoordinates(canvas);
      nav.rotation={center,start:pointerAngle(event,center),nearCenter:Math.hypot(event.clientX-center[0],event.clientY-center[1])<20};
      compass.hidden=false;layout();
    }
    syncToolName();painter.refreshUVCursor();stage.setPointerCapture(event.pointerId);event.preventDefault();event.stopImmediatePropagation();
  },{capture:true,signal});
  function updateNavigation(event){
    if(nav.scrub){
      const {x,y,out}=nav.scrub,dx=event.clientX-nav.x;
      if(Math.abs(dx)>2)nav.scrub.drag=true;
      if(!nav.scrub.drag&&event.type!=='pointerup')return;
      zoom=nav.initial.zoom;pan=nav.initial.pan;
      zoomImageAt(nav.scrub.drag?2**(dx/160):out?.5:2,x,y);
    }else if(nav.rotation){
      const {center,start,nearCenter}=nav.rotation;
      const value=nav.initial.angle+(nearCenter?(event.clientX-nav.x)*.5:pointerAngle(event,center)-start);
      setAngle(event.shiftKey?Math.round(value/15)*15:value);
    }else{
      pan=canvasDragPan(nav,event);layout();
    }
  }
  let strokePan=null;
  stage.addEventListener('pointermove',event=>{
    if(nav?.pointer===event.pointerId)updateNavigation(event);
    else if(space&&painter.isDrawing()&&painter.pauseDrawing()){
      strokePan??={x:event.clientX,y:event.clientY,pan:[...pan]};
      pan=canvasDragPan(strokePan,event);
      layout();event.preventDefault();
    }
  },{signal});
  function finishNavigation(cancel=false){
    if(!nav)return false;
    const {pointer,initial}=nav;
    nav=null;compass.hidden=true;
    if(cancel){({zoom,pan,angle}=initial);layout();}
    if(selection.hasSelection())selection.render();
    syncToolName();painter.refreshUVCursor();
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    return true;
  }
  for(const name of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(name,event=>{
    strokePan=null;
    if(nav?.pointer!==event.pointerId)return;
    if(name==='pointerup')updateNavigation(event);
    finishNavigation(name!=='pointerup');
  },{signal});
  stage.addEventListener('wheel',event=>{
    event.preventDefault();
    if(nav?.rotation||nav?.scrub||drawingGesture()&&!canvasText.canZoom()&&!painter.pauseDrawing())return;
    const r=stage.getBoundingClientRect(),mode=event.deltaMode,previous=pan;
    zoomImageAt(canvasWheelFactor(event.deltaY,.001,mode,r.height,2),event.clientX-r.x-r.width/2,event.clientY-r.y-r.height/2);
    // The next drag sample (including pointerup) is relative to the drag
    // origin. Carry the wheel's anchor correction into that origin only.
    const drag=nav??strokePan;
    if(drag)drag.pan=drag.pan.map((v,i)=>v+(pan[i]-previous[i]));
  },{passive:false,signal});
  gradientTool=createImageGradientTool({stage,canvas,parameters,signal,settings:state.gradient,onChange:ctx.onChange,
    context:()=>{
      const origin=imageSelectionOrigin(project),layer=editableImageLayer(project);
      const editable=origin.target==='mask'?hasImageLayerMask(layer)&&!layer.locked:
        layer?.kind==='gradient'?!layer.locked:canInsertImage(project);
      return {origin,layer,insertion:imageInsertion(project),colors:bridge.colorPair(colorTarget()),selection:selection.clip(),
        enabled:!!currentDocument(project)&&editable&&!writing()&&!painter.isEditing()&&!selection.isTransforming()&&!nav&&!space};
    },
    preview:operation=>{live.update(operation);project.draft(operation);},
    commit:(operation,origin,added)=>submitEdit(operation,origin,added?()=>selectAddedLayer(project,origin,operation.layerId):undefined)
  });
  function canPaintPixels(){
    const layer=editableImageLayer(project);
    return layer?.kind==='pixel'&&layer.visible&&!layer.locked&&project.imageContext?.target!=='mask'&&!writing()&&
      (plane()==='color'||plane()===layer.writeChannel);
  }
  bucketTool=createImageFillTool({stage,canvas,parameters,signal,settings:state.bucket,onChange:ctx.onChange,
    context:()=>({origin:imageSelectionOrigin(project),layer:currentLayer(project),color:plane()==='color'?bridge.foreground():channels.ink,
      selection:selection.clip(),enabled:canPaintPixels()&&!selection.isTransforming()&&!nav&&!space}),
    preview:operation=>{live.update(operation);project.draft(operation);},
    commit:submitEdit,sample:([u,v])=>sampleImage({u,v},imageOrigin())});
  cloneTool=createImageCloneTool({stage,canvas,parameters,brushPopup,settings:state.clone,context:brushContext,onChange:ctx.onChange,onError:ctx.error});
  moveTool=createImageMoveTool({stage,canvas,parameters,signal,rulers,selection,settings:state.move,
    onTransformState(active,linked,waiting=false){
      if(active===layoutTransform&&layoutLinked===linked&&layoutWaiting===waiting)return;
      layoutTransform=active;layoutLinked=linked;layoutWaiting=waiting;syncToolName();syncBind();
      if(!active)restoreTool();
    },
    async warp(kind,convert){
      if(convert){
        const origin=imageSelectionOrigin(project);
        await commandAt(project,origin,{action:'embedLayer',layerId:origin.layerId,newDocumentId:crypto.randomUUID()});
        if(project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return;
      }
      selection.stop();setMode('warp');warpTool.begin(kind);stage.focus({preventScroll:true});
    },
    context:()=>{
    const image=currentDocument(project),origin=imageSelectionOrigin(project),selected=project.imageContext;
    const ids=(selected?.layerIds??(selected?.layerId?[selected.layerId]:[])).filter(id=>image?.layers.some(layer=>layer.id===id));
    const mask=selected?.target==='mask'?editableImageLayer(project):null;
    const run=matchesMoveRun(moveRun)?moveRun:null;
    const selectedOnly=!!run&&pendingImageEdit===run.tail;
    const reason=writing()&&!selectedOnly?'请等待当前编辑完成':mask?.locked?'请先解锁图层':
      mask&&layerLockOwner(image.layers,mask,'positionLocked')?'图层位置已锁定':'';
    const pixelBounds=run?.pixelBounds??(ids.length===1&&image.layers.find(layer=>layer.id===ids[0])?.kind==='pixel'&&live.preparedPixelBounds(origin));
    return {image:run?.image??image,origin:run?.origin??origin,probeRevision:origin?.revision,pixelBounds,
      pendingMove:selectedOnly?{saved:run.tail,revision:run.revision}:null,
      pickFrame:run?null:live.getFrame(),ids,mask,enabled:!!image&&!reason,reason,space,assets:project.document?.paint.assets??{}};
  },select:(id,extend)=>{
    const current=project.imageContext;
    if(id===null&&!current?.layerId&&!current?.layerIds?.length)return;
    const ids=new Set(extend?(current?.layerIds??(current?.layerId?[current.layerId]:[])):[]);
    if(id!==null){
      if(extend&&ids.has(id)&&ids.size>1)ids.delete(id);else ids.add(id);
    }
    imageView.activate();
    selectImage(project,{layerId:ids.has(id)?id:[...ids].at(-1)??null,layerIds:[...ids],target:'pixels'},{reveal:ids.has(id)});
  },preview:previewMove,continueSelection:()=>{
    if(!matchesMoveRun(moveRun))return false;
    moveRun.dragging=live.continueMove(moveRun.saved,{...moveRun.operation,
      transforms:[{...moveRun.operation.transforms[0],offset:moveRun.offset}]});
    return moveRun.dragging;
  },async commitCopies({operations,layerIds,layerId},origin){
    if(writing()||!stillOnImageSelection(project,origin))throw Error('图层或画板已变化，请重新选择');
    await project.commands(operations,origin);
    if(!disposed&&stillOnImageSelection(project,origin))
      selectImage(project,{layerIds,layerId,target:'pixels'},{reveal:true});
  },commit:commitMove,onError:ctx.error,onChange:ctx.onChange});
  stripResize.observe(parameters.querySelector('.document-layout-options'));
  warpTool=createImageWarpTool({stage,canvas,parameters,signal,context:()=>{
    const layer=editableImageLayer(project),origin=imageSelectionOrigin(project),layerIds=project.imageContext?.layerIds;
    const reason=writing()?'请等待当前编辑完成':origin.target==='mask'?'请先选择图层内容':
      layerIds?.length>1?'请选择一个图层':
      !['image','shape'].includes(layer?.kind)?'请选择图像、文字或形状层':
      layerLockOwner(currentDocument(project).layers,layer,'positionLocked')?'图层位置已锁定':
      layer.locked?'请先解锁图层':!layer.visible?'请先显示图层':'';
    return {layer,origin,layerIds,reason,enabled:!reason,assets:project.document?.paint.assets??{}};
  },preview:operation=>{live.update(operation);project.draft(operation);},
    commit:(operation,origin)=>submitEdit(operation,origin),onError:ctx.error});
  function canCreateShape(){
    return canInsertImage(project)&&project.imageContext?.target!=='mask'&&!writing();
  }
  shapeTool=createImageShapeTool({stage,canvas,parameters,signal,settings:state.shape,onChange:ctx.onChange,
    context:()=>{
      return {origin:imageSelectionOrigin(project),insertion:imageInsertion(project),colors:bridge.colorPair('paint'),
        enabled:canCreateShape()&&!selection.isTransforming()&&!nav&&!space};
    },
    preview:operation=>{live.update(operation);project.draft(operation);},
    commit:(operation,origin)=>submitEdit(operation,origin,()=>selectAddedLayer(project,origin,operation.layerId))
  });
  function canPaste(){
    return !!currentDocument(project)&&!writing()&&!drawingGesture()&&!selection.isDragging()&&!selection.isTransforming()&&!nav;
  }
  function canCopy(merged=false){
    if(!canPaste()||copying)return false;
    if(merged){
      const {layers}=currentDocument(project);
      return layers.some(layer=>layerIsVisible(layers,layer)&&layer.opacity>0&&!['adjustment','group'].includes(layer.kind));
    }
    const layer=editableImageLayer(project);
    return project.imageContext?.target!=='mask'&&!!layer?.visible&&layer.kind!=='adjustment'&&layer.opacity>0;
  }
  function canCut(){
    const layer=editableImageLayer(project);
    return canCopy()&&layer?.kind==='pixel'&&!layer.locked&&!layer.alphaLocked&&!!(layer.raster||layer.strokes?.length)&&!!selection.clip();
  }
  function cutSelection(){
    if(selection.hasSelection()&&blockedPixelEdit('剪切选区内容'))return true;
    if(!canCut())return false;
    const origin=imageSelectionOrigin(project),region=selection.clip();
    clearClipboardNotice();cutting=true;sync();
    status.textContent='正在剪切像素…';
    void run(async()=>{
      const copied=await copyImagePixels(origin,region,{cut:true,doc:currentDocument(project)});
      const current=imageSelectionOrigin(project);
      if(disposed)throw Error('原图层已变化，请重新剪切');
      await commandAt(project,origin,planClipboardEdit({action:'cut',origin,current,region}));
      reportClipboard(origin,'已剪切 '+copied.width+' × '+copied.height+' px');
    }).finally(()=>{cutting=false;if(!disposed)sync();});
    return true;
  }
  function syncClipboard(){
    copy.disabled=!canCopy();paste.disabled=!canPaste()||!canInsertImage(project)||!copiedImage();
    copy.setAttribute('aria-busy',String(copying));
    paste.title=imageCopyPending()?'请在复制完成后粘贴':'粘贴为图像层 · ⌘ / Ctrl + V';
    importButton.disabled=!canPaste()||!canInsertImage(project);
    importButton.setAttribute('aria-busy',String(importing));
    download.disabled=!canPaste()||!!exportRequest;
    download.setAttribute('aria-busy',String(!!exportRequest));
    const doc=currentDocument(project);
    exportOptions.disabled=download.disabled||doc?.colorSpace==='linear';
    exportOptions.title=doc?.colorSpace==='linear'?'数据贴图按原始通道数值导出':'导出选项，含分层 PSD、OpenRaster、SVG 和色彩空间';
    download.title=exportRequest?'正在导出图像…':doc?`导出当前图像 · ${doc.width} × ${doc.height} PNG`:'导出当前图像 PNG';
  }
  async function documentOutput({id,revision,documentId},{outputSpace,profile,proof,exr,imageChannel,pngDepth,comp},signal){
    let outputProfile;
    if(profile){
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();reader.onerror=()=>reject(Error('无法读取 ICC 配置文件'));
        reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(profile.file);
      });
      outputProfile={data,intent:profile.intent,blackPoint:profile.blackPoint};
    }
    const response=await fetch('/api/projects/'+id+'/paint/image-export',{
      method:'POST',headers:{'Content-Type':'application/json'},signal,
      body:JSON.stringify({revision,documentId,outputSpace,outputProfile,proof,exr,imageChannel,pngDepth,comp})
    });
    if(response.status===204)throw Error('图像已变化，请重新选择输出配置');
    if(!response.ok)throw Error((await response.json()).error||'图像输出失败');
    return response.blob();
  }
  async function downloadDocument({outputSpace,profile,exr,pngDepth,layered,retainProfile,keepPlaced}={}){
    const image=currentDocument(project);
    if(!image||exportRequest||!canPaste())return;
    const {id,revision,documentId}=imageSelectionOrigin(project);
    const controller=exportRequest=new AbortController();
    syncClipboard();
    try{
      const onKept=keepPlaced?count=>reportClipboard({id,documentId},'已保留 '+count+' 个原尺寸置入图层的完整范围'):undefined;
      const result=layered?await layeredOutput({id,revision,documentId},layered,controller.signal,retainProfile&&image.colorSpace,onKept):
        await documentOutput({id,revision,documentId},{outputSpace,profile,exr,pngDepth},controller.signal);
      if(controller.signal.aborted)return;
      const url=URL.createObjectURL(result),link=el('a');
      const name=image.name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,'_').replace(/[ .]+$/,'')||'贴图';
      const suffix=exr?'-'+exr.space:profile?'-'+profile.mode.toLowerCase():outputSpace&&outputSpace!==image.colorSpace?'-'+outputSpace:'';
      link.href=url;link.download=name+suffix+(layered?'.'+layered:exr?'.exr':result.type==='image/tiff'?'.tif':'.png');
      host.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),10000);
    }catch(error){
      if(!disposed&&error.name!=='AbortError')ctx.error(error);
    }finally{
      exportRequest=null;
      if(!disposed)syncClipboard();
    }
  }
  function copySelection(merged=false){
    if(!canCopy(merged))return false;
    const origin=imageSelectionOrigin(project),region=selection.clip()||{clip:documentClip(currentDocument(project))};
    clearClipboardNotice();copying=true;syncClipboard();
    const progress=merged?'正在复制可见图层…':'正在复制像素…';
    status.textContent=progress;
    void copyImagePixels(origin,region,{merged,doc:currentDocument(project)}).then(({width,height})=>{
      reportClipboard(origin,`${merged?'已合并复制':'已复制'} ${width} × ${height} px`);
    }).catch(error=>{
      if(!disposed&&error.name!=='AbortError'){status.textContent=error.message;ctx.error(error);}
    }).finally(()=>{
      if(disposed)return;
      copying=false;syncClipboard();
      if(status.textContent===progress)updateViewStatus();
    });
    return true;
  }
  async function importVector(file,origin,options){
    if(file.size>clipboardImageLimit)throw Error('SVG 不能超过 24 MiB');
    const [{svgPlan,chooseUVLayers},source]=await Promise.all([import('./drawing-svg.mjs'),file.text()]);
    if(disposed||!stillOnImageSelection(project,origin))return;
    const text=await chooseUVLayers(source,options?.image,signal);
    if(text===undefined)return;
    if(disposed||!stillOnImageSelection(project,origin))return;
    const {operations,documentId,layerId}=svgPlan(text,file.name,{workingSpace:project.document.paint.workingColorSpace,fonts:project.document.paint.textFonts,...options});
    await project.commands(operations,origin);
    if(!disposed&&stillOnImageSelection(project,origin)){
      selectImage(project,{documentId,layerId,target:'pixels'},{reveal:true});
      const steps=operations[0]?.steps??operations;
      const masks=steps.filter(op=>op.action==='createMask').length;
      const summary=[['shape','路径'],['text','文字'],['image','图片']].flatMap(([kind,label])=>{
        const count=steps.filter(op=>op.kind===kind).length;
        return count?[count+' 个'+label+'图层']:[];
      });
      reportClipboard(imageSelectionOrigin(project),'SVG 已导入为 '+summary.join('、')+
        (masks?'，保留 '+masks+' 个裁剪组蒙版':''));
    }
  }
  async function openPhoto(file){
    if(importing||writing())throw Error('请先结束当前编辑，再打开图像');
    const origin=imageSelectionOrigin(project);
    const format=layeredFormat(file);
    if(format){
      if(!canSwitchImage())throw Error('请先完成当前编辑，再打开分层文件');
      if(!file.size)throw Error('分层文件为空，请检查文件');
      importing=true;syncClipboard();
      try{
        let result=await bridge.openLayeredAsset(file,origin,format);
        if(result.compositeOption){
          if(disposed||project.document?.id!==origin.id)return;
          const action=await chooseEmbeddedComposite(file,result.compositeOption,signal);
          if(action!=='composite'||disposed||signal.aborted)return;
          result=await bridge.openLayeredAsset(file,origin,format,true);
        }
        if(disposed||project.document?.id!==origin.id||!project.document.paint.imageDocuments?.[result.documentId])return;
        const active=project.imageContext?.documentId;
        if(active!==origin.documentId&&active!==result.documentId&&active)return;
        selectImage(project,{documentId:result.documentId,layerId:result.layerId,target:'pixels'},{reveal:true});
        reportClipboard(imageSelectionOrigin(project),(result.composite?'已打开合成副本 ':'已打开分层画板 ')+file.name);
        showLayeredWarnings(result.warnings,signal);
      }finally{importing=false;if(!disposed)sync();}
      return;
    }
    if(isDrawingSVG(file)){
      importing=true;syncClipboard();
      try{await importVector(file,origin);}
      finally{importing=false;if(!disposed)sync();}
      return;
    }
    const prepared=await prepareDrawingImage(file,{preserveProfile:true});
    if(disposed||signal.aborted)return;
    const space=await chooseOpenImageSpace(file,signal,project.document.paint.workingColorSpace);
    if(!space||disposed)return;
    importing=true;syncClipboard();
    try{
      const result=await bridge.openDocumentAsset(prepared.file,origin,prepared.format??'png',space);
      if(disposed||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return;
      selectImage(project,{documentId:result.documentId,layerId:result.layerId,target:'pixels'});
      const label=imageColorSpaces.find(([id])=>id===result.colorSpace)[1];
      reportClipboard(imageSelectionOrigin(project),result.sourceProfile+' → '+label);
    }finally{importing=false;if(!disposed)sync();}
  }
  function importFile(file,position,pixelSize=false){
    if(!canPaste()||!canInsertImage(project))return;
    cancelClipboardRead();
    const origin=imageSelectionOrigin(project),layerId=crypto.randomUUID(),insertion=imageInsertion(project);
    importing=true;
    syncClipboard();
    void run(async()=>{
      if(!origin.documentId)throw Error('请先新建图像');
      if(isDrawingSVG(file))return importVector(file,origin,{documentId:origin.documentId,
        selectedId:origin.layerId,image:currentDocument(project),position});
      const prepared=await prepareDrawingImage(file,{preserveProfile:true});
      if(disposed)return;
      let placement=position??{x:.5,y:.5};
      if(prepared.size&&placement.scale===undefined){
        placement=imageClipboardPlacement(...prepared.size,position?[position.x,position.y]:undefined,
          !pixelSize,pixelSize?currentDocument(project):undefined);
      }
      await bridge.importDocumentAsset(prepared.file,origin,layerId,{...placement,...insertion},prepared.format,pixelSize);
      if(!disposed)selectAddedLayer(project,origin,layerId);
    }).finally(()=>{importing=false;if(!disposed)sync();});
  }
  // Both the application and the system clipboard can still point to
  // the previous copy while a large drawing selection is being rendered.
  function waitForCopy(){
    if(!imageCopyPending())return false;
    reportClipboard(imageSelectionOrigin(project),'请在复制完成后粘贴');
    return true;
  }
  function pasteSelection(inPlace=false){
    if(waitForCopy())return true;
    const entry=copiedImage();
    if(!entry||!canPaste()||!canInsertImage(project))return false;
    try{importFile(entry.file,imageClipboardPaste(entry,project.document.id,project.imageContext?.documentId,inPlace,currentDocument(project)));}
    catch(error){reportClipboard(imageSelectionOrigin(project),error.message);}
    return true;
  }
  // Returning to the same board/layer must not revive a pending desktop read.
  function cancelClipboardRead(){
    if(!clipboardRead)return false;
    clipboardRead=null;clearClipboardNotice();
    return true;
  }
  function pasteSystemImage(){
    if(waitForCopy())return true;
    const read=window.arachneDesktop?.readImageClipboard;
    if(!read||!canPaste()||!canInsertImage(project))return false;
    const target=clipboardRead=imageSelectionOrigin(project);
    clearClipboardNotice();clipboardNotice.textContent='正在读取剪贴板 · Esc 取消';
    void run(async()=>{
      let bytes;
      try{bytes=await read();}
      catch(error){
        if(clipboardRead!==target)return;
        cancelClipboardRead();throw error;
      }
      if(clipboardRead!==target)return;
      cancelClipboardRead();
      if(disposed||!imageView.isActive()||project.document?.revision!==target.revision||!stillOnImageSelection(project,target))return;
      if(bytes)importFile(new File([bytes],'粘贴图像.png',{type:'image/png'}),undefined,true);
      else pasteSelection();
    });
    return true;
  }
  function editCommand(name){
    if(!shown||disposed)return false;
    if(name==='copy')return copySelection();
    if(name==='cut')return cutSelection();
    if(name==='paste'&&typeof window.arachneDesktop?.readImageClipboard==='function')return pasteSystemImage();
    if(name==='selectAll')return !writing()&&!drawingGesture()&&selection.selectAll(selectionShape);
  }
  const stopClipboard=onImageClipboardChange(()=>{cancelClipboardRead();syncClipboard();});
  host.addEventListener('copy',event=>{
    if(!event.target.closest('input,textarea,[contenteditable]')&&copySelection()){
      event.preventDefault();event.stopPropagation();
    }
  },{signal});
  host.addEventListener('cut',event=>{
    if(!event.target.closest('input,textarea,[contenteditable]')&&cutSelection()){
      event.preventDefault();event.stopPropagation();
    }
  },{signal});
  host.addEventListener('paste',event=>{
    if(event.target.closest('input,textarea,[contenteditable]')||!canPaste()||!canInsertImage(project))return;
    if(waitForCopy()){event.preventDefault();event.stopPropagation();return;}
    const file=[...event.clipboardData?.items||[]].filter(item=>item.kind==='file')
      .map(item=>item.getAsFile()).find(acceptsDrawingImage);
    if(file){event.preventDefault();event.stopPropagation();importFile(file,undefined,true);}
    else if(!event.clipboardData?.types.length&&pasteSelection()){event.preventDefault();event.stopPropagation();}
  },{signal});
  function dropPosition(event){const [x,y]=canvasPoint(canvas,event);return x>=0&&x<=1&&y>=0&&y<=1?{x,y}:null;}
  canvasText=createImageCanvasText({stage,canvas,parameters,signal,onHintsChange:syncToolHints,
    context:()=>{
      const layer=editableImageLayer(project),origin=imageSelectionOrigin(project);
      const usable=!!currentDocument(project)&&origin.target!=='mask'&&!space&&!nav&&!bridge.busy()&&
        !pendingImageEdit&&!importing&&!cutting&&!strokeQueue.size&&!selection.isDragging()&&!selection.isTransforming();
      const pending=layerHitChanges.get(project.document);
      return {layer,layers:currentDocument(project)?.layers??[],origin,pendingHit:pending?.documentId===origin.documentId?pending?.write:null,
        active:mode==='text',usable,editable:usable&&layer?.text&&!layer.locked,canInsert:canInsertImage(project),
        color:bridge.foreground(),assets:project.document?.paint.assets??{},fonts:project.document?.paint.textFonts??{},insertion:imageInsertion(project)};
    },
    activate(id){
      imageView.activate();
      selection.stop();
      setMode('text');
      selectImage(project,{layerId:id,layerIds:[id],target:'pixels'},{reveal:true});
    },
    preview:operation=>live.update(operation),materialDraft:operation=>project.draft(operation),
    save:async(origin,layer,placement,text)=>{
      const result=await bridge.saveImageText(origin,layer,placement,text);
      if(!disposed&&!layer)selectAddedLayer(project,origin,result.layerId);
    },
    onChange:()=>{sync();ctx.onChange();bridge.saveStateChanged();},
    openProperties:(origin,layer)=>bridge.openImageText(origin,layer)
  });
  toolList.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button||button===textTool||!canvasText.isEditing())return;
    event.preventDefault();event.stopImmediatePropagation();
    void canvasText.commit().then(ok=>{if(ok&&!disposed&&button.isConnected)button.click();});
  },{capture:true,signal});
  penTool=createDrawingPenTool({stage,canvas,parameters,signal,onHintsChange:syncToolHints,context:()=>{
    const image=currentDocument(project),origin=imageSelectionOrigin(project);
    return {origin,layer:editableImageLayer(project),layers:image?.layers,owner:image?[origin.id,origin.documentId]:null,paths:image?.paths??[],
      enabled:!!image&&!pendingImageEdit&&!bridge.busy()&&!space&&!nav&&!canvasText.isEditing()&&!selection.isTransforming()};
  },
    saveVector:(origin,operations)=>project.commands(operations,origin),
    save:(origin,patch)=>commandAt(project,origin,{action:'savePath',patch}),
    remove:(origin,id)=>commandAt(project,origin,{action:'deletePath',patch:{id}}),
    select:selection.fromPath,onError:ctx.error,onChange:()=>{sync();ctx.onChange();}
  });
  edgeTool=createImageEdgeTool({stage,canvas,parameters,signal,onHintsChange:syncToolHints,settings:state.edgeRefine,context:()=>{
    const layer=editableImageLayer(project),image=currentDocument(project),origin=imageSelectionOrigin(project);
    const usable=!!image&&!bridge.busy()&&!pendingImageEdit&&!space&&!nav&&!strokeQueue.size&&!selection.isTransforming();
    const source=layer&&['image','pixel','shape'].includes(layer.kind)?{layerId:layer.id,origin,region:selection.snapshot()}:null;
    const coverageSource=shown&&mode==='select'&&image&&coverageToggle.getAttribute('aria-pressed')==='true'&&selection.snapshot();
    const history=selection.refinementStatus();
    return {usable,source,coverageSource:coverageSource?{origin,region:coverageSource}:null,hasMask:source&&hasImageLayerMask(layer),canSaveMask:source&&!layerLockOwner(image.layers,layer),
      selection:selection.hasSelection(),canUndo:history.undo,canRedo:history.redo};
  },apply:selection.refineLocal,travel:direction=>selection.travelRefinement(direction),
  loadMask:()=>selection.sampleLayer(currentLayer(project).id,'mask','replace'),
  saveMask:async()=>{
    const layer=currentLayer(project),origin=imageSelectionOrigin(project),region=selection.snapshot();
    const base={op:'image',documentId:origin.documentId,layerId:layer.id};
    const operations=[...(hasImageLayerMask(layer)?[{...base,action:'removeMask'}]:[]),{...base,...selectionMask(region,true,currentDocument(project),project.document.paint.assets)}];
    if(layer.maskLinked===false)operations.push({...base,action:'updateLayer',patch:{maskLinked:false}});
    await project.commands(operations,origin);
  },onError:ctx.error,onChange:()=>{sync();ctx.onChange();}});
  assetDropHint(stage,signal,event=>{
    const transfer=event.dataTransfer,files=transfer?.types.includes('Files');
    if(!hasAssetDrag(transfer)&&!files)return;
    if(files&&[...transfer.items??[]].some(item=>layeredFormat(item)))return {valid:true,message:'松开以新建分层画板'};
    if(!currentDocument(project))return {valid:files,message:files?'松开以新建图像':'请先新建或打开图像'};
    return dropPosition(event)?{valid:true,message:files?'松开以置入图片，PSD 和 ORA 将新建画板':'松开以置入图像图层'}:{valid:false,message:'请移到画布内'};
  });
  stage.addEventListener('drop',event=>{
    const transfer=event.dataTransfer;if(!hasAssetDrag(transfer)&&!transfer?.types.includes('Files'))return;
    event.preventDefault();event.stopPropagation();
    if(transfer.files?.length===1&&layeredFormat(transfer.files[0])){
      const file=transfer.files[0];
      void run(()=>openPhoto(file));return;
    }
    if(!currentDocument(project)){
      const files=[...transfer.files];
      if(files.length===1&&acceptsDrawingImage(files[0]))void run(()=>openPhoto(files[0]));
      else ctx.error(Error('请拖入一张图片以新建图像文档'));
      return;
    }
    const position=dropPosition(event);
    if(!position){ctx.error(Error('请将图片放到画布内'));return;}
    if(transfer.types.includes('Files')){
      const files=[...transfer.files],file=files[0];
      if(files.length!==1||!acceptsDrawingImage(file)){ctx.error(Error('每次可拖入一张图片或一个 SVG、PSD、ORA 文件'));return;}
      importFile(file,position);return;
    }
    const dragged=readAssetDrag(transfer,project.document);if(!dragged){ctx.error(Error('素材所属工程或修订已变化，请重新拖动'));return;}
    const origin=imageSelectionOrigin(project),name=project.document.paint.assets[dragged.id].name;void run(()=>addImageAsset(project,origin,dragged.id,name,position));
  },{signal});
  function travelHistory(direction){
    if(mode==='pen'&&penTool.travel(direction))return true;
    if(mode==='warp'&&warpTool.travel(direction))return true;
    if(mode==='refineEdge'){
      // While either local stack exists, an exhausted direction is a no-op,
      // just like the disabled toolbar button. A new project revision ends it.
      const {undo,redo}=selection.refinementStatus();
      if(undo||redo){
        if(selection.travelRefinement(direction))edgeTool.sync();
        return true;
      }
    }
    if(cutting||drawingGesture()||selection.isDragging()||selection.isTransforming()||nav)return false;
    const id=project.document?.id;
    if(!id)return false;
    const pending=moveTool.pendingNudges()??pendingImageEdit;
    void Promise.all([strokeQueue.flush(),pending??true]).then(([strokes,saved])=>strokes&&saved&&project.document?.id===id&&project.travel(direction)).catch(ctx.error);
    return true;
  }
  function duplicateShortcut(event){
    if(event.shiftKey||event.altKey||!(event.metaKey||event.ctrlKey)||
       (event.code!=='KeyJ'&&event.key.toLowerCase()!=='j'))return false;
    const origin=imageSelectionOrigin(project);
    if(!origin.layerId)return false;
    if(!event.repeat&&!selection.isTransforming())void run(async()=>{
      if(!await strokeQueue.flush()||disposed||!stillOnImageSelection(project,origin))return;
      if(writing())throw Error('请先结束当前编辑');
      const current=imageSelectionOrigin(project),ids=current.layerIds?.length?current.layerIds:[current.layerId];
      const copy=imageCopyPlan(currentDocument(project).layers,current,ids,selection.clip());
      await project.commands(copy.operations,current);
      if(!disposed&&stillOnImageSelection(project,current))
        selectImage(project,{layerId:copy.layerId,layerIds:copy.layerIds,target:'pixels'},{reveal:true});
    });
    return true;
  }
  function combineShortcut(event){
    if(!(event.metaKey||event.ctrlKey)||(event.code!=='KeyE'&&event.key.toLowerCase()!=='e')||
       event.altKey!==event.shiftKey)return false;
    const origin=imageSelectionOrigin(project);
    if(!origin.documentId||origin.target==='mask'&&!event.altKey||writing()||selection.isTransforming())return false;
    const ids=project.imageContext.layerIds??(origin.layerId?[origin.layerId]:[]);
    if(!event.altKey&&!ids.length)return false;
    const action=event.altKey?'stampVisible':ids.length>1?'mergeSelected':'mergeDown';
    if(!event.repeat)void run(()=>combineImageLayers(project,origin,action,ids));
    return true;
  }
  function restoreTool(){
    const previous=returnTool;returnTool=null;
    if(previous)queueMicrotask(()=>{
      if(disposed||mode!=='move'||layoutTransform)return;
      if(previous==='select')selection.choose(selectionShape,{focus:false});
      else setMode(previous);
    });
  }
  function startImageTransform(){
    if(!currentDocument(project))return false;
    if(selection.hasSelection()){
      // Ctrl+T can start with a marquee left by another tool. Give the
      // transform a real selection tool to restore on Apply or Cancel.
      if(mode!=='select'&&!selection.isDragging())selection.choose(selectionShape,{focus:false});
      selection.start();
    }else{
      if(mode!=='move'){returnTool=mode;selection.stop();setMode('move');}
      if(!moveTool.startTransform()&&!layoutTransform)restoreTool();
    }
    return true;
  }
  function holdHand(held){
    space=held;
    stage.toggleAttribute('data-hand-held',held);
    if(selection.hasSelection())selection.render();
    syncToolName();
    painter.refreshUVCursor();
  }
  function toolSnapshot(){
    const erase=elements['brush-erase'].checked;
    return {mode,erase,shape:selectionShape,token:[mode,erase,selectionShape].join('/')};
  }
  const shortcuts=drawingShortcuts({signal,painter,snapshot:toolSnapshot,
    busy:()=>drawingGesture()||!!nav||selection.isDragging(),
    restore:previous=>{
      if(disposed)return;
      elements['brush-erase'].checked=previous.erase;
      // Releasing a held eyedropper key restores the previous tool but still
      // accepts a sample the user requested. An explicit tool change cancels it.
      restoringShortcut=true;
      try{
        selection.stop(true);
        if(previous.mode==='select')selection.choose(previous.shape,{focus:false});
        else setMode(previous.mode);
      }finally{restoringShortcut=false;}
    }
  });
  const staleCanvasDelete=drawingDeleteGuard(host,signal);
  function handleKey(event){
    if(event.defaultPrevented||compositionKey(event)||editingField(event)||event.target.closest('.custom-select'))return false;
    if(staleCanvasDelete(event))return true;
    const key=drawingToolKey(event,bridge.preferences?.()?.bindings),mod=event.ctrlKey||event.metaKey;
    // A held Escape cancels one operation. Repeats must not also clear
    // the restored marquee and turn the next fill into a whole-board edit.
    if(key==='escape'&&event.repeat){event.preventDefault();event.stopPropagation();return true;}
    if(key==='escape'&&(cancelClipboardRead()||finishNavigation(true)||stopAdjustmentPick()||sampler.cancel()||dock.dismiss())){
      event.preventDefault();event.stopPropagation();return true;
    }
    const fromThumbnail=key===' '&&!mod&&!event.altKey&&event.target.closest('.document-layer-select,.document-layer-mask')&&stage.matches(':hover');
    if((key===' '||key==='enter')&&event.target.closest('button,summary')&&!fromThumbnail)return false;
    if(fromThumbnail)stage.focus({preventScroll:true});
    if(canvasText?.isEditing()){
      if(key==='escape'){canvasText.cancel();event.preventDefault();event.stopPropagation();return true;}
      return false;
    }
    if(penTool.key(event)||moveTool.key(event)||warpTool.key(event)){
      event.preventDefault();event.stopPropagation();return true;
    }
    if(selection.isTracing()){
      if(key==='enter')selection.finishTrace();
      else if(key==='backspace'||key==='delete')selection.removeTracePoint();
      else if(key==='escape')selection.cancel();
      else if(key===' '){holdHand(true);}
      event.preventDefault();event.stopPropagation();
      return true;
    }
    if(key==='escape'){
      if(!edgeTool.cancel()&&!painter.cancel({preserveMode:true})&&!bucketTool.cancel()&&!gradientTool.cancel()&&!shapeTool.cancel()&&!selection.cancel())selection.clear();
      event.preventDefault();event.stopPropagation();return true;
    }
    if(key===' '&&painter.isDrawing()&&painter.pauseDrawing()){
      holdHand(true);event.preventDefault();event.stopPropagation();return true;
    }
    if(key===' '&&selection.repositionMarquee(true)){
      event.preventDefault();event.stopPropagation();return true;
    }
    const fillShortcut=(event.altKey!==mod)&&!event.shiftKey&&(key==='backspace'||key==='delete');
    const afterSelection=selection.pendingSample()&&(fillShortcut||!mod&&!event.altKey&&['b','e'].includes(key));
    if(drawingGesture()||selection.isDragging()&&!afterSelection||nav){
      event.preventDefault();event.stopPropagation();return true;
    }
    if(duplicateShortcut(event)||combineShortcut(event)){
      event.preventDefault();event.stopPropagation();return true;
    }
    const toolKey=!mod&&!event.altKey&&['b','e','h','i','r','s','j','v','z'].includes(key);
    if(toolKey&&event.repeat){event.preventDefault();return true;}
    const before=toolKey?toolSnapshot():null;
    let handled=true;
    if(['paint','mask','clone','heal','spot'].includes(mode)&&shortcuts.number(event)){
      syncToolName();
    }else if(fillShortcut){
      const sample=selection.pendingSample(),origin=imageSelectionOrigin(project);
      const mask=colorTarget()==='mask',slot=event.altKey?'foreground':'background',color=bridge.colorPair(colorTarget())[slot];
      const fill=region=>fillRegion(region,origin,mask,color);
      if(selection.isTransforming())handled=false;
      else if(sample)void sample.done.then(fill);
      else handled=fill(selection.clip()||{clip:documentClip(currentDocument(project))});
    }else if(mod&&!event.altKey){
      if(key==='c')handled=copySelection(event.shiftKey);
      else if(key==='x'&&!event.shiftKey)handled=cutSelection();
      else if(key==='v'&&event.shiftKey)handled=pasteSelection(true);
      else if(key==='i'&&event.shiftKey)handled=selection.invert();
      else if(key==='i'){
        const layer=editableImageLayer(project);
        handled=project.imageContext?.target==='mask'&&hasImageLayerMask(layer)&&!layer.locked&&
          (!!pendingImageEdit||strokeQueue.saving||!bridge.busy())&&!selection.isTransforming();
        if(handled){
          const origin=imageSelectionOrigin(project),previous=pendingImageEdit,strokes=strokeQueue.flush();
          void run(async()=>{
            if((previous&&!await previous)||!await strokes||disposed)return;
            const current=imageSelectionOrigin(project);
            if(current.id!==origin.id||current.documentId!==origin.documentId||current.layerId!==origin.layerId||current.target!=='mask')return;
            await submitEdit({op:'image',action:'invertMask',documentId:current.documentId,layerId:current.layerId},current);
          });
        }
      }
      else if(key==='z')travelHistory(event.shiftKey?'redo':'undo');
      else if(key==='a')selection.selectAll(selectionShape);
      else if(key==='d'&&event.shiftKey)handled=selection.reselect();
      else if(key==='d')selection.clear();
      else if(key==='t')handled=startImageTransform();
      else if(key==='r'&&!event.shiftKey){rulers.setVisible(!rulers.visible);}
      else if((key===';'||event.code==='Semicolon')&&!event.shiftKey){rulers.setGuidesVisible(!rulers.guidesVisible);}
      else if(event.code==='Digit0'&&event.shiftKey)handled=fitSelection();
      else if(key==='0')fitCanvas.click();
      else if(key==='1')actualSize.click();
      else if(['=','+','-'].includes(key)){
        zoomImageAt(key==='-'?.8:1.25);
      }else handled=false;
    }else if(mod&&event.altKey&&(event.code==='KeyG'||key==='g')&&!event.shiftKey){
      const image=currentDocument(project),layer=currentLayer(project),index=image?.layers.indexOf(layer);
      handled=!!layer&&!layerLockOwner(image.layers,layer)&&!writing()&&!selection.isTransforming()&&!!imageClippingBase(image.layers,index);
      if(handled){
        const origin=imageSelectionOrigin(project);
        void run(()=>commandAt(project,origin,{action:'setClipping',layerId:layer.id,clipped:!layer.clipped}));
      }
    }else if(event.altKey)handled=false;
    else if(key==='home'){(event.shiftKey?overview:fitCanvas).click();}
    else if(key===' '){holdHand(true);}
    else if(key==='m'){
      const elliptical=selectionShape==='ellipse';
      const tool=event.shiftKey!==elliptical?'uv-ellipse-tool':'uv-select-tool';
      elements[tool].click();
    }
    else if(key==='l')elements[(lassoShape==='polygon')!==event.shiftKey?'uv-polygon-tool':'uv-lasso-tool'].click();
    else if(key==='v'){moveButton.click();}
    else if(key==='t')textTool.click();
    else if(key==='p')penButton.click();
    else if(key==='u'&&!shapeButton.disabled){shapeButton.click();if(event.shiftKey)shapeTool.cycle();}
    else if(key==='g'){
      const next=(fillGroup==='bucket')!==event.shiftKey?bucketButton:gradientButton;
      const fallback=next===bucketButton?gradientButton:bucketButton;
      handled=!next.disabled||!fallback.disabled;
      if(handled)(next.disabled?fallback:next).click();
    }
    else if(key==='enter'&&selection.isTransforming())void selection.apply();
    else if(key==='b')elements['surface-paint'].click();
    else if(key==='e')elements['uv-eraser-tool'].click();
    else if(key==='s'&&!cloneButton.disabled)cloneButton.click();
    else if(key==='j'&&!spotButton.disabled)(event.shiftKey?healButton:spotButton).click();
    else if(key==='w')elements[event.shiftKey?'uv-color-range-tool':'uv-wand-tool'].click();
    else if(key==='c'&&!event.shiftKey){if(!event.repeat)cropTool.click();}
    else if(key==='q'&&!event.shiftKey){if(!event.repeat)maskTool.click();}
    else if(key==='z')zoomTool.click();
    else if(key==='h')elements['surface-orbit'].click();
    else if(key==='r')rotateView.click();
    else if(key==='i')elements['surface-sample'].click();
    else if(key==='x'||key==='d')colorKey(key);
    else if(key==='['||key===']')painter.adjustRadius(key==='['?-1:1,true);
    else if(key==='delete'||key==='backspace')handled=(selection.hasSelection()&&blockedPixelEdit('清除选区内容'))||selection.erase();
    else{
      const arrows={arrowleft:[-1,0],arrowright:[1,0],arrowup:[0,-1],arrowdown:[0,1]};
      handled=!!arrows[key]&&selection.nudge(...arrows[key],event.shiftKey?10:1);
    }
    if(handled){
      if(before)shortcuts.begin(event,before);
      event.preventDefault();event.stopPropagation();
    }
    return handled;
  }
  host.addEventListener('keydown',handleKey,{signal});
  window.addEventListener('keydown',event=>{
    if(!event.repeat&&event.key==='Shift')painter.shiftPreview(true);
  },{signal});
  window.addEventListener('keyup',event=>{
    if(event.key==='Shift')painter.shiftPreview(false);
  },{signal});
  host.addEventListener('keyup',event=>{
    if(event.key!==' ')return;
    if(selection.repositionMarquee(false)){event.preventDefault();event.stopPropagation();return;}
    strokePan=null;holdHand(false);
  },{signal});
  window.addEventListener('blur',()=>{
    cancelClipboardRead();strokePan=null;holdHand(false);finishNavigation(true);sampler.cancel();edgeTool.cancel();penTool.cancelDrag();
    bucketTool.cancel();gradientTool.cancel();shapeTool.cancel();moveTool.cancel();warpTool.cancel();
    painter.cancel({preserveMode:true});selection.cancel();
    // A held shortcut can only restore its tool after the gesture ends.
    // The pointer may be released outside this window.
    shortcuts.release();
  },{signal});
  stage.addEventListener('dblclick',event=>{
    if(mode!=='move'||event.altKey||(event.target!==canvas&&event.target!==stage)||writing()||moveTool.isEditing()||!currentDocument(project))return;
    const bounds=canvas.getBoundingClientRect();
    if(event.clientX<bounds.left||event.clientX>=bounds.right||event.clientY<bounds.top||event.clientY>=bounds.bottom)return;
    const origin=imageSelectionOrigin(project),point=canvasPoint(canvas,event);
    if(point.some(value=>value<0||value>1))return;
    if(canvasText.editAt(point)){event.preventDefault();event.stopPropagation();return;}
    if(!currentDocument(project).layers.some(l=>l.embedded))return;
    void run(async()=>{
      const response=await fetch('/api/projects/'+origin.id+'/paint/image-layout-probe',{method:'POST',signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:origin.revision,documentId:origin.documentId,point,layerIds:[],resolution:512,nativePixel:true})});
      if(response.status===204||disposed)return;
      const result=await response.json();
      if(!response.ok)throw Error(result.error);
      if(project.document?.id===origin.id&&project.document.revision===origin.revision&&project.imageContext?.documentId===origin.documentId)
        openEmbeddedSource(project,currentDocument(project).layers.find(l=>l.id===result.hit));
    });
  },{signal});
  let geometryKey='';
  const resize=new ResizeObserver(layout);resize.observe(stage);resize.observe(parameters);
  function syncImageActions(image,c,layer){
    syncDocumentSwitch();
    const doc=project.document;
    backToParent.disabled=writing();backToParent.title='返回 '+(doc.paint.imageDocuments?.[c?.sourceTrail?.at(-1)?.documentId]?.name??'原稿');
    gamutLabel.hidden=!canWarnGamut();
    create.disabled=writing();
    create.title=create.disabled?imageSwitchReason():'新建图像';
    dimensions.disabled=!image||writing();
    cropTool.disabled=maskTool.disabled=!image||writing();
    host.toggleAttribute('data-mask-shortcut',!!image);syncSelectMenu(dimensions);
    syncBind();textTool.disabled=!image||writing()||c?.target==='mask'||(!canInsertImage(project)&&!(layer?.text&&!layerLockOwner(image.layers,layer)));
    const locked=layer&&layerLockOwner(image.layers,layer);
    gradientButton.disabled=!image||writing()||(c?.target==='mask'||layer?.kind==='gradient'?!!locked:!canInsertImage(project));
    bucketButton.disabled=cloneButton.disabled=healButton.disabled=spotButton.disabled=!canPaintPixels();
    cloneButton.title=cloneButton.disabled?'请选择可编辑的像素层，或新建像素层后仿制':'仿制图章 · S · Alt / Option 单击取样';
    for(const control of [healButton,spotButton])if(control.disabled)control.title='请选择可编辑的像素层，或新建像素层后修补';
    else control.title=control.getAttribute('aria-label')+(control===healButton?' · Shift + J · Alt / Option 单击取样':' · J');shapeButton.disabled=!canCreateShape();
    penButton.disabled=!image||!!pendingImageEdit||bridge.busy();
  }
  const tabs=createDocumentTabs({host,view:imageView,saved:state.imageTabs,canSwitch:canSwitchImage,
    select:target=>selectImage(project,target),onChange:ctx.onChange,
    readPose:()=>({zoom,pan:[...pan],angle,mirror}),
    restorePose:pose=>{
      zoom=pose?.zoom??1;pan=pose?.pan??[0,0];angle=pose?.angle??0;mirror=pose?.mirror??false;
      geometryKey='';
    }
  });
  function sync(reselect=false){
    if(disposed||!shown||!project.document)return;const doc=project.document;
    if(clipboardRead&&(clipboardRead.revision!==doc.revision||!stillOnImageSelection(project,clipboardRead)))cancelClipboardRead();
    compPanel.sync();
    brushBinding.sync(reselect);
    syncBrushImages();
    if(restoredProject!==doc.id){
      restoredProject=doc.id;
      compressedTip=null;
      let saved;
      try{saved=JSON.parse(localStorage.getItem('arachne-image-selection:'+doc.id));}catch{}
      const draft=journal.read(doc.id);
      if(strokeQueue.restore(doc.id,draft)){
        const [,documentId,layerId,target]=draft.target;
        const layers=doc.paint.imageDocuments?.[documentId]?.layers;
        const source=draft.pending[0]?.operation?.sourceLayerId;
        if(layers?.some(item=>item.id===layerId))saved={documentId,layerId,target};
        else if(source&&layers?.some(item=>item.id===source)){
          saved={documentId,layerId:source,target,layerIds:[source]};
          pendingBrushLayer={id:layerId,source:{...saved,id:doc.id},submitted:true};
        }
        queueMicrotask(()=>{if(!disposed)syncStrokeSave();});
      }
      if(saved?.documentId&&(!project.imageContext||strokeQueue.failure))project.selectImage(saved);
    }
    const documentId=tabs.sync(doc,project.imageContext);
    if(project.imageContext?.documentId!==documentId){
      project.selectImage({documentId,layerId:null,target:'pixels'});return;
    }
    const image=currentDocument(project);
    const c=project.imageContext,layer=currentLayer(project);
    const cleared=c?.layerId===null&&c?.layerIds?.length===0;
    if(image&&image.layers.length&&!layer&&!cleared){
      selectImage(project,{layerId:image.layers.at(-1).id,target:'pixels'});return;
    }
    if(c?.target==='mask'&&!hasImageLayerMask(layer)){
      selectImage(project,{target:'pixels'});return;
    }
    // Select All in the layer stack can keep the same active layer ID.
    if(freeTransform&&c?.layerIds?.length>1)selection.cancel();
    const imageKey=JSON.stringify([doc.id,c?.documentId,c?.layerId,c?.target]);if(lastImage!==imageKey){
      const first=lastProject!==doc.id,targetChanged=!first&&lastTarget!==c?.target;
      let next=mode;
      if(c?.target==='mask'&&!['gradient','move','select'].includes(mode)&&(mode==='paint'||targetChanged||first&&!state.tool))next='mask';
      else if(c?.target!=='mask'&&mode==='mask')next='paint';
      sampler.cancel();shortcuts.reset();clearClipboardNotice();lastImage=imageKey;lastTarget=c?.target;lastProject=doc.id;
      bucketTool.cancel();gradientTool.cancel();shapeTool.cancel();painter.cancel({preserveMode:true});
      // Creating a mask can switch the target while the edit is still
      // pending. Keep the selection tool armed even if choose() is busy.
      if(next==='select')selection.cancel();else selection.stop();
      setMode(next);
      if(next==='select')selection.choose(selectionShape,{focus:false});
      if(imageView.isActive())remember(project);
    }
    const documents=Object.entries(doc.paint.imageDocuments??{}),optionsKey=JSON.stringify([doc.id,documents.map(([id,d])=>[id,d.name])]);if(pickerOptionsKey!==optionsKey){pickerOptionsKey=optionsKey;picker.replaceChildren(new Option('选择图像文档',''),...documents.map(([id,d])=>new Option(d.name,id)));}
    const next=JSON.stringify([doc.id,doc.revision]);if(sourceKey!==next){sourceKey=next;syncDestination();}else if(destinationDocument!==c?.documentId)syncDestination();
    picker.value=c?.documentId||'';syncSelectMenu(picker);
    backToParent.hidden=!c?.sourceTrail?.length;
    channels.sync();syncImageActions(image,c,layer);
    if(adjustmentPick&&!currentAdjustmentPick(adjustmentPick))stopAdjustmentPick();
    bucketTool.sync();cloneTool.refresh();shapeTool.sync();moveTool.layout();warpTool.layout();canvasText.layout();penTool.layout();edgeTool.sync();
    // Undoing the last open image hides its focused canvas. Keep shortcuts in
    // this editor so Redo can restore the image even after the empty state paints.
    if((!image&&document.activeElement===canvas)||(image&&empty.contains(document.activeElement)))stage.focus({preventScroll:true});
    empty.hidden=!!image;canvas.hidden=!image;
    if(!image)navigatorPanel.refresh(true);
    const geometry=image?[image.width,image.height,...documentFrame(image)].join(','):'';
    if(geometry!==geometryKey){geometryKey=geometry;layout();}
    if(!image){live.clear();previewCaption='';status.textContent='';delete stage.dataset.previewSize;delete stage.dataset.previewRevision;}
    const pixelReason=multipleLayers()?'请只选择一个图层':'';
    elements['uv-selection-erase'].title=pixelReason||'清除当前图层选区内容 · Delete';
    elements['uv-selection-fill-material'].title=pixelReason||'填充前景色';
    elements['uv-selection-fill-mask'].title=pixelReason||'填充蒙版';
    ctx.title.textContent=image?image.name+'　'+(plane()==='color'?'RGBA':plane().toUpperCase()):'';syncToolName();painter.render();selection.sync();renderSelectionLibrary();syncColors();syncClipboard();syncStrokePreview();
    if(!matchesMoveRun(moveRun)){moveRun=null;if(!pendingMoveWindow)live.refresh();}
    brushTiles.prepare();uvGuide.sync();rulers.sync();
  }
  const unsub=project.subscribe(event=>{
    // The matching save finishes this editor's sync immediately after the
    // receipt. Do not rebuild it between publishing and promoting its pixels.
    if(event.imageLayout&&pendingImageEdit&&matchesMoveRun(moveRun))return;
    if(event.imageLayout&&mode==='paint'&&shown&&brushPreview.length){
      const mark=strokeQueue.confirmedOperation(project.document.revision);
      const target=project.imageContext;
      // This editor's own standalone stroke cannot change the layer tree,
      // assets or geometry. Other canvases and external revisions still sync.
      if(mark&&mark.documentId===target?.documentId&&mark.layerId===target.layerId&&target.target!=='mask'){
        syncStrokePreview();brushTiles.prepare();uvGuide.sync();
        return;
      }
    }
    sync(event.kind==='resource');
  });
  sync();if(mode==='select')selection.choose(selectionShape,{focus:false});else setMode(mode);
  return {kind:'image',drawingDock:dock,sync,handleKey,followMaterial,openUVBoard,openPhotoFile(){if(!importing&&!writing())openInput.click();},travelHistory,getBrushSettings:()=>painter.getSettings(),setBrushSettings:settings=>painter.setSettings(settings),preferencesChanged:()=>{syncBrushKeys();live.preferencesChanged();},activate(){imageView.activate();project.setEditorDomain('image');},getState:()=>({brushBlend:brushBlend.value,symmetry:symmetry.value,sectors:Number(sectors.value),panels:dock.state(),sampling:sampler.state(),zoom,pan,angle,mirror,gamutWarning,uvGuide:uvGuide.enabled,uvGuideTarget:uvGuide.target,rulers:rulers.getState(),tool:mode,edgeRefine:edgeTool.getState(),selectionTool:selectionShape,lassoShape,selectionMode:selection.getCombination(),selectionFeather:selection.getFeather(),selectionCoverage:coverageToggle.getAttribute('aria-pressed')==='true',wand:readWand(),colorRange:readRange(),selectionRefineRadius:refineRadius.valueAsNumber,gradient:gradientTool.getState(),bucket:bucketTool.getState(),clone:cloneTool.getState(),shape:shapeTool.getState(),move:moveTool.getState(),fillGroup,eraser:elements['brush-erase'].checked,channel:channel.value,imageSelections:imageView.getState(),imageTabs:tabs.getState(),boardLayouts:Object.fromEntries(boardLayouts),selectionActions:selectionActions.enabled()}),isEditing:()=>!!pendingImageEdit||channels.pending||importing||cutting||strokeQueue.size>0||drawingGesture()||selection.isDragging()||selection.isTransforming(),
    strokeSaveStatus:()=>({pending:strokeQueue.size,saving:strokeQueue.saving,failure:strokeQueue.failure}),
    flushStrokeSave:()=>strokeQueue.flush(),pendingStrokeWrite:strokeQueue.pendingWrite,retryStrokeSave,
    imageSwitchReason,hasDrawingSelection:()=>!!selection.clip(),
    editCommand,canCopyMerged:()=>canCopy(true),copyMerged:()=>copySelection(true),
    canCut,cutSelection,pasteSystemImage,canPasteInPlace:()=>canPaste()&&canInsertImage(project)&&!!copiedImage(),pasteInPlace:()=>pasteSelection(true),
    getSelection(origin,{waitForSample=false,forMask=false}={}){
      if(!shown||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return null;
      const pending=selection.pendingSample();
      if(waitForSample&&pending)return forMask?pending.done.then(clip=>{
        const snapshot=selection.snapshot();
        return clip&&snapshot?.coverage===clip.coverage?snapshot:null;
      }):pending.done;
      return !selection.isDragging()&&!selection.isTransforming()?(forMask?selection.snapshot():selection.clip()):null;
    },
    editCanvasText(origin,layerId){
      if(!shown||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId||
         writing()||drawingGesture()||selection.isTransforming())return false;
      const image=currentDocument(project),layer=image?.layers.find(item=>item.id===layerId);
      return !!layer?.text&&layerIsVisible(image.layers,layer)&&!layerLockOwner(image.layers,layer)&&canvasText.editLayer(layer);
    },
    commitCanvasText(){
      if(canvasText.isEditing())return canvasText.commit();
    },
    sampleLayerSelection(origin,layerId,source,operation){
      if(!shown||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId||writing())return false;
      imageView.activate();
      if(mode!=='select'&&!selection.choose(selectionShape,{focus:false}))return false;
      return selection.sampleLayer(layerId,source,operation);
    },
    pickAdjustmentColor(origin,apply){
      if(!shown||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId||
         writing()||drawingGesture()||selection.isDragging()||selection.isTransforming())return false;
      imageView.activate();
      if(project.imageContext?.layerId!==origin.layerId||project.imageContext?.target==='mask')
        selectImage(project,{layerId:origin.layerId,target:'pixels'});
      stopAdjustmentPick();
      adjustmentPick={origin,apply,controller:new AbortController(),sampling:false};
      stage.setAttribute('data-adjustment-pick','');
      stage.focus({preventScroll:true});
      showSampleNotice('在画布点击取色，Esc 取消');
      return true;
    },
    previewAdjustment(origin,operation){
      if(shown&&project.document?.id===origin.id&&project.imageContext?.documentId===origin.documentId&&
         (!operation||project.document.revision===origin.revision)&&!drawingGesture())
        live.update(operation);
    },
    preserveDrawingZoom(){
      // Fit mode follows the available space. A manual zoom stays at the same pixel scale.
      if(zoom===1||!shown)return;
      const scale=fitScale()*zoom;
      return ()=>{zoom=scale/fitScale();layout();};
    },
    setVisible(visible){
      if(shown===visible)return;
      shown=visible;live.setVisible(visible);
      uvGuide.sync();
      if(!visible){cancelClipboardRead();rulers.cancelDrag();stopAdjustmentPick();sampler.cancel();edgeTool.cancel();penTool.cancelDrag();canvasText.cancel();bucketTool.cancel();gradientTool.cancel();shapeTool.cancel();moveTool.cancel();warpTool.cancel();}
      if(visible)sync();
    },
    dispose(){disposed=true;clipboardRead=null;host.removeAttribute('data-mask-shortcut');clearClipboardNotice();stopAdjustmentPick();exportRequest?.abort();exportMenu.dispose();unsub();stopClipboard();bucketTool.cancel();gradientTool.cancel();cloneTool.dispose();shapeTool.cancel();moveTool.dispose();warpTool.cancel();imageView.dispose();life.abort();painter.dispose();brushBinding.dispose();selection.dispose();brushTiles.dispose();live.dispose();uvGuide.dispose();rulers.dispose();resize.disconnect();stripResize.disconnect();},setPaintMode(next){setMode(next);}};
}

export function createImagePanel(type,ctx){
  ctx.root.dataset.layerDomain='image';
  const {host,project}=ctx,tools=el('div','editor-toolbar'),body=el('div','document-panel editor-scroll'),error=el('output','editor-message');
  headerControls(ctx,tools);
  const rail=ctx.categoryRail?layerRail(ctx,'图像',[
    ['layer','图层','fillLayer'],['transform','变换','drawTransform'],['mask','蒙版','mask'],
    ['blend','混合','gradient'],['styles','图层样式','star']
  ],body):null;
  (rail?.main??host).append(body,error);
  // Property writes advance the same revision held by canvas drafts. Check
  // at invocation time: opening an inline editor need not rebuild this panel.
  const run=fn=>Promise.resolve().then(()=>{
    if(disposed)return;
    if(type==='properties'&&ctx.imageSwitchReason?.())throw Error('请先完成或取消当前画布操作');
    return fn();
  }).catch(e=>{error.textContent=e.message;ctx.error(e);});
  let adjustmentEditing=null,curveEditor=null,curveChannel=ctx.state?.curveChannel,curveSelection=null;
  const adjustmentBankTargets=new Map(),blendIfOpen=new Map(),blendNumbersOpen=new Map();
  let toneBands=[];
  function cancelToneBands(){const bands=toneBands;toneBands=[];for(const band of bands)band.cancel();}
  function clearAdjustment(owner){
    if(adjustmentEditing?.owner!==owner)return;
    const {origin}=adjustmentEditing;adjustmentEditing=null;
    ctx.imageAdjustment?.(owner,origin,null);
  }
  function previewLayerPatch(layer,patch){
    const owner={};
    return (value,origin)=>{
      if(value===null){clearAdjustment(owner);return;}
      if(!layer||!origin?.id)return;
      adjustmentEditing={owner,origin};
      ctx.imageAdjustment?.(owner,origin,{op:'image',action:'updateLayer',documentId:origin.documentId,layerId:layer.id,patch:patch(value)});
    };
  }
  function addControl(parent,label,type,value,change,extra={},preview){
    const row=el('label','document-property',label),input=el('input');
    Object.assign(input,{type,value,...extra});
    if(type==='color')setWorkingSwatch(input,imageCompositionSpace(currentDocument(project)));
    if(type==='checkbox')input.checked=value;
    if(type==='number'){input.dataset.scrubNumber='';input.dataset.scrubSpeed='.01';}
    input.setAttribute('aria-label',label);
    let origin=null,cancelled=false,pickerColor=null;
    const read=()=>type==='checkbox'?input.checked:type==='number'?input.valueAsNumber:input.value;
    const cancel=()=>{
      preview?.(null,origin);
      origin=null;
      pickerColor=null;
      delete input.dataset.documentDirty;
    };
    if(type==='color'&&preview){
      input.beginColorPreview=()=>{
        origin=imageSelectionOrigin(project);
        return color=>{
          if(color===null){cancel();return;}
          pickerColor=color;
          preview(color,origin);
        };
      };
    }
    input.oninput=()=>{
      if(type==='color')setWorkingSwatch(input,imageCompositionSpace(currentDocument(project)));
      origin??=imageSelectionOrigin(project);
      input.dataset.documentDirty='';
      const next=read();
      if(input.validity.valid&&next!==pickerColor)preview?.(next,origin);
    };
    if(type==='number')input.addEventListener('workspace-range-cancel',()=>{cancel();sync();});
    input.onchange=()=>{
      if(cancelled){cancel();key='';sync();return;}
      const next=read(),expected=origin||imageSelectionOrigin(project);
      delete input.dataset.documentDirty;
      void run(()=>{
        const current=imageSelectionOrigin(project);
        if(current.id!==expected.id||current.revision!==expected.revision||current.documentId!==expected.documentId||
           current.layerId!==expected.layerId||current.target!==expected.target)
          throw Error('编辑目标或工程修订已变化，请重新输入');
        if(!input.validity.valid)throw Error('请输入有效的参数');
        return change(next);
      }).finally(()=>{cancel();key='';sync();});
    };
    input.onblur=()=>{if(input.hasAttribute('data-document-dirty')){cancel();key='';sync();}};
    input.onkeydown=event=>{
      if(compositionKey(event))return;
      if(event.key==='Enter'){event.preventDefault();input.blur();}
      else if(event.key==='Escape'){
        event.preventDefault();cancelled=true;
        if(type==='checkbox')input.checked=!!value;else input.value=String(value);
        cancel();input.blur();key='';sync();
      }
    };
    row.append(input);parent.append(row);return input;
  }
  const picker=choice('图像图层文档',[],'',value=>{
    const reason=ctx.imageSwitchReason?.();
    if(reason){
      picker.value=project.imageContext?.documentId??'';
      syncSelectMenu(picker);
      if(type==='layers')noteBatch(reason);else error.textContent=reason;
      return;
    }
    selectImage(project,{documentId:value||null,layerId:null,target:'pixels'});
  });
  tools.append(picker);enhanceSelectMenu(picker,{menuIcon:()=>workspaceIcons.image});
  const filters=el('div','document-layer-filter'),search=el('input','editor-search-field'),filterCount=el('output','document-filter-count');
  const kinds=[['all','全部类型'],['group','图层组'],['pixel','像素层'],['image','图像层'],['gradient','渐变填充'],['adjustment','调整图层'],['shape','形状层'],['text','文字层'],['mask','带蒙版']];
  const kind=choice('筛选图层类型',kinds,kinds.some(([value])=>value===ctx.state?.layerKind)?ctx.state.layerKind:'all',filterChanged);
  let filterOpen=ctx.state?.layerFilterOpen===true;
  search.type='search';search.placeholder='搜索图层';search.setAttribute('aria-label','搜索图像图层');search.value=typeof ctx.state?.layerQuery==='string'?ctx.state.layerQuery:'';search.oninput=filterChanged;
  function resetFilter(){search.value='';kind.value='all';syncSelectMenu(kind);}
  function filterChanged(){sync();ctx.onChange?.();}
  const toggle=type==='layers'?button('',()=>{filterOpen=!filterOpen;if(!filterOpen)resetFilter();filterChanged();if(filterOpen)search.focus();},'筛选图像图层'):null;
  if(toggle){
    chromeButton(toggle,'search','筛选图像图层');tools.append(toggle);filters.append(search,kind,filterCount);host.insertBefore(filters,body);
    enhanceSelectMenu(kind,{menuIcon:optionIcons({all:'filter',group:'folder',pixel:'brush',image:'image',gradient:'gradient',adjustment:'adjustment',shape:'shape',text:'text',mask:'mask'})});
  }
  search.onkeydown=event=>{if(event.key==='Escape'&&!compositionKey(event)){event.preventDefault();event.stopPropagation();filterOpen=false;resetFilter();filterChanged();toggle?.focus();}};
  const rowsHost=el('div'),message=el('p','document-muted');
  const display=type==='layers'?layerDisplay({rows:rowsHost,onError:ctx.error,
    context:()=>({origin:imageSelectionOrigin(project),layers:currentDocument(project).layers}),
    onPreview:visible=>{
      dropNote.hidden=visible===null;
      dropNote.removeAttribute('data-blocked');
      dropNote.textContent=visible===null?'':'松开'+(visible?'显示':'隐藏')+'图层，Esc 取消';
    },
    submit:(ops,origin)=>changeLayerHit(project,origin,ops)}):null;
  if(display){
    const key='arachne-image-layer-thumbnail-size',sizes=[[18,'小'],[28,'中'],[46,'大']];
    function resize(n){rowsHost.style.setProperty('--image-thumb-size',n+'px');}
    try{const n=Number(localStorage.getItem(key));if(sizes.some(([x])=>x===n))resize(n);}catch{}
    const size=chromeButton(button('图层缩略图大小',()=>{
      const rect=size.getBoundingClientRect();
      menu.open({clientX:rect.left,clientY:rect.bottom},'图层缩略图大小',sizes.map(([n,label])=>({
        label:label+'缩略图',shortcut:n+' px',run(){resize(n);try{localStorage.setItem(key,String(n));}catch{}}
      })));
    }),'settings');
    tools.append(size);
  }
  const actions=el('div','document-layer-actions'),primaryActions=el('div','document-layer-primary-actions');
  const feedback=type==='layers'?el('output','document-layer-feedback'):null;
  const dropNote=type==='layers'?el('output','document-layer-drop-note'):null;
  let feedbackTimer=null,completedAction='';
  let footerStack=[];
  const stackButtons=type==='layers'?[['上移','moveUp'],['下移','moveDown'],['复制','copy'],['删除','trash']].map(([label,icon],index)=>
    chromeButton(button(label,()=>{
      const action=footerStack[index];
      if(action?.enabled)void run(action.run);
    }),icon)):[];
  const addMask=type==='layers'?chromeButton(button('添加蒙版',event=>
    selectLayerMask(currentLayer(project),undefined,{reveal:!event.altKey})),'mask'):null;
  if(addMask)addMask.title='添加蒙版 · 显示选区 · Alt / Option 隐藏选区';
  const add=type==='layers'?chromeButton(button('新建像素层',()=>{
    const origin=imageSelectionOrigin(project);
    resetFilter();filterChanged();void run(()=>addPixel(project,origin));
  }),'plus'):null;
  const addGroup=type==='layers'?chromeButton(button('新建图层组',event=>createGroup(event.shiftKey)),'folder'):null;
  if(addGroup)addGroup.title='新建图层组 · Shift 点击将所选图层成组';
  const adjustmentsMenu=type==='layers'?createContextActions('调整图层类型',failure=>ctx.error(failure)):null;
  const addAdjustment=type==='layers'?chromeButton(button('新建调整图层',openAdjustments),'adjustment'):null;
  adjustmentsMenu?.bindTrigger(addAdjustment);
  if(addAdjustment)addAdjustment.title='新建调整或滤镜图层';
  if(add){
    actions.setAttribute('role','group');
    actions.setAttribute('aria-label','图层操作');
    primaryActions.append(addMask,addAdjustment,addGroup,add,stackButtons[3]);
    actions.append(...stackButtons.slice(0,3),primaryActions);
    error.classList.add('document-layer-error');
    feedback.setAttribute('role','status');dropNote.setAttribute('role','status');
    dropNote.hidden=true;host.append(dropNote,feedback,actions);
  }
  const rows=new Map();
  const maskLife=type==='layers'?new AbortController():null;
  const menu=type==='layers'?createContextActions('图像图层操作',failure=>ctx.error(failure)):null;
  // Keep one row of previews ahead of the scroll position. Image thumbnails share
  // the worker that renders the active canvas, so offscreen rows must not queue work.
  const thumbnailObserver=type==='layers'&&typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    for(const entry of entries){
      const view=rows.get(entry.target.dataset.imageLayerId);
      if(!view||view.row!==entry.target)continue;
      view.nearViewport=entry.isIntersecting;
      if(view.nearViewport)refreshPreviews(view);
      else stopPreviews(view);
    }
  },{root:body,rootMargin:'38px 0px'}):null;
  let menuTarget=null,reorder=null,dropRow=null;
  let stackDocument='',renaming=null,bar=null,disposed=false;
  let selectedRows=new Set(),selectionAnchor=null,selectionContext='',renderedRows=[];
  // Layer IDs are local to one board. Migrate the former unscoped list
  // once, when the first board is actually available.
  const groupFolds=new Map();
  let collapsedGroups=new Set(),legacyFolds=[];
  for(const entry of Array.isArray(ctx.state?.collapsedImageGroups)?ctx.state.collapsedImageGroups.slice(-256):[]){
    if(typeof entry==='string')legacyFolds.push(entry);
    else if(Array.isArray(entry)&&entry.length===3&&entry.every(v=>typeof v==='string')){
      const [id,board,group]=entry;
      boardFolds(id,board).add(group);
    }
  }
  function boardFolds(id,board){
    const key=JSON.stringify([id,board]);
    if(!groupFolds.has(key))groupFolds.set(key,{id,board,groups:new Set()});
    return groupFolds.get(key).groups;
  }
  function savedFolds(){
    return legacyFolds.concat([...groupFolds.values()].flatMap(({id,board,groups})=>
      [...groups].map(group=>[id,board,group]))).slice(-256);
  }
  const selectionKey=(origin,layerId=origin.layerId,target=origin.target)=>JSON.stringify([origin.id,origin.documentId,layerId,target]);
  function setRowSelection(ids,active,anchor=active){
    const origin=imageSelectionOrigin(project);
    selectedRows=new Set(ids);selectionAnchor=anchor;
    selectionContext=selectionKey(origin,active,'pixels');
    selectImage(project,{layerId:active,layerIds:[...ids],target:'pixels'});
    sync();
  }
  function updateBatchFeedback(){
    if(!feedback)return;
    const visible=new Set(renderedRows.map(row=>row.layer.id)),hidden=[...selectedRows].filter(id=>!visible.has(id)).length;
    feedback.textContent=completedAction||(selectedRows.size>1||hidden?
      selectedRows.size+' 个图层已选'+(hidden?'，'+hidden+' 个未在列表中显示':''):'');
    feedback.hidden=!feedback.textContent;
  }
  function noteBatch(text){
    completedAction=text;clearTimeout(feedbackTimer);updateBatchFeedback();
    feedbackTimer=setTimeout(()=>{completedAction='';updateBatchFeedback();},3500);
  }
  function commitTextBeforeSelection(item,resume){
    const pending=ctx.commitCanvasText?.();
    if(!pending)return false;
    const origin=imageSelectionOrigin(project);
    void pending.then(ok=>{
      if(!ok||disposed||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return;
      const updated=currentDocument(project)?.layers.find(layer=>layer.id===item.id);
      if(updated)resume(updated);
    });
    return true;
  }
  function selectRow(item,event){
    if(commitTextBeforeSelection(item,updated=>selectRow(updated,event)))return;
    if(event.shiftKey&&selectionAnchor){
      const from=renderedRows.findIndex(row=>row.layer.id===selectionAnchor),to=renderedRows.findIndex(row=>row.layer===item);
      if(from>=0&&to>=0){
        setRowSelection(renderedRows.slice(Math.min(from,to),Math.max(from,to)+1).map(row=>row.layer.id),item.id,selectionAnchor);
        return;
      }
    }
    if(event.ctrlKey||event.metaKey){
      const next=new Set(selectedRows),active=project.imageContext?.layerId;
      if(next.has(item.id)&&next.size>1){
        next.delete(item.id);
        setRowSelection(next,active===item.id?[...next].at(-1):active);
        return;
      }
      next.add(item.id);setRowSelection(next,item.id);return;
    }
    setRowSelection([item.id],item.id);
  }
  function changeGroup(id,open){
    if(open)collapsedGroups.delete(id);
    else collapsedGroups.add(id);
    sync();ctx.onChange?.();
  }
  function createGroup(fromSelection){
    const image=currentDocument(project);
    if(!image||ctx.busy?.()||image.layers.length>=imageLayerLimit)return;
    const origin=imageSelectionOrigin(project),layerId=crypto.randomUUID();
    const op=fromSelection?{action:'groupLayers',layerIds:[...selectedRows]}:
      {action:'addLayer',kind:'group',...imageLayerInsertion(image.layers,origin.layerId)};
    return run(async()=>{
      resetFilter();
      sync();
      await commandAt(project,origin,{...op,layerId});
      if(!disposed)selectAddedLayer(project,origin,layerId);
    });
  }
  const groupDialog=type==='layers'?el('dialog','paint-form-dialog'):null;
  let groupAction;
  if(groupDialog){
    const form=el('form'),header=el('header'),title=el('h2'),content=el('div','paint-form-content');
    const message=el('p','project-copy-source'),footer=el('footer','paint-form-footer');
    const cancel=button('取消',()=>groupDialog.close()),confirm=el('button','primary');
    confirm.type='submit';
    header.append(title);content.append(message);footer.append(cancel,confirm);
    form.append(header,content,footer);groupDialog.append(form);host.append(groupDialog);
    groupDialog.addEventListener('close',()=>{if(!groupDialog.open)groupAction=null;});
    groupDialog.onkeydown=event=>{
      if(event.key!=='Escape'||compositionKey(event))return;
      event.preventDefault();event.stopPropagation();
      groupDialog.close();
    };
    form.onsubmit=event=>{
      event.preventDefault();
      const action=groupAction;
      groupDialog.close();
      if(action)void run(action);
    };
    groupDialog.setAction=(label,description,action,heading='确认图层组操作')=>{
      groupDialog.setAttribute('aria-label',heading);
      groupAction=action;
      title.textContent=confirm.textContent=label;
      message.textContent=description;
      groupDialog.showModal();cancel.focus();
    };
  }
  function ungroup(item,origin=imageSelectionOrigin(project)){
    const action=()=>commandAt(project,origin,{action:'ungroupLayer',layerId:item.id});
    if(hasImageLayerMask(item)||item.blend!==imageGroupBlend||item.opacity!==1||!item.visible)
      groupDialog.setAction('解散图层组','子图层将保留，组蒙版和组级显示、混合设置会移除。',action);
    else return run(action);
  }
  const staleLayerDelete=type==='layers'&&drawingDeleteGuard(host,maskLife.signal);
  if(type==='layers')host.addEventListener('keydown',event=>{
    if(event.defaultPrevented||compositionKey(event)||event.altKey||editingField(event)||
       event.target.closest('dialog[open]')||staleLayerDelete(event))return;
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(mod&&!event.shiftKey&&key==='a'&&selectAllRows()){
      event.preventDefault();event.stopPropagation();return;
    }
    const slot=!event.shiftKey&&(mod?{']':0,'[':1,j:2}[key]:['delete','backspace'].includes(key)?3:undefined);
    if(slot!==false&&slot!==undefined){
      const action=footerStack[slot];
      if(!action)return;
      event.preventDefault();event.stopPropagation();
      if(slot===3){
        if(event.repeat)return;
        // Tab, lock toggles and Shift-click can move focus independently
        // of selection, including between pixels and a mask on one row.
        const row=event.target.closest('[data-image-layer-id]');
        if(row&&(!selectedRows.has(row.dataset.imageLayerId)||
           event.target.closest(':is(.document-layer-mask,.document-layer-select)[aria-pressed=false]')))
          return noteBatch('请先选中要删除的图层或蒙版');
        const origin=imageSelectionOrigin(project);
        if(origin.target!=='mask'&&ctx.imageSelection?.(origin,{waitForSample:true}))
          return noteBatch('有像素选区，未删除图层');
      }
      if(action.enabled)void run(action.run);
      else if(action.reason)noteBatch(action.reason);
      return;
    }
    if(!mod||key!=='g')return;
    const item=currentLayer(project);
    if(!item||event.shiftKey&&item.kind!=='group')return;
    event.preventDefault();event.stopPropagation();
    if(event.shiftKey)void ungroup(item);
    else void createGroup(true);
  });
  function selectAllRows(){
    if(type!=='layers'||ctx.busy?.()||!renderedRows.length)return false;
    const ids=renderedRows.map(row=>row.layer.id),active=project.imageContext?.layerId;
    setRowSelection(ids,ids.includes(active)?active:ids[0]);
    return true;
  }
  // A pending sample is not an empty selection. A cancelled or stale sample
  // must not silently turn a local mask or adjustment into a full-board edit.
  async function selectionForMask(origin){
    const sample=ctx.imageSelection?.(origin,{waitForSample:true,forMask:true});
    if(!sample?.then)return sample;
    const region=await sample;
    if(disposed)return false;
    if(!region||project.document?.revision!==origin.revision||!stillOnImageSelection(project,origin)){
      const message='选区为空、已取消或编辑目标已变化，未创建蒙版';
      if(feedback)noteBatch(message);else ctx.error(Error(message));
      return false;
    }
    return region;
  }
  function openAdjustments(){
    const image=currentDocument(project);
    if(!image||ctx.busy?.())return;
    const origin=imageSelectionOrigin(project);
    const rect=addAdjustment.getBoundingClientRect();
    adjustmentsMenu.open({clientX:rect.left,clientY:rect.bottom},'调整与滤镜',
      Object.entries(imageAdjustments).map(([type,{label}])=>({label,icon:'adjustment',run:async()=>{
        const selection=await selectionForMask(origin);
        if(selection===false)return;
        const layerId=crypto.randomUUID();
        const operations=[{op:'image',action:'addLayer',documentId:origin.documentId,layerId,kind:'adjustment',
          ...imageLayerInsertion(image.layers,origin.layerId),patch:{name:label,adjustment:newImageAdjustment(type),maskEnabled:!selection}}];
        if(selection)operations.push({op:'image',documentId:origin.documentId,layerId,
          ...selectionMask(selection,true,currentDocument(project),project.document.paint.assets)});
        return run(async()=>{
          resetFilter();filterChanged();
          await project.commands(operations,origin);
          if(!disposed)selectAddedLayer(project,origin,layerId);
        });
      }})));
  }
  function stopPreviews(view){
    pauseImageThumbnail(view.preview);
    pauseImageThumbnail(view.maskPreview);
    view.previewRevision=undefined;
  }
  function refreshPreviews(view){
    const {item,previewContext,preview,maskPreview,nearViewport,row}=view;
    if(!nearViewport||row.hidden||!previewContext)return;
    const {revision,colorSpace}=previewContext;
    if(view.previewItem===item&&view.previewRevision===revision&&view.previewColorSpace===colorSpace)return;
    if(!item.text&&!['adjustment','group'].includes(item.kind))updateImageThumbnail(preview,previewContext,item);
    if(hasImageLayerMask(item))updateImageThumbnail(maskPreview,previewContext,item,true);
    view.previewItem=item;
    view.previewRevision=revision;
    view.previewColorSpace=colorSpace;
  }
  function finishRename({commit,focus=false}){
    const edit=renaming;
    if(!edit)return;
    const {input,view,origin,original,focusTarget}=edit,name=input.value;
    // Match document_command::valid_name, which counts UTF-16 code units.
    const error=!name.trim()?'请输入图层名称':name.length>100?'图层名称最多 100 个字符':'';
    if(commit&&error){
      if(focus){
        input.setCustomValidity(error);
        input.reportValidity();
        return;
      }
      noteBatch('未改名，'+error);
      commit=false;
    }
    renaming=null;
    input.remove();
    view.name.hidden=false;
    if(focus)focusTarget.focus({preventScroll:true});
    if(commit&&name!==original&&project.document?.id===origin.id){
      void run(()=>commandAt(project,origin,{action:'updateLayer',layerId:view.item.id,patch:{name}})).finally(sync);
    }else queueMicrotask(sync);
  }
  function startRename(view){
    finishRename({commit:true});
    if(!view.row.isConnected||view.row.hidden||view.lockOwner||ctx.busy?.())return;
    const input=el('input','document-layer-rename'),original=view.item.name;
    const focusTarget=document.activeElement===view.mask?view.mask:view.select;
    renaming={input,view,original,focusTarget,origin:imageSelectionOrigin(project)};
    input.value=original;
    input.setAttribute('aria-label','图像图层名称');
    input.oninput=()=>{input.setCustomValidity('');input.dataset.documentDirty='';};
    input.onblur=()=>finishRename({commit:true});
    input.onkeydown=event=>{
      if(!['Enter','Escape'].includes(event.key)||compositionKey(event))return;
      event.preventDefault();
      event.stopPropagation();
      finishRename({commit:event.key==='Enter',focus:true});
    };
    view.name.after(input);
    view.name.hidden=true;
    input.focus();
    input.select();
  }
  function clearDrag(){
    if(reorder)delete reorder.row.dataset.dragging;
    reorder=null;
    if(dropRow)delete dropRow.dataset.dropEdge;
    dropRow=null;
    if(dropNote){dropNote.hidden=true;dropNote.textContent='';}
  }
  function reportDrop(target){
    if(!dropNote||!reorder)return;
    const {count,kind}=reorder,description=target?.note;
    dropNote.textContent=kind==='mask'?(description||'拖动移动蒙版，按住 Alt 复制'):'移动 '+count+' 项'+(description?'，'+description:'');
    dropNote.toggleAttribute('data-blocked',!!target?.blocked);
    dropNote.hidden=false;
  }
  function reorderTarget(event,view){
    if(!reorder||!event.dataTransfer.types.includes(imageDragTypes[reorder.kind])||view.row.hidden)return null;
    const {origin,layerId,kind}=reorder,document=project.document,image=currentDocument(project);
    if(ctx.busy?.()||origin.id!==document?.id||origin.revision!==document.revision||
       origin.documentId!==project.imageContext?.documentId||layerId===view.item.id||!image)return null;
    const from=image.layers.findIndex(item=>item.id===layerId),to=image.layers.findIndex(item=>item.id===view.item.id);
    if(from<0||to<0)return null;
    const source=image.layers[from],sourceLock=layerLockOwner(image.layers,source),targetLock=layerLockOwner(image.layers,view.item);
    if(kind==='mask')return maskDropTarget(source,view.item,sourceLock,targetLock,event.altKey);
    const rect=view.row.getBoundingClientRect(),fraction=(event.clientY-rect.top)/rect.height;
    const edge=view.item.kind==='group'&&fraction>=.24&&fraction<=.76?'inside':fraction<.5?'above':'below';
    try{
      const plan=planImageLayerMove(image.layers,reorder.ids,{anchorId:view.item.id,placement:edge});
      if(!plan.changed)return {blocked:true,note:'图层位置未改变'};
      const group=image.layers.find(item=>item.id===plan.parentId);
      const note=edge==='inside'?'放入「'+view.item.name+'」':
        (group?'「'+group.name+'」内：':'根图层：')+'置于「'+view.item.name+(edge==='above'?'」上方':'」下方');
      return {edge,note};
    }catch(error){return {blocked:true,note:error.message};}
  }
  function bindReorder(view){
    const {row,select,name,mask}=view;
    const startDrag=(event,kind)=>{
      if((kind==='layer'&&view.lockOwner)||(kind==='mask'&&!hasImageLayerMask(view.item))||ctx.busy?.()||renaming){
        event.preventDefault();return;
      }
      clearDrag();
      menu.close();
      let ids,count;
      if(kind==='layer'){
        if(!selectedRows.has(view.item.id))setRowSelection([view.item.id],view.item.id);
        ids=[...selectedRows];
        try{
          const layers=currentDocument(project).layers,batch=imageBatchSelection(layers,ids);
          if(batch.affected.some(layer=>layerLockOwner(layers,layer)))throw Error('所选图层或组内图层已锁定');
          count=batch.affected.length;
        }catch(error){event.preventDefault();noteBatch(error.message);return;}
      }
      reorder={origin:imageSelectionOrigin(project),layerId:view.item.id,row,kind,ids,count,started:recordedGesture&&performance.now()};
      row.dataset.dragging='';
      event.dataTransfer.setData(imageDragTypes[kind],view.item.id);
      event.dataTransfer.effectAllowed=kind==='layer'?'move':view.lockOwner?'copy':'copyMove';
      reportDrop();
    };
    for(const [source,kind] of [[select,'layer'],[name,'layer'],[mask,'mask']]){
      source.ondragstart=event=>startDrag(event,kind);
      source.ondragend=clearDrag;
    }
    row.ondragenter=row.ondragover=event=>{
      const target=reorderTarget(event,view);
      if(dropRow&&(!target||target.blocked||dropRow!==row)){
        delete dropRow.dataset.dropEdge;
        dropRow=null;
      }
      reportDrop(target);
      if(!target||target.blocked){if(reorder)event.dataTransfer.dropEffect='none';return;}
      event.preventDefault();
      event.dataTransfer.dropEffect=target.copy?'copy':'move';
      if(row.dataset.dropEdge!==target.edge)row.dataset.dropEdge=target.edge;
      dropRow=row;
    };
    row.ondragleave=event=>{
      if(dropRow!==row||row.contains(event.relatedTarget))return;
      delete row.dataset.dropEdge;
      dropRow=null;
      reportDrop();
    };
    row.ondrop=event=>{
      const target=reorderTarget(event,view);
      if(!target||target.blocked)return;
      event.preventDefault();
      const {origin,layerId,kind,ids,count,started}=reorder,targetLayerId=view.item.id;
      if(kind==='layer'&&started!=null){
        if(ids.length===1)recordedGesture?.({op:'drag',target:'image.select.'+layerId,writes:1,
          value:{kind:'layer',to:targetLayerId,placement:target.edge,duration:Math.round(performance.now()-started)}});
        else recordedGesture?.(null,'多选图层拖动暂不录制');
      }
      clearDrag();
      if(kind==='layer'){
        void run(()=>moveLayerSelection(origin,ids,{anchorId:targetLayerId,placement:target.edge},count));
        return;
      }
      void run(()=>transferLayerMask(origin,layerId,view.item,target.copy));
    };
  }
  async function followLayerWrite(origin,write){
    // Moving the active mask can itself reset its source to pixels when
    // the new revision arrives. Only earlier selections interrupt follow.
    let interrupted=false;
    const stop=project.subscribe(event=>{
      if(event.kind==='imageSelection'&&project.document?.revision===origin.revision)interrupted=true;
    });
    try{await write();}finally{stop();}
    const current=project.imageContext;
    return !interrupted&&!disposed&&project.document?.id===origin.id&&
      current?.documentId===origin.documentId&&current?.layerId===origin.layerId;
  }
  function transferLayerMask(origin,sourceLayerId,item,copy){
    const layerId=item.id;
    async function apply(){
      if(disposed)return;
      if(!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision)
        throw Error('图层或画板已变化，请重新操作');
      if(await followLayerWrite(origin,()=>commandAt(project,origin,{action:'transferMask',layerId,sourceLayerId,copy})))
        selectImage(project,{layerId,layerIds:[layerId],target:'mask',inspectMask:false});
    }
    if(!hasImageLayerMask(item))return apply();
    groupDialog.setAction('替换蒙版','「'+item.name+'」已有蒙版。替换会移除原有底图、笔触和设置。'+
      (copy?'':'源图层的蒙版也将移至这里。'),apply,'替换蒙版');
  }
  async function moveLayerSelection(origin,ids,target,count){
    await commandAt(project,origin,{action:'moveLayers',layerIds:ids,...target});
    if(disposed||project.document?.id!==origin.id||project.imageContext?.documentId!==origin.documentId)return;
    if(target.placement==='inside')changeGroup(target.anchorId,true);
    noteBatch('已移动 '+count+' 项');
  }
  function layerMoveMenu(layers,origin,position){
    const ids=[...selectedRows],batch=imageBatchSelection(layers,ids),count=batch.affected.length;
    const byId=new Map(layers.map(layer=>[layer.id,layer]));
    function folderPath(item){
      const parts=[item.name];
      for(let parent=byId.get(layerParent(item));parent;parent=byId.get(layerParent(parent)))parts.unshift(parent.name);
      return parts.join(' / ');
    }
    const destinations=[];
    function add(label,target){
      try{
        if(!planImageLayerMove(layers,ids,target).changed)return;
        destinations.push({label,icon:'folder',title:label,run:()=>run(()=>moveLayerSelection(origin,ids,target,count))});
      }catch{/* Locked groups, self destinations and broken clip relationships are not available. */}
    }
    const top=layerChildren(layers,null).filter(layer=>!batch.removed.has(layer.id)).at(-1);
    if(top)add('顶层',{anchorId:top.id,placement:'above'});
    for(const layer of batch.ordered)if(layer.kind==='group')add(folderPath(layer),{anchorId:layer.id,placement:'inside'});
    return {label:'移动到',icon:'folder',enabled:destinations.length>0,
      run:()=>menu.open(position,'移动 '+count+' 项到',destinations)};
  }
  function stackActions(item,layers,origin,editable){
    if(!item)return [];
    const ids=selectedRows.has(item.id)?[...selectedRows]:[item.id];
    const batch=imageBatchSelection(layers,ids),count=batch.affected.length,multi=ids.length>1;
    const actionName=label=>multi?label+' '+count+' 项':label;
    const sameImage=()=>!disposed&&project.document?.id===origin.id&&project.imageContext?.documentId===origin.documentId;
    const apply=(action,patch)=>commandAt(project,origin,{action,layerIds:ids,...patch});
    const guarded=(label,icon,shortcut,plan,execute)=>{
      let result,reason;
      if(editable)try{result=plan();}catch(error){reason=error.message;}
      if(editable&&!result&&!reason)reason='没有可用的移动位置；也可拖动到其他图层组';
      return {label:actionName(label),icon,shortcut,enabled:!!result,reason,run:()=>execute(result)};
    };
    const move=(label,icon,shortcut,direction)=>guarded(label,icon,shortcut,()=>imageLayerMoveStep(layers,ids,direction),async placement=>{
      await moveLayerSelection(origin,ids,placement,count);
    });
    const region=ctx.imageSelection?.(origin);
    const duplicate=guarded(region?'通过选区复制':item.embedded&&!multi?'放置关联实例':'复制','copy',menuShortcut('Mod+J'),()=>checkImageLayerDuplicate(layers,ids),async()=>{
      const copy=imageCopyPlan(layers,origin,ids,ctx.imageSelection?.(origin));
      if(await followLayerWrite(origin,()=>project.commands(copy.operations,origin))){
        resetFilter();
        setRowSelection(copy.layerIds,copy.layerId);
        noteBatch('已复制 '+count+' 项');
      }
    });
    const remove=guarded('删除','trash','Delete',()=>planImageLayerDelete(layers,ids),plan=>{
      const removeSelection=async()=>{
        await apply('removeLayers');
        if(!sameImage())return;
        const remaining=plan.layers,active=project.imageContext?.layerId;
        if(!remaining.some(layer=>layer.id===active)){
          const next=remaining.at(-1)?.id??null;
          setRowSelection(next?[next]:[],next);
        }
        noteBatch('已删除 '+count+' 项'+(plan.released.length?' · 解除 '+plan.released.length+' 个剪贴关系':''));
      };
      const visible=new Set(renderedRows.map(row=>row.layer.id));
      if(plan.released.length||plan.roots.some(layer=>layer.kind==='group')||ids.some(id=>!visible.has(id))){
        const clips=plan.released.length?' '+plan.released.length+' 个保留的图层会解除剪贴。':'';
        groupDialog.setAction(multi?'删除所选图层':item.kind==='group'?'删除图层组':'删除图层',
          '将删除 '+count+' 项。'+clips,removeSelection);
      }else return removeSelection();
    });
    return [move('上移','moveUp',menuShortcut('Mod+]'),1),move('下移','moveDown',menuShortcut('Mod+['),-1),duplicate,remove];
  }
  function editText(item,origin=imageSelectionOrigin(project)){
    if(item?.text&&!layerLockOwner(currentDocument(project).layers,item)&&!ctx.busy?.())ctx.openImageText?.(origin,item);
  }
  function selectLayerMask(item,origin=imageSelectionOrigin(project),{inspect=false,reveal=true}={}){
    if(!item)return;
    const hasMask=hasImageLayerMask(item);
    if(hasMask&&commitTextBeforeSelection(item,updated=>{
      if(hasImageLayerMask(updated))selectLayerMask(updated,undefined,{inspect,reveal});
    }))return;
    if(!hasMask&&(ctx.busy?.()||layerLockOwner(currentDocument(project).layers,item)))return;
    void run(async()=>{
      const selection=hasMask?null:await selectionForMask(origin);
      if(selection===false)return;
      if(!hasMask)await commandAt(project,origin,{layerId:item.id,
        ...selectionMask(selection,reveal,currentDocument(project),project.document.paint.assets)});
      const current=project.imageContext;
      if(stillOnImageSelection(project,origin)){
        const inspectMask=inspect&&!(current.layerId===item.id&&current.inspectMask);
        selectImage(project,{layerId:item.id,target:'mask',inspectMask});
      }
    });
  }
  async function setBitmapMask(item,origin){
    const patch=await chooseMaskBitmap(project.document,currentDocument(project),item,maskLife.signal);
    if(!patch||disposed)return;
    if(!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision)
      throw Error('图层或画板已变化，请重新选择蒙版图片');
    await commandAt(project,origin,{action:'updateLayer',layerId:item.id,patch});
    if(!disposed&&stillOnImageSelection(project,origin))selectImage(project,{layerId:item.id,target:'mask',inspectMask:false});
  }
  function openLayerMenu(event,view,anchor){
    if(ctx.busy?.()||event.target.closest('input'))return;
    const item=view.item,layers=currentDocument(project)?.layers,index=layers?.findIndex(layer=>layer.id===item.id);
    if(index==null||index<0)return;
    event.preventDefault();
    event.stopPropagation();
    view.select.focus({preventScroll:true});
    if(!selectedRows.has(item.id))setRowSelection([item.id],item.id);
    const origin=imageSelectionOrigin(project),editable=!view.lockOwner,hasMask=hasImageLayerMask(item);
    const maskAction=action=>()=>commandAt(project,origin,{action,layerId:item.id});
    const update=patch=>()=>commandAt(project,origin,{action:'updateLayer',layerId:item.id,patch});
    const [up,down,copy,remove]=stackActions(item,layers,origin,true);
    menuTarget={id:item.id,revision:origin.revision};
    // A right-click can open the popover before the pointer is released.
    // Keep the pointer just inside the menu so the release does not dismiss it.
    const position=anchor??{clientX:event.clientX-2,clientY:event.clientY-2};
    const destination=layerMoveMenu(layers,origin,position);
    const targets=Object.entries(project.document.paint.imageDocuments).filter(([id])=>id!==origin.documentId);
    const transfer=targets.length?{label:'复制到画板',icon:'copy',enabled:editable,children:targets.map(([target,board])=>({
      label:board.name,icon:'image',title:board.name+'  '+board.width+' × '+board.height,
      run:async()=>{
        const layerIds=origin.layerIds?.length?origin.layerIds:[origin.layerId];
        const {roots}=imageBatchSelection(layers,layerIds),copyIds=roots.map(()=>crypto.randomUUID());
        await commandAt(project,origin,{action:'copyToDocument',target,layerIds,copyIds});
        if(!disposed&&stillOnImageSelection(project,origin))
          selectImage(project,{documentId:target,layerId:copyIds.at(-1),layerIds:copyIds,target:'pixels'},{reveal:true});
      }
    }))}:null;
    function combine(action,layerIds){
      const stamp=action==='stampVisible',rasterize=action==='rasterize';
      const mask=action==='applyMask'||action==='applyMaskCopy';
      let reason,highResolution;
      try{
        const plan=planImageCombine(layers,action,layerIds,{image:currentDocument(project),sourceAssets:project.document.paint.assets});
        highResolution=plan.maskGrid===8192;
      }
      catch(error){reason=rasterize&&!editable?'请先解锁图层':error.message;}
      if(stamp&&layers.length>=imageLayerLimit)reason='请先合并图层，为盖印结果腾出空间';
      return {
        label:imageCombineLabels[action],icon:mask?'mask':rasterize?'brush':'copy',enabled:!reason,
        shortcut:rasterize||mask?undefined:stamp?menuShortcut('Mod+Alt+Shift+E'):menuShortcut('Mod+E'),
        title:reason||(action==='applyMask'?'把蒙版写入透明度，保留样式和混合设置':
          action==='applyMaskCopy'?'生成已应用蒙版的副本，保留并隐藏原图层。仅渲染编辑区内的内容':
          highResolution?(stamp?'暂时隐藏原图层。':'')+'保留原分辨率，生成 16 位图像层。按 B 落笔时自动在上方新建像素层':
          stamp?'生成像素层，暂时隐藏原图层。可撤销恢复原来的显隐状态。':undefined),
        run:()=>combineImageLayers(project,origin,action,layerIds)
      };
    }
    if(selectedRows.size>1){
      menu.open(position,'已选 '+selectedRows.size+' 个图层',[
        {label:'将所选图层成组',icon:'folder',shortcut:menuShortcut('Mod+G'),enabled:editable,run:()=>createGroup(true)},
        ...(selectedRows.size===2&&layers.filter(l=>selectedRows.has(l.id)).every(l=>fillableShape(l.shape))?[
          {label:'路径布尔',icon:'pen',enabled:editable,children:booleanActions.map(([rule,label])=>({
            label,title:'保留内孔并隐藏原图层，相交处的曲线将转为折线',run:async()=>{
              const {operations,ids}=booleanPlan(origin.documentId,layers,[...selectedRows],rule);
              await project.commands(operations,origin);
              if(!disposed&&project.imageContext?.documentId===origin.documentId){
                resetFilter();setRowSelection(ids,ids.at(-1));
              }
            }
          }))}
        ]:[]),
        combine('mergeSelected',[...selectedRows]),combine('stampVisible',[]),
        null,...selectedLayerLocks(layers,[...selectedRows],origin.documentId,ops=>{
          if(disposed||!stillOnImageSelection(project,origin))throw Error('图层或画板已变化，请重新选择');
          return project.commands(ops,origin);
        }),null,up,down,destination,copy,transfer,remove
      ]);
      return;
    }
    const maskSource=copiedDrawingMask(project,origin);
    menu.open(position,item.name,[
      {label:item.positionLocked?'解锁位置':'锁定位置',icon:'move',enabled:editable,run:update({positionLocked:!item.positionLocked})},
      {label:'颜色标签',icon:'fillLayer',enabled:editable,children:Object.entries(layerColors).map(([key,[label]])=>({
        label,shortcut:(item.colorTag??'none')===key?'✓':'',run:update({colorTag:key})
      }))},
      {label:'重命名',icon:'pen',shortcut:'F2',enabled:editable,run:()=>startRename(view)},
      {label:'将所选图层成组',icon:'folder',shortcut:menuShortcut('Mod+G'),enabled:editable,run:()=>createGroup(true)},
      ...(item.renderLink?[{label:'取消关联渲染底图',icon:'chain',enabled:editable,run:maskAction('unlinkRender'),
        title:'保留当前图像，停止跟随单帧渲染'}]:[]),
      ...(item.embedded?[{label:'编辑内嵌源稿',icon:'image',run:()=>openEmbeddedSource(project,item)}]:
        [{label:'转换为内嵌对象',icon:'image',enabled:editable&&item.kind!=='adjustment',
          run:()=>commandAt(project,origin,{action:'embedLayer',layerId:item.id,newDocumentId:crypto.randomUUID()})}]),
      ...(item.kind==='group'?[{label:'解散图层组',icon:'folder',shortcut:menuShortcut('Mod+Shift+G'),enabled:editable,run:()=>ungroup(item,origin)}]:[]),
      ...(item.text?[{label:'编辑文字',icon:'text',enabled:editable,run:()=>editText(item,origin)}]:[]),
      ...(['image','shape'].includes(item.kind)||hasImageStyle(item)||item.edgeDecontaminate?[combine('rasterize',[item.id])]:[]),
      combine('mergeDown',[item.id]),combine('stampVisible',[]),
      copy,transfer,
      {label:item.visible?'隐藏':'显示',icon:item.visible?'hidden':'eye',enabled:!view.lockOwner||view.lockOwner===item,run:update({visible:!item.visible})},
      {label:item.locked?'解锁':'锁定',icon:item.locked?'unlock':'lock',enabled:!view.lockOwner||view.lockOwner===item,run:update({locked:!item.locked})},
      ...(item.kind==='pixel'?[{label:item.alphaLocked?'解锁透明像素':'锁定透明像素',icon:'alphaLock',
        enabled:editable,run:update({alphaLocked:!item.alphaLocked})}]:[]),
      null,up,down,destination,null,
      ...(item.kind==='group'?[]:[{label:item.clipped?'释放剪贴蒙版':'创建剪贴蒙版',icon:'clippingMask',shortcut:menuShortcut('Mod+Alt+G'),
        enabled:editable&&!!imageClippingBase(layers,index),
        run:()=>commandAt(project,origin,{action:'setClipping',layerId:item.id,clipped:!item.clipped})}]),
      {label:hasMask?'选择蒙版':'添加蒙版',icon:'mask',enabled:editable||hasMask,run:()=>selectLayerMask(item,origin)},
      ...(hasMask?[{label:'复制蒙版',icon:'copy',run:()=>{
        copyDrawingMask(project,origin,item);noteBatch('已复制蒙版，可粘贴到当前画板的其他图层');
      }}]:[]),
      ...(maskSource&&maskSource!==item.id?[{label:'粘贴蒙版',icon:'paste',enabled:editable,
        run:()=>transferLayerMask(origin,pastedDrawingMask(project,origin,layers),item,true)}]:[]),
      {label:hasMask?'替换蒙版底图':'从图片添加蒙版',icon:'image',enabled:editable,
        run:()=>setBitmapMask(item,origin)},
      {label:'从透明度载入选区',icon:'marquee',enabled:item.kind!=='adjustment',
        run:()=>ctx.sampleLayerSelection?.(origin,item.id,'alpha','replace')},
      {label:'从可见范围载入选区',icon:'marquee',enabled:item.kind!=='adjustment'&&layerIsVisible(layers,item),
        title:'包含图层蒙版、剪贴底层和上级组的覆盖范围',
        run:()=>ctx.sampleLayerSelection?.(origin,item.id,'visibleAlpha','replace')},
      ...(hasMask?[
        {label:'从蒙版载入选区',icon:'marquee',run:()=>ctx.sampleLayerSelection?.(origin,item.id,'mask','replace')},
        {label:item.maskLinked===false?'链接图层和蒙版':'解除蒙版链接',icon:'mask',enabled:editable,
          run:update({maskLinked:item.maskLinked===false})},
        {label:'单独查看蒙版',icon:'eye',shortcut:menuShortcut('Alt+点击'),run:()=>selectLayerMask(item,origin,{inspect:true})},
        {label:item.maskEnabled?'停用蒙版':'启用蒙版',icon:'mask',enabled:editable,run:update({maskEnabled:!item.maskEnabled})},
        {label:'导出蒙版 PNG',icon:'download',title:'按画板尺寸导出灰度图，包括密度和羽化',
          run:()=>exportMaskBitmap(origin,item,maskLife.signal)},
        {label:'反相蒙版',icon:'invert',enabled:editable,run:maskAction('invertMask')},
        combine('applyMask',[item.id]),combine('applyMaskCopy',[item.id]),
        {label:'删除蒙版',icon:'trash',enabled:editable,run:maskAction('removeMask')}
      ]:[{label:ctx.imageSelection?.(origin)?'用蒙版隐藏选区':'用蒙版隐藏全部',icon:'mask',enabled:editable,
        shortcut:menuShortcut('Alt+点击蒙版按钮'),run:()=>selectLayerMask(item,origin,{reveal:false})}]),
      null,origin.target==='mask'?{...remove,label:'删除图层',shortcut:undefined}:remove
    ]);
  }
  function makeRow(item){
    const row=el('div','document-layer-row'),preview=el('canvas','document-layer-thumb'),maskPreview=el('canvas'),name=el('span','document-layer-name');
    const textThumb=el('span','document-text-thumbnail');
    textThumb.innerHTML=workspaceIcons.text;textThumb.setAttribute('aria-hidden','true');textThumb.title='双击编辑文字';
    const effectThumb=el('span','document-adjustment-thumbnail');
    effectThumb.innerHTML=workspaceIcons.adjustment;effectThumb.setAttribute('aria-hidden','true');
    const folderThumb=el('span','document-group-thumbnail');
    folderThumb.innerHTML=workspaceIcons.folder;folderThumb.setAttribute('aria-hidden','true');
    const clipMark=el('span','document-layer-clip-mark');
    clipMark.innerHTML=workspaceIcons.clippingMask;
    const view={row,preview,textThumb,effectThumb,folderThumb,maskPreview,name,item,clipMark,nearViewport:!thumbnailObserver};
    function setLayer(patch){
      const origin=imageSelectionOrigin(project);
      void run(()=>changeLayerHit(project,origin,[{op:'image',documentId:origin.documentId,action:'updateLayer',layerId:item.id,patch}]));
    }
    const eye=button('',event=>run(()=>display.toggle(view.item,event.altKey)));
    const lock=button('',()=>setLayer({locked:!view.item.locked}));
    function loadThumbnail(event,source){
      if(!(event.metaKey||event.ctrlKey))return false;
      if(ctx.busy?.())return true;
      const operation=event.shiftKey?(event.altKey?'intersect':'add'):event.altKey?'subtract':'replace';
      const origin=imageSelectionOrigin(project);
      void run(()=>ctx.sampleLayerSelection?.(origin,view.item.id,source,operation));
      return true;
    }
    const select=button('',event=>{
      if(event.target.closest('.document-layer-thumb,.document-text-thumbnail,.document-group-thumbnail')&&
         view.item.kind!=='adjustment'&&loadThumbnail(event,'alpha'))return;
      selectRow(view.item,event);
    });
    select.className='document-layer-select';
    select.append(preview,textThumb,effectThumb,folderThumb);
    select.ondblclick=()=>{
      if(view.item.embedded)return openEmbeddedSource(project,view.item);
      if(!view.item.text)return startRename(view);
      const origin=imageSelectionOrigin(project);
      if(!ctx.editCanvasText?.(origin,view.item.id))editText(view.item,origin);
    };
    name.setAttribute('aria-hidden','true');
    name.onclick=event=>{
      select.focus({preventScroll:true});
      selectRow(view.item,event);
    };
    name.ondblclick=()=>view.item.embedded?openEmbeddedSource(project,view.item):startRename(view);
    const mask=button('',event=>{
      const layer=view.item;
      if(hasImageLayerMask(layer)&&loadThumbnail(event,'mask'))return;
      if(event.shiftKey){if(!view.lockOwner&&!ctx.busy?.())setLayer({maskEnabled:!layer.maskEnabled});return;}
      selectLayerMask(layer,imageSelectionOrigin(project),{inspect:event.altKey});
    });
    mask.className='document-layer-mask';
    const link=button('',()=>setLayer({maskLinked:view.item.maskLinked===false}));
    link.className='document-layer-mask-link';
    const clipEdge=button('',event=>{
      if(!event.altKey){select.click();return;}
      const origin=imageSelectionOrigin(project);
      void run(()=>commandAt(project,origin,{action:'setClipping',layerId:item.id,clipped:!view.item.clipped}));
    });
    clipEdge.className='document-layer-clip-edge';
    clipEdge.tabIndex=-1;
    const disclosure=button('',()=>changeGroup(item.id,collapsedGroups.has(item.id)));
    disclosure.className='document-group-disclosure';
    disclosure.innerHTML=workspaceIcons.chevron;
    row.dataset.imageLayerId=item.id;
    select.dataset.flow='image.select.'+item.id;eye.dataset.flow='image.visibility.'+item.id;
    row.append(eye,select,link,mask,name,lock,clipMark,clipEdge,disclosure);
    Object.assign(view,{eye,select,lock,mask,link,clipEdge,disclosure});
    bindReorder(view);
    row.oncontextmenu=event=>openLayerMenu(event,view);
    select.onkeydown=mask.onkeydown=event=>{
      if(compositionKey(event))return;
      if(event.key==='F2'&&!event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey){
        event.preventDefault();
        event.stopPropagation();
        if(event.currentTarget===mask&&mask.getAttribute('aria-pressed')!=='true')return;
        startRename(view);
      }else if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){
        const rect=event.currentTarget.getBoundingClientRect();
        openLayerMenu(event,view,{clientX:rect.left,clientY:rect.bottom});
      }
    };
    return view;
  }
  function labelButton(control,label,icon){
    if(control.getAttribute('aria-label')!==label){
      control.setAttribute('aria-label',label);
      control.title=label;
    }
    if(icon&&control.dataset.icon!==icon){
      control.dataset.icon=icon;
      control.innerHTML=workspaceIcons[icon];
    }
  }
  function updateRow(view,rowState,context,target,busy,base,hasClips,filtering){
    const {layer:item,depth,open,visible,lockOwner}=rowState;
    const {row,eye,select,preview,textThumb,effectThumb,folderThumb,mask,link,maskPreview,lock,name,clipMark,clipEdge,disclosure}=view;
    const selected=selectedRows.has(item.id),active=item.id===target.layerId,group=item.kind==='group',hasMask=hasImageLayerMask(item);
    const inheritedLock=lockOwner&&lockOwner!==item;
    row.toggleAttribute('data-selected',selected);
    row.toggleAttribute('data-active',active);
    row.style.setProperty('--layer-tag',layerColors[item.colorTag??'none'][1]);
    row.toggleAttribute('data-position-locked',!!item.positionLocked);
    row.toggleAttribute('data-group',group);
    row.toggleAttribute('data-embedded',!!item.embedded);
    row.toggleAttribute('data-inherited-hidden',item.visible&&!visible);
    row.style.setProperty('--image-layer-depth',depth);
    row.toggleAttribute('data-has-mask',hasMask);
    row.toggleAttribute('data-clipped',!!item.clipped);
    row.toggleAttribute('data-clipping-base',hasClips);
    clipMark.hidden=!item.clipped;
    if(item.clipped)clipMark.title='剪贴到底层 '+base?.name;
    clipEdge.hidden=!base||!!lockOwner;
    clipEdge.disabled=busy;
    labelButton(clipEdge,'Alt / Option 单击'+(item.clipped?'释放':'创建')+'剪贴蒙版');
    mask.hidden=!hasMask;
    select.setAttribute('aria-pressed',String(selected&&!(active&&target.target==='mask')));
    mask.setAttribute('aria-pressed',String(active&&target.target==='mask'));
    mask.toggleAttribute('data-disabled',hasMask&&!item.maskEnabled);
    const linked=item.maskLinked!==false;
    link.hidden=!hasMask;
    link.disabled=busy||!!lockOwner;
    link.setAttribute('aria-pressed',String(linked));
    labelButton(link,linked?'解除蒙版链接':'链接图层和蒙版',linked?'chain':'chainOff');
    preview.hidden=!!item.text||group||item.kind==='adjustment';textThumb.hidden=!item.text;effectThumb.hidden=item.kind!=='adjustment';folderThumb.hidden=!group;
    disclosure.hidden=!group;
    disclosure.disabled=busy||filtering;
    if(group){
      disclosure.setAttribute('aria-expanded',String(open));
      labelButton(disclosure,(open?'收起 ':'展开 ')+item.name);
    }
    if(name.textContent!==item.name){
      name.textContent=item.name;
      name.title=item.name;
    }
    labelButton(select,item.name);
    if(item.embedded)select.title=item.name+' · 内嵌对象，双击编辑源稿';
    labelButton(eye,(item.visible?'隐藏 ':'显示 ')+item.name,item.visible?'eye':'hidden');
    eye.title=eye.getAttribute('aria-label')+'，Alt 单击单独显示或还原，拖过多行批量切换';
    labelButton(lock,inheritedLock?'由「'+lockOwner.name+'」锁定':(item.locked?'解锁 ':'锁定 ')+item.name,lockOwner?'lock':'unlock');
    labelButton(mask,'选择蒙版 '+item.name);
    mask.title=(item.maskEnabled?'Shift 点击停用蒙版':'蒙版已停用，Shift 点击启用')+
      '。Alt 点击单独查看，⌘ / Ctrl 点击载入选区。拖动移动蒙版，Alt 拖动复制。';
    if(hasMask&&!mask.contains(maskPreview))mask.replaceChildren(maskPreview);
    else if(!hasMask&&mask.contains(maskPreview)){
      pauseImageThumbnail(maskPreview);
      maskPreview.remove();
    }
    eye.disabled=lock.disabled=busy||!!inheritedLock;
    mask.draggable=hasMask&&!busy;
    name.draggable=select.draggable=!busy&&!lockOwner;
    view.item=item;
    view.lockOwner=lockOwner;
    view.previewContext=context;
    refreshPreviews(view);
  }
  function clearRows(){
    display?.cancel();clearDrag();
    menu?.close();
    menuTarget=null;
    finishRename({commit:true});
    for(const view of rows.values()){
      thumbnailObserver?.unobserve(view.row);
      stopPreviews(view);
    }
    rows.clear();
    rowsHost.replaceChildren();
  }
  function renderRows(image,doc,context,visibleIds,busy,filtering){
    const documentKey=JSON.stringify([doc.id,context.documentId]);
    if(stackDocument!==documentKey){clearRows();stackDocument=documentKey;}
    if(reorder&&(reorder.origin.revision!==doc.revision||busy||!visibleIds.has(reorder.layerId)))clearDrag();
    if(menuTarget&&(busy||menuTarget.revision!==doc.revision||!visibleIds.has(menuTarget.id))){menu.close();menuTarget=null;}
    const ids=new Set(image.layers.map(item=>item.id));
    for(const [id,view] of rows){
      if(ids.has(id))continue;
      if(renaming?.view===view)finishRename({commit:false});
      thumbnailObserver?.unobserve(view.row);
      stopPreviews(view);
      view.row.remove();
      rows.delete(id);
    }
    const previewContext={projectId:doc.id,revision:doc.revision,documentId:context.documentId,colorSpace:imageCompositionSpace(image),
      geometry:imageViewGeometry(image)};
    for(const [id,view] of rows){
      if(visibleIds.has(id))continue;
      view.row.toggleAttribute('data-selected',selectedRows.has(id));
      view.row.toggleAttribute('data-active',context.layerId===id);
      if(view.row.hidden)continue;
      if(renaming?.view===view)finishRename({commit:true});
      stopPreviews(view);view.row.hidden=true;
    }
    let cursor=rowsHost.firstChild;
    for(const state of renderedRows){
      const item=state.layer,index=image.layers.indexOf(item);
      let view=rows.get(item.id);
      if(!view){
        view=makeRow(item);
        rows.set(item.id,view);
        thumbnailObserver?.observe(view.row);
      }
      if(view.row!==cursor)rowsHost.insertBefore(view.row,cursor);
      cursor=view.row.nextSibling;
      view.row.hidden=false;
      updateRow(view,state,previewContext,context,busy,imageClippingBase(image.layers,index),
        !item.clipped&&followingClips(image.layers,item).length>0,filtering);
    }
  }
  function renderAdjustment(layer,busy){
    const adjustment=layer.adjustment,spec=imageAdjustments[adjustment.type],disabled=!!layerLockOwner(currentDocument(project).layers,layer)||busy;
    const section=el('section','document-adjustment-properties'),heading=el('div','document-adjustment-heading');
    const reset=button(spec.filter?'重置滤镜':'重置调整',()=>void run(()=>command(project,{
      action:'updateLayer',layerId:layer.id,patch:{adjustment:newImageAdjustment(adjustment.type)}
    })));
    reset.disabled=disabled;
    heading.append(el('strong','',spec.label),reset);section.append(heading);
    if(adjustment.type==='curves'){
      const origin=imageSelectionOrigin(project),owner={};
      const operation=points=>({op:'image',action:'updateLayer',documentId:origin.documentId,layerId:layer.id,
        patch:{adjustment:{type:'curves',points}}});
      curveEditor=createCurveEditor(section,{layer,origin,channel:curveChannel,
        point:curveSelection?.layerId===layer.id?curveSelection.point:null,disabled,
        onChannel:value=>{curveChannel=value;ctx.onChange?.();},
        onPoint:point=>{curveSelection={layerId:layer.id,point};},
        onPreview:points=>{
          if(!points){clearAdjustment(owner);return;}
          adjustmentEditing={owner,origin};ctx.imageAdjustment?.(owner,origin,operation(points));
        },
        onCommit:points=>run(()=>project.commands([operation(points)],origin)).finally(()=>{key='';sync();})
      });
      body.append(section);
      return;
    }
    const bank=imageAdjustmentBanks[adjustment.type],bankKey=JSON.stringify([project.document.id,project.imageContext.documentId,layer.id]);
    const selectedBank=bank&&(adjustmentBankTargets.get(bankKey)??bank.initial);
    const range=adjustment.range??'all';
    if(adjustment.type==='hueSaturation'&&ctx.pickAdjustmentColor){
      const sample=chromeButton(button('在画布取色',()=>void run(()=>{
        const origin=imageSelectionOrigin(project);
        ctx.pickAdjustmentColor(origin,center=>{
          if(adjustment.range==='custom'&&adjustment.center===center)return;
          return project.commands([{op:'image',action:'updateLayer',documentId:origin.documentId,
            layerId:layer.id,patch:{adjustment:{...adjustment,range:'custom',center}}}],origin);
        });
      })),'eyedropper');
      sample.disabled=disabled;
      sample.classList.add('document-adjustment-pick');
      heading.insertBefore(sample,reset);
    }
    const levelFields=adjustment.type==='levels'?{}:null;
    function editField(key,field,value,patch,{min=field.min,max=field.max}={}){
      const operation=(value,origin)=>({op:'image',action:'updateLayer',documentId:origin.documentId,layerId:layer.id,
        patch:{adjustment:{...adjustment,...patch(value)}}});
      const update=value=>{
        const origin=imageSelectionOrigin(project);
        return project.commands([operation(value,origin)],origin);
      };
      if(field.choices){
        const select=choice(field.label,field.choices,value,value=>void run(()=>update(value)));
        select.disabled=disabled;section.append(select);enhanceSelectMenu(select);
        return;
      }
      const owner={};
      const type=field.type??'number';
      const control=addControl(section,field.label,type,value,update,
        {disabled,...(type==='number'?{min,max,step:field.step}:{})},(value,origin)=>{
          if(value===null){clearAdjustment(owner);return;}
          if(!ctx.imageAdjustment||!origin.id||type!=='number'&&!validImageAdjustmentField(adjustment.type,key,value))return;
          adjustmentEditing={owner,origin};
          ctx.imageAdjustment(owner,origin,operation(value,origin));
        });
      if(type==='number')control.dataset.scrubSpeed=String(field.scrubSpeed??field.step);
      if(field.suffix)control.dataset.scrubSuffix=field.suffix;
      if(levelFields)levelFields[key]=control;
    }
    for(const [name,field] of Object.entries(spec.fields)){
      if(name==='tones'||field.show==='custom'&&range!=='custom'||field.show==='range'&&range==='all')continue;
      editField(name,field,adjustment[name]??field.initial,value=>({[name]:value}),{
        min:name==='inputWhite'?adjustment.inputBlack+1:field.min,
        max:name==='inputBlack'?adjustment.inputWhite-1:field.max
      });
    }
    if(levelFields){
      const origin=imageSelectionOrigin(project);
      toneBands.push(createLevelsControl({heading,fields:levelFields,origin,layer,disabled,
        apply:inputs=>void run(()=>project.commands([{op:'image',action:'updateLayer',documentId:origin.documentId,
          layerId:layer.id,patch:{adjustment:{...adjustment,...inputs}}}],origin))}));
    }
    if(bank){
      const select=choice(bank.label,bank.ranges,selectedBank,value=>{
        adjustmentBankTargets.set(bankKey,value);key='';sync();
        body.querySelector('button[aria-label="'+bank.label+'"]')?.focus({preventScroll:true});
      });
      select.disabled=disabled;section.append(select);enhanceSelectMenu(select);
      for(const [name,field] of Object.entries(bank.fields))
        editField(name,field,adjustment.tones[selectedBank][name],value=>({tones:{...adjustment.tones,
          [selectedBank]:{...adjustment.tones[selectedBank],[name]:value}}}));
    }
    if(adjustment.type==='gradientMap'){
      const ramp=el('div','document-adjustment-ramp');
      ramp.style.background=imageAdjustmentRamp(adjustment);
      heading.after(ramp);
    }else if(adjustment.type==='hueSaturation'&&range!=='all'){
      const ramp=el('div','document-adjustment-ramp document-hue-range');
      ramp.style.setProperty('--hue-range-shading',imageAdjustmentRamp(adjustment));
      heading.after(ramp);
    }
    body.append(section);
  }
  function renderBlendIf(layer,disabled){
    const section=el('details','document-blend-if'),summary=el('summary','','明暗混合');
    section.dataset.inspectorGroup='blend';
    section.open=blendIfOpen.get(layer.id)??!!layer.blendIf;
    section.ontoggle=()=>blendIfOpen.set(layer.id,section.open);
    section.append(summary);
    const ranges=layer.blendIf??{source:[...fullBlendRange],backdrop:[...fullBlendRange]};
    const owner={},numbers=el('details','document-tone-numbers');
    numbers.open=blendNumbersOpen.get(layer.id)===true;
    numbers.ontoggle=()=>blendNumbersOpen.set(layer.id,numbers.open);
    numbers.append(el('summary','','精确数值'));
    const hint=el('p','document-muted document-tone-hint',/Mac/.test(navigator.platform)?'按住 Option 拖动手柄可拆分过渡':'按住 Alt 拖动手柄可拆分过渡');
    function current(origin){
      const now=imageSelectionOrigin(project);
      return !disposed&&origin.revision===now.revision&&selectionKey(origin)===selectionKey(now)&&!ctx.busy?.();
    }
    for(const [range,label] of [['source','本图层'],['backdrop','下方图层']]){
      const initial=ranges[range],inputs=[];
      const operation=(origin,stops)=>({op:'image',action:'updateLayer',documentId:origin.documentId,layerId:layer.id,
        patch:{blendIf:{...ranges,[range]:stops}}});
      const preview=(stops,origin)=>{
        if(!current(origin))return;
        adjustmentEditing={owner,origin};
        ctx.imageAdjustment?.(owner,origin,operation(origin,stops));
      };
      const control=createToneBand({label,stops:initial,disabled,begin:()=>imageSelectionOrigin(project),
        preview:(stops,origin)=>{inputs.forEach((input,i)=>{input.value=stops[i];});preview(stops,origin);},
        finish:(stops,origin,index)=>{
          if(!stops||!current(origin)){
            inputs.forEach((input,i)=>{input.value=initial[i];});clearAdjustment(owner);return;
          }
          const focus=section.contains(document.activeElement);
          section.inert=true;
          void run(()=>project.commands([operation(origin,stops)],origin)).finally(()=>{
            clearAdjustment(owner);if(disposed)return;
            if(section.isConnected){key='';sync();}
            const now=imageSelectionOrigin(project);
            if(focus&&selectionKey(now)===selectionKey(origin)&&document.activeElement===document.body)
              body.querySelector('.document-blend-range[data-range="'+range+'"] [data-stop="'+index+'"]')?.focus({preventScroll:true});
          });
        }
      });
      control.band.dataset.range=range;section.append(control.band);toneBands.push(control);
      const fields=el('fieldset','document-tone-fields');fields.append(el('legend','',label));numbers.append(fields);
      initial.forEach((value,index)=>{
        const change=n=>initial.map((v,i)=>i===index?n:v);
        const input=addControl(fields,toneStops[index],'number',value,n=>{
          const origin=imageSelectionOrigin(project);return project.commands([operation(origin,change(n))],origin);
        },{disabled,min:initial[index-1]??0,max:initial[index+1]??255,step:1},(n,origin)=>{
          if(n===null){control.show(initial);clearAdjustment(owner);return;}
          const stops=change(n);control.show(stops);preview(stops,origin);
        });
        input.setAttribute('aria-label',label+' · '+toneStops[index]);input.dataset.scrubSpeed='1';inputs.push(input);
      });
    }
    section.append(hint,numbers);
    const reset=button('清除明暗混合',()=>void run(()=>command(project,{action:'updateLayer',layerId:layer.id,patch:{blendIf:null}})));
    reset.disabled=disabled||!layer.blendIf;
    section.append(reset);body.append(section);
  }
  function renderShape(layer,busy){
    const shape=layer.shape,disabled=layer.locked||busy,section=el('section','document-shape-properties');
    const write=patch=>command(project,{action:'updateLayer',layerId:layer.id,patch});
    section.dataset.inspectorGroup='transform';
    const style=(name,value)=>({shape:{...shape,[name]:value}});
    const path=shape.kind==='path';
    const kind=choice('图层形状',path?[['path','钢笔路径']]:imageShapeKinds,shape.kind,value=>void run(()=>write(style('kind',value))));
    kind.disabled=disabled||path;section.append(kind);enhanceSelectMenu(kind);
    function control(label,type,value,patch,attrs={}){
      const preview=type==='checkbox'?undefined:previewLayerPatch(layer,patch);
      return addControl(section,label,type,value,value=>write(patch(value)),{disabled,...attrs},preview);
    }
    imageShapeSize(layer,currentDocument(project)).forEach((size,index)=>{
      const unit=size/Math.abs(layer.stretch[index]),display=Number(size.toPrecision(8));
      const field=control(index===0?'宽度':'高度','number',display,value=>({
        stretch:layer.stretch.map((n,i)=>i===index?Math.sign(n)*Math.max(.05,Math.min(8,value/unit)):n)
      }),{min:Math.min(display,unit*.05),max:Math.max(display,unit*8),step:'any'});
      field.dataset.scrubSpeed=String(Math.max(1,unit/256));field.dataset.scrubSuffix=' px';
    });
    if(fillableShape(shape))control('填充','checkbox',shape.fill!==null,enabled=>style('fill',enabled?'#808080':null));
    if(shape.fill)control('填充颜色','color',shape.fill,value=>style('fill',value));
    control('描边','checkbox',shape.stroke!==null,enabled=>({shape:{...shape,stroke:enabled?'#000000':null,
      strokeWidth:enabled?shape.strokeWidth||16:shape.strokeWidth}}));
    if(shape.stroke){
      control('描边颜色','color',shape.stroke,value=>style('stroke',value));
      const unit=path?pathStrokeUnit(layer,currentDocument(project)):1;
      const size=Number((shape.strokeWidth*unit).toPrecision(7));
      const width=control('描边宽度','number',size,value=>style('strokeWidth',Math.min(512,value/unit)),
        {min:0,max:Math.max(size,512*unit),step:path?'any':1});
      if(path)width.title='画板像素，非等比缩放时按等面积笔尖直径显示';
      width.dataset.scrubSpeed=path?'.1':'2';width.dataset.scrubSuffix=' px';
    }
    if(shape.kind==='rectangle'){
      const radius=control('圆角','number',shape.cornerRadius,value=>style('cornerRadius',value),{min:0,max:2048,step:1});
      radius.dataset.scrubSpeed='4';radius.dataset.scrubSuffix=' px';
    }
    body.append(section);
  }
  function revealLayerRow(id){
    const row=rows.get(id)?.row;
    if(!row||row.hidden)return;
    const {top,bottom}=row.getBoundingClientRect(),viewport=body.getBoundingClientRect();
    if(top<viewport.top)body.scrollTop+=top-viewport.top;
    else if(bottom>viewport.bottom)body.scrollTop+=bottom-viewport.bottom;
  }
  let copiedStyles=null,stylesOpen=false;
  const openEffects=new Set();
  function renderStyles(layer,disabled){
    const section=el('details','property-section');
    section.dataset.inspectorGroup='styles';
    section.open=stylesOpen;
    section.ontoggle=()=>{stylesOpen=section.open;};
    const heading=el('summary','','图层样式'),controls=el('div','property-section-body');
    section.append(heading,controls);body.append(section);
    const origin=imageSelectionOrigin(project);
    const write=styles=>commandAt(project,origin,{action:'updateLayer',layerId:layer.id,patch:{styles}});
    const actions=el('div','document-property-actions');
    const copy=button('复制样式',()=>{
      copiedStyles=structuredClone(layer.styles);
      paste.disabled=disabled;
    });
    copy.disabled=!Object.keys(layer.styles??{}).length;
    const paste=button('粘贴样式',()=>void run(()=>write(copiedStyles)));
    paste.disabled=disabled||!copiedStyles;
    actions.append(copy,paste);controls.append(actions);
    if(layer.kind==='group'&&layer.blend==='passThrough')
      controls.append(el('div','document-muted','启用组样式时，组内图层先独立合成。'));
    for(const [id,{label,fields}] of Object.entries(textEffects)){
      const state=layer.styles?.[id]??{enabled:false,...Object.fromEntries(Object.entries(fields).map(([key,spec])=>[key,spec.value])),
        ...(id==='outline'?{position:'outside'}:{})};
      const effect=el('details','property-section'),summary=el('summary','',label),params=el('div','property-section-body');
      effect.open=openEffects.has(id);
      effect.ontoggle=()=>{if(effect.open)openEffects.add(id);else openEffects.delete(id);};
      effect.append(summary,params);controls.append(effect);
      const styles=patch=>({...layer.styles,[id]:{...state,...patch}});
      const update=patch=>write(styles(patch));
      addControl(params,'启用'+label,'checkbox',state.enabled,enabled=>update({enabled}),{disabled});
      if(id==='outline'){
        const position=choice('描边位置',outlinePositions,state.position,position=>void run(()=>update({position})));
        position.disabled=disabled||!state.enabled;
        const row=el('label','document-property','位置');row.append(position);params.append(row);enhanceSelectMenu(position);
      }
      for(const [name,{label,value,min,max}] of Object.entries(fields)){
        const isColor=typeof value==='string';
        const input=addControl(params,label,isColor?'color':'number',state[name],value=>update({[name]:value}),
          {disabled:disabled||!state.enabled,...(isColor?{}:{min,max,step:1})},previewLayerPatch(layer,value=>({styles:styles({[name]:value})})));
        if(!isColor)input.dataset.scrubSpeed='1';
      }
    }
  }
  let key='',pickerOptionsKey='',renderedTarget='',editingMask=false;
  function sync(event){
    if(disposed)return;
    const doc=project.document;if(!doc)return;const image=currentDocument(project),layer=currentLayer(project),c=project.imageContext;
    if(type==='layers'&&image){
      collapsedGroups=boardFolds(doc.id,c.documentId);
      if(legacyFolds.length){
        for(const id of legacyFolds)collapsedGroups.add(id);
        legacyFolds=[];
      }
    }
    const reveal=type==='layers'&&layer&&event?.kind==='imageSelection'&&event.reveal;
    if(reveal){
      let revealed=false;
      for(let parent=layerParent(layer);parent;parent=layerParent(image.layers.find(item=>item.id===parent))){
        if(collapsedGroups.delete(parent))revealed=true;
      }
      if(revealed)ctx.onChange?.();
    }
    if(adjustmentEditing){
      const {origin,owner}=adjustmentEditing;
      if(origin.id!==doc.id||origin.revision!==doc.revision||origin.documentId!==c?.documentId||origin.layerId!==c?.layerId||origin.target!==c?.target)
        clearAdjustment(owner);
    }
    const origin=imageSelectionOrigin(project),rowKey=selectionKey(origin);
    if(selectionContext!==rowKey){
      selectionContext=rowKey;selectionAnchor=layer?.id??null;selectedRows=new Set(layer?[layer.id]:[]);
    }
    if(image)selectedRows=new Set(image.layers.filter(item=>(c?.layerIds??(layer?[layer.id]:[])).includes(item.id)).map(item=>item.id));
    const targetKey=JSON.stringify([doc.id,c]),next=JSON.stringify([doc.id,doc.revision,doc.source.material,c,!!ctx.busy?.(),filterOpen,search.value,kind.value,[...selectedRows],[...collapsedGroups]]);
    if(key===next){
      if(reveal)revealLayerRow(layer.id);
      return;
    }
    if(renderedTarget===targetKey&&body.contains(document.activeElement)&&document.activeElement.hasAttribute('data-document-dirty'))return;
    cancelToneBands();
    key=next;renderedTarget=targetKey;
    const selected=project.imageContext?.documentId||'',documents=Object.entries(doc.paint.imageDocuments??{}),optionsKey=JSON.stringify([doc.id,documents.map(([id,d])=>[id,d.name])]);if(pickerOptionsKey!==optionsKey){pickerOptionsKey=optionsKey;picker.replaceChildren(new Option('选择图像文档',''),...documents.map(([id,d])=>new Option(d.name,id)));}picker.value=selected;syncSelectMenu(picker);
    picker.closest('.custom-select').hidden=!documents.length;
    const busy=!!ctx.busy?.();
    const lockOwner=layer&&layerLockOwner(image.layers,layer);
    if(add){
      const parent=layer&&(layer.kind==='group'?layer:layerParent(layer)&&image.layers.find(item=>item.id===layerParent(layer)));
      add.disabled=addAdjustment.disabled=addGroup.disabled=!image||busy||image.layers.length>=imageLayerLimit||!!(parent&&layerLockOwner(image.layers,parent));
    }
    if(toggle){
      toggle.disabled=!image;
      toggle.setAttribute('aria-pressed',String(filterOpen));
      filters.hidden=!image||!filterOpen;
    }
    error.textContent='';
    if(!image){
      if(addMask){
        addMask.disabled=true;
        footerStack=[];
        for(const control of stackButtons)control.disabled=true;
      }
      clearRows();
      if(feedback){renderedRows=[];updateBatchFeedback();}
      bar=null;
      curveEditor?.dispose();curveEditor=null;
      editingMask=false;
      rail?.select('layer',new Set(['layer']));
      body.replaceChildren(el('p','document-muted',type==='layers'?'打开图像后显示图层':'选择图层后可调整属性'));
      return;
    }
    if(type==='layers'){
      const query=filterOpen?search.value.trim():'',mode=filterOpen?kind.value:'all',filtering=!!query||mode!=='all';
      const filter=mode==='all'?null:item=>mode===(item.text?'text':item.kind)||mode==='mask'&&hasImageLayerMask(item);
      renderedRows=layerTreeRows(image.layers,{query,filter,collapsed:collapsedGroups});
      const visibleIds=new Set(renderedRows.map(row=>row.layer.id));
      const selectedVisible=!!layer&&visibleIds.has(layer.id),canEdit=selectedVisible&&!lockOwner&&!busy;
      filterCount.textContent=(filtering?renderedRows.length:image.layers.length)+' / '+image.layers.length+
        (filtering&&layer&&!selectedVisible?' · 当前图层不在结果中':'');

      const controls=el('div','document-layer-controls');
      const blend=choice('图像图层混合模式',[],'',value=>{
        const origin=imageSelectionOrigin(project);
        void run(()=>commandAt(project,origin,{action:'updateLayer',layerId:layer.id,patch:{blend:value}}));
      });
      if(layer?.kind==='group')blend.append(new Option('穿透',imageGroupBlend));
      for(const [label,modes] of imageBlendGroups){
        const target=label?el('optgroup'):blend;
        if(label)target.label=label;
        target.append(...modes.map(([value,name])=>new Option(name,value)));
        if(label)blend.append(target);
      }
      blend.value=layer?.blend||'normal';
      blend.disabled=!canEdit;
      controls.append(blend);
      const opacity=addControl(controls,'不透明度','number',Math.round((layer?.opacity??1)*100),
        value=>command(project,{action:'updateLayer',layerId:layer.id,patch:{opacity:value/100}}),{min:0,max:100,disabled:!canEdit},previewLayerPatch(layer,value=>({opacity:value/100})));
      opacity.dataset.scrubSpeed='1';opacity.dataset.scrubSuffix='%';
      opacity.parentElement.firstChild.replaceWith(el('span','document-opacity-caption','不透明度'));
      const alphaLock=chromeButton(button('锁定透明像素',()=>{
        const origin=imageSelectionOrigin(project);
        void run(()=>commandAt(project,origin,{action:'updateLayer',layerId:layer.id,patch:{alphaLocked:!layer.alphaLocked}}));
      }),'alphaLock');
      alphaLock.disabled=!canEdit||layer?.kind!=='pixel';
      alphaLock.setAttribute('aria-pressed',String(!!layer?.alphaLocked));
      alphaLock.classList.add('document-alpha-lock');
      const positionLock=chromeButton(button('锁定位置',()=>{
        void run(()=>command(project,{action:'updateLayer',layerId:layer.id,patch:{positionLocked:!layer.positionLocked}}));
      }),'move');
      positionLock.classList.add('document-alpha-lock');
      positionLock.disabled=!canEdit;
      positionLock.setAttribute('aria-pressed',String(!!layer?.positionLocked));
      controls.append(alphaLock,positionLock);
      if(bar)bar.replaceWith(controls);
      else body.replaceChildren(controls,message,rowsHost);
      bar=controls;
      enhanceSelectMenu(blend);
      message.hidden=renderedRows.length>0;
      message.textContent=image.layers.length?'没有匹配的图层':'没有图层';
      renderRows(image,doc,c,visibleIds,busy,filtering);
      if(reveal)revealLayerRow(layer.id);

      addMask.disabled=!canEdit||hasImageLayerMask(layer);
      footerStack=stackActions(layer,image.layers,origin,!busy);
      if(c?.target==='mask'&&layer){
        footerStack[3]={label:'删除图层蒙版',shortcut:'Delete',enabled:canEdit&&hasImageLayerMask(layer),
          run:()=>{
            if(ctx.imageSelection?.(origin,{waitForSample:true}))return noteBatch('有像素选区，未删除蒙版');
            noteBatch('');
            groupDialog.setAction('删除蒙版','仅删除「'+layer.name+'」的蒙版，保留图层内容。',()=>{
              if(!stillOnImageSelection(project,origin)||project.document.revision!==origin.revision)
                throw Error('图层或画板已变化，请重新操作');
              return commandAt(project,origin,{action:'removeMask',layerId:layer.id});
            },'删除图层蒙版');
          }};
      }
      stackButtons.forEach((control,i)=>{
        const action=footerStack[i];
        control.disabled=!action?.enabled;
        if(action){labelButton(control,action.label);control.title=action.reason||action.label+(action.shortcut?' · '+action.shortcut:'');}
      });
      updateBatchFeedback();
    }else{
      curveEditor?.dispose();curveEditor=null;
      body.replaceChildren();
      const layerType={pixel:'像素层',image:'图像层',gradient:'渐变填充',adjustment:'调整图层',shape:'形状层',group:'图层组'};
      if(layer){
        body.append(el('strong','document-properties-heading',c?.target==='mask'?'图层蒙版':layer.text?'文字层':layerType[layer.kind]));
        addControl(body,'图层名称','text',layer.name,name=>command(project,{action:'updateLayer',layerId:layer.id,patch:{name}}),{disabled:!!lockOwner});addControl(body,'锁定图层','checkbox',layer.locked,locked=>command(project,{action:'updateLayer',layerId:layer.id,patch:{locked}}),{disabled:!!lockOwner&&lockOwner!==layer});
        if(c.target!=='mask'&&imageCompositionSpace(image)==='srgb'&&layer.kind!=='adjustment'&&layer.blend!=='passThrough'){
          const space=choice('图层混合空间',[['linear','线性光'],['srgb','sRGB']],layer.blendSpace??'linear',
            blendSpace=>void run(()=>command(project,{action:'updateLayer',layerId:layer.id,patch:{blendSpace}})));
          space.disabled=!!lockOwner||busy;
          const row=el('label','document-property','混合空间');
          row.title='仅更改本层与下方图像的混合方式。线性光适合光照叠加，sRGB 用于匹配常见的图像编辑器。';
          row.append(space);body.append(row);enhanceSelectMenu(space);
        }
        if(layer.adjustment&&c.target!=='mask')renderAdjustment(layer,busy);
        if(layer.shape&&c.target!=='mask')renderShape(layer,busy);
        if(c.target!=='mask'&&!['group','adjustment'].includes(layer.kind))renderBlendIf(layer,!!lockOwner||busy);
        if(c.target!=='mask'&&imageStyleKinds.includes(layer.kind))renderStyles(layer,!!lockOwner||busy);
        if(layer.text&&c.target!=='mask'){const edit=button('编辑文字',()=>editText(layer));edit.disabled=layer.locked;body.append(edit);}
        if(layer.gradient&&c.target!=='mask'){
          const disabled=!!lockOwner||busy;
          const property=(key,index,value)=>({gradient:{...layer.gradient,[key]:layer.gradient[key].map((prior,i)=>i===index?value:prior)}});
          for(const [index,label] of ['起点','终点'].entries()){
            for(const [key,caption,type,attrs] of [['colors','颜色','color',{}],['alpha','不透明度','number',{min:0,max:1,step:'any'}]]){
              const patch=value=>property(key,index,value);
              addControl(body,label+caption,type,layer.gradient[key][index],value=>command(project,{action:'updateLayer',layerId:layer.id,patch:patch(value)}),
                {disabled,...attrs},previewLayerPatch(layer,patch));
            }
          }
        }
        if(rail&&c.target!=='mask'){
          const hasMask=hasImageLayerMask(layer);
          const edit=button(hasMask?'编辑图层蒙版':'添加图层蒙版',event=>
            selectLayerMask(layer,undefined,{reveal:!event.altKey}));
          edit.disabled=busy||(!hasMask&&!!lockOwner);
          edit.dataset.inspectorGroup='mask';
          edit.dataset.inspectorOnly='';
          body.append(edit);
        }
        if(c.target==='mask'){
          const disabled=!!lockOwner||busy;
          const firstMaskControl=body.childElementCount;
          addControl(body,'启用蒙版','checkbox',layer.maskEnabled,maskEnabled=>command(project,{action:'updateLayer',layerId:layer.id,patch:{maskEnabled}}),{disabled});
          addControl(body,'链接图层和蒙版','checkbox',layer.maskLinked!==false,maskLinked=>
            command(project,{action:'updateLayer',layerId:layer.id,patch:{maskLinked}}),{disabled});
          for(const [field,label,value,max,suffix] of [
            ['maskDensity','密度',(layer.maskDensity??1)*100,100,'%'],
            ['maskFeather','羽化',layer.maskFeather??0,maxUVFeather,' px']
          ]){
            const owner={};
            const operation=(number,origin)=>({op:'image',action:'updateLayer',documentId:origin.documentId,layerId:layer.id,
              patch:{[field]:field==='maskDensity'?number/100:number}});
            const control=addControl(body,label,'number',value,number=>{
              const origin=imageSelectionOrigin(project);
              return project.commands([operation(number,origin)],origin);
            },{min:0,max,step:.1,disabled},(number,origin)=>{
              if(number===null){clearAdjustment(owner);return;}
              adjustmentEditing={owner,origin};
              ctx.imageAdjustment?.(owner,origin,operation(number,origin));
            });
            control.dataset.scrubSpeed=field==='maskDensity'?'1':'.5';
            control.dataset.scrubSuffix=suffix;
          }
          const maskActions=el('div','document-mask-actions');
          for(const [label,action] of [['反相蒙版','invertMask'],['删除蒙版','removeMask']]){
            const control=button(label,()=>void run(()=>command(project,{action,layerId:layer.id})));
            control.disabled=disabled;maskActions.append(control);
          }
          if(layer.maskGradient){
            const remove=button('移除渐变',()=>void run(()=>command(project,{action:'updateLayer',layerId:layer.id,patch:{maskGradient:null}})));
            remove.disabled=disabled;maskActions.append(remove);
          }
          body.append(maskActions);
          if(['image','pixel','shape'].includes(layer.kind)){
            const treatment=layer.edgeDecontaminate??{color:'#ffffff',amount:0};
            const update=patch=>command(project,{action:'updateLayer',layerId:layer.id,
              patch:{edgeDecontaminate:{...treatment,...patch}}});
            const clean=el('details','property-section'),cleanBody=el('div','property-section-body');
            clean.append(el('summary','','边缘去杂色'),cleanBody);body.append(clean);
            clean.open=!!treatment.amount;
            addControl(cleanBody,'原背景颜色','color',treatment.color,color=>update({color}),{disabled});
            addControl(cleanBody,'去杂色强度','number',treatment.amount*100,value=>update({amount:value/100}),{min:0,max:100,step:1,disabled});
          }
          if(rail){
            const back=button('返回图层',()=>selectImage(project,{layerId:layer.id,target:'pixels'}));
            body.append(back);
            for(const row of [...body.children].slice(firstMaskControl))row.dataset.inspectorGroup='mask';
          }
        }
        if(layer.kind==='image'&&c.target!=='mask'){
          for(const [name,key,min,max] of [['位置 X','x',0,1],['位置 Y','y',0,1],['缩放','scale',1/4096,4],['旋转','rotation',-360,360]]){
            addControl(body,name,'number',layer[key],value=>command(project,{action:'updateLayer',layerId:layer.id,patch:{[key]:value}}),{min,max,step:'any'});
            body.lastElementChild.dataset.inspectorGroup='transform';
          }
        }
      }
      body.append(el('strong','document-properties-heading','图像文档'));
      addControl(body,'文档名称','text',image.name,name=>command(project,{action:'update',patch:{name}}));
      const working=doc.paint.workingColorSpace;
      const profile=imageColorSpaces.find(([id])=>id===image.colorSpace)[1];
      const space=image.colorSpace==='linear'?'通道数据（线性）':
        (working?'工程工作空间':'文档色彩空间')+'　'+profile;
      body.append(el('div','document-muted',space));
      const refs=drawingLinks(doc,c.documentId);
      const documentActions=el('div','document-property-actions');
      const duplicate=button('复制图像',()=>{
        const origin=imageSelectionOrigin(project),documentId=crypto.randomUUID();
        duplicate.disabled=true;
        void run(async()=>{
          await commandAt(project,origin,{action:'duplicate',newDocumentId:documentId});
          const current=imageSelectionOrigin(project);
          if(!disposed&&current.id===origin.id&&current.documentId===origin.documentId&&current.layerId===origin.layerId&&current.target===origin.target)
            selectImage(project,{documentId,layerId:origin.layerId,target:'pixels'});
        }).finally(()=>{if(duplicate.isConnected)duplicate.disabled=documents.length>=imageDocumentLimit||!!ctx.busy?.();});
      });
      duplicate.disabled=busy||documents.length>=imageDocumentLimit;
      duplicate.title=documents.length>=imageDocumentLimit?'工程最多包含 16 个图像文档':'复制图像的全部图层和蒙版';
      const remove=button('删除图像',()=>void run(()=>commandAt(project,origin,{action:'remove'})),'删除图像文档');
      const embeddedUsers=Object.values(doc.paint.imageDocuments).some(source=>source.layers.some(l=>l.embedded?.documentId===c.documentId));
      remove.disabled=!!refs.length||embeddedUsers;remove.title=embeddedUsers?'源稿仍被内嵌实例引用':refs.length?'请先解除材质通道引用':'删除图像文档';
      documentActions.append(duplicate,remove);
      body.append(el('div','document-muted',`${image.width} × ${image.height}　RGBA`),documentActions);
      body.append(el('strong','document-properties-heading','材质引用'+(refs.length?'  '+refs.length:'')));
      if(!refs.length)body.append(el('div','document-muted','尚未绑定材质通道'));
      for(const {slot,layer,channel,root,branch,blocked,forkBlock} of refs){
        const via=root!==c.documentId,reference=el('div','document-reference');
        const label=el('span','',layer.name+'　'+channelSpecs[channel].name);
        const detail=slot+(via?' / 经 '+doc.paint.imageDocuments[root].name:'');
        label.title=detail+' / '+label.textContent;
        label.append(el('small','',detail));
        const locate=button('定位',()=>void run(()=>ctx.openMaterial?.(layer.id,slot)),'定位材质图层 '+layer.name);
        const fork=button('独立',()=>void run(async()=>{
          const newDocumentId=crypto.randomUUID();
          await commandAt(project,origin,{action:'forkBinding',slot,materialLayerId:layer.id,channel,newDocumentId});
          if(!disposed&&stillOnImageSelection(project,origin))
            selectImage(project,{documentId:newDocumentId,layerId:origin.layerId,target:origin.target},{reveal:true});
        }),'为 '+slot+' / '+layer.name+' / '+channelSpecs[channel].name+' 创建独立副本');
        fork.disabled=!!forkBlock;
        fork.title=forkBlock||'仅此通道改用独立副本，复制 '+branch.length+' 个文档并打开编辑';
        reference.append(label,locate,fork);
        if(!via){
          const unlink=button('解除',()=>void run(()=>{
            const documentMaps={...layer.documentMaps};delete documentMaps[channel];
            return project.commands([{op:'textureSet',name:slot,edit:{op:'update',id:layer.id,patch:{documentMaps}}}],origin);
          }),'解除材质引用 '+layer.name+' · '+channelSpecs[channel].name);
          unlink.disabled=!!blocked;if(blocked)unlink.title=blocked;
          reference.append(unlink);
        }
        body.append(reference);
      }
      const assets=Object.entries(doc.paint.assets).filter(([,asset])=>!isSelectionAsset(asset));if(assets.length){const select=choice('图像层素材',[['','选择素材'],...assets.map(([id,a])=>[id,a.name])],'',asset=>{if(!asset)return;const origin=imageSelectionOrigin(project),name=doc.paint.assets[asset].name;void run(()=>addImageAsset(project,origin,asset,name));});body.append(select);enhanceSelectMenu(select);}
      const mask=c?.target==='mask';
      rail?.sync(mask===editingMask?undefined:mask?'mask':'layer');
      editingMask=mask;
    }
    if(ctx.busy?.())for(const control of body.querySelectorAll('input,select,button:not(.document-layer-select,.document-layer-mask)'))control.disabled=true;
  }
  // Coalesce thumbnail and property rebuilds for rapid consecutive releases.
  // Selection and other edits still synchronize immediately.
  let layoutFrame=null;
  const unsub=project.subscribe(event=>{
    if(!event.imageLayout){sync(event);return;}
    if(layoutFrame===null)layoutFrame=requestAnimationFrame(()=>{layoutFrame=null;sync();});
  });
  sync();
  return {
    sync,kind:type==='layers'?'imageLayers':'imageProperties',domain:'image',
    editCommand:name=>name==='selectAll'&&type==='layers'?selectAllRows():undefined,
    getState:()=>toggle?{layerFilterOpen:filterOpen,layerQuery:search.value,layerKind:kind.value,collapsedImageGroups:savedFolds()}:{curveChannel},
    isEditing:()=>!!renaming||!!reorder||!!adjustmentEditing||!!groupDialog?.open,
    activate(){project.setEditorDomain('image');},
    dispose(){
      disposed=true;
      rail?.dispose();
      if(layoutFrame!==null)cancelAnimationFrame(layoutFrame);
      clearTimeout(feedbackTimer);cancelToneBands();
      curveEditor?.dispose();curveEditor=null;
      if(adjustmentEditing)clearAdjustment(adjustmentEditing.owner);
      unsub();
      maskLife?.abort();
      thumbnailObserver?.disconnect();
      finishRename({commit:false});
      clearRows();
      menu?.dispose();
      display?.dispose();
      adjustmentsMenu?.dispose();
      groupDialog?.remove();
    }
  };
}
