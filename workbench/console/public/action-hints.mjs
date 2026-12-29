// Only show actions that can be started in the current selection mode.
export function modelAction(mode,state,box=false){
  if(box)return 'box';
  if(state?.modal){
    if(state.modal.tool==='knife')return 'knife';
    if(['translate','rotate','scale'].includes(state.modal.tool))return state.modal.error?'transformError':'transform';
    return 'modal';
  }
  if(mode==='object')return state?.selectedIds?.length?'selected':'pick';
  if(mode==='edit')return state?.elementCount?state.element:'element';
  return mode;
}

const accept=[['Enter','确认'],['Esc','取消']];
const meshAccept=[['左键','确认 (Enter)'],['右键','取消 (Esc)'],['Shift','精调']];
const uvCancel=['Esc / 右键','取消'];
const brush=[['右键','快捷笔刷'],['[ / ]','笔刷大小'],['X','交换颜色']];
const actions={
  meshBevel:[...meshAccept,['滚轮','调整段数'],['A','宽度'],['S','段数'],['P','轮廓'],['C','限制重叠'],['中键','旋转']],
  meshExtrude:[...meshAccept,['X / Y / Z','锁轴或恢复法线'],['数字','距离']],
  meshInset:[...meshAccept,['I','逐面'],['O','向外'],['Ctrl','调整深度'],['D','输入深度']],
  meshDistance:[...meshAccept,['数字','输入数值']],
  meshFailed:[['鼠标','调整参数'],['Backspace','回删'],['Delete','清空输入'],['Esc','取消']],
  meshSaving:[],
  meshInvalid:[['Backspace','回删'],['Esc','取消']],
  meshLoopSearch:[['滚轮','切割次数'],['数字','输入次数'],['Esc','取消']],
  meshLoopPick:[['左键','开始滑移'],['滚轮','切割次数'],['数字','输入次数'],['Enter','居中切割'],['Esc','取消']],
  meshLoopSlide:[['左键','确认'],['右键','居中切割'],['Esc','取消'],['Shift','精调'],['滚轮','切割次数'],['数字','输入位置']],
  circleSelect:[['拖动','刷选'],['滚轮','半径'],['Esc','退出临时刷选']],
  lassoSelect:[['拖动','套索选择']],
  box:[['拖动','框选'],['Shift','减选'],['Esc','退出']],
  knife:[['左键','落刀'],...accept],
  transform:[['X/Y/Z','约束轴'],['Shift','精调'],['Ctrl','吸附'],...accept],
  transformError:[['Backspace','回删'],['Delete','清空输入'],['Esc','取消']],
  uv:[['G/R/S','变换'],['N','侧栏']],
  uvTransform:[['Enter / 空格','确认'],uvCancel],
  uvInputError:[['Backspace','回删'],uvCancel],
  uvOutOfBounds:[uvCancel],
  modal:accept,
  pick:[['左键','选择物体'],['A','全选'],['Shift+A','添加']],
  selected:[['G/R/S','变换'],['Tab','编辑网格'],['F2','重命名']],
  element:[['1/2/3','点边面'],['左键','选择元素'],['A','全选'],['Tab','物体']],
  face:[['E','挤出'],['I','内插'],['G/R/S','变换'],['Tab','物体']],
  edge:[['Ctrl+B','倒角'],['E','挤出'],['Ctrl+R','环切'],['Tab','物体']],
  vertex:[['G/R/S','变换'],['1/2/3','点边面'],['Tab','物体']],
  sample:[['左键','材质取样'],['Esc','取消']],
  paint:brush,mask:brush,
  adjust:[['横拖','半径'],['竖拖','硬度'],['Shift','精调'],...accept],
  sculpt:[['拖动','雕刻'],['Shift','平滑'],['Ctrl','反向'],['Esc','取消']],
  view:[['左键','选择材质'],['C','切通道'],['M','完整材质']],
  place:[['左键','放置贴花'],['Esc','取消']],
  fill:[['左键','填充蒙版'],['X','交换颜色']],
  orbit:[['B','画笔'],['空格','平移'],['滚轮','缩放']],
};
export function actionHints(action){return actions[action]??[];}
