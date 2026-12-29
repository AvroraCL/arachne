import {createContextActions} from './area-chrome.mjs';

// The header, context menu and F3 read the same actions. Resolve selection
// and locks only when a menu opens, never on each playback tick.
export function timelineMenus(ctx,s,edits,tools){
  const menus=[];
  const here=()=>s.clip.markers?.find(m=>m.frame===s.frame);
  const selected=()=>edits.selection.size>0;
  const advanced={label:'关键帧与时间标记…',keys:'markers settings 曲线修改器 预览范围',icon:'settings',run:tools};
  function view(){
    return [
      {label:'显示全部关键帧',keys:'frame all',icon:'fit',shortcut:'Home',run:()=>edits.frameView('all')},
      {label:'聚焦所选关键帧',keys:'frame selected',icon:'focus',shortcut:'小键盘 .',enabled:selected(),run:()=>edits.frameView('selected')},
      {label:'居中当前帧',keys:'center current frame',shortcut:'小键盘 0',run:()=>edits.frameView('current')},
      {label:'显示播放范围',keys:'frame playback range',run:()=>edits.frameView('playback')},
      null,{label:'搜索通道',icon:'search',keys:'find channels',shortcut:'Ctrl F',run:edits.focusSearch},
      {label:s.trail?'隐藏运动路径':'显示运动路径',icon:'eye',keys:'motion path',run:s.toggleTrail}
    ];
  }
  function selection(){
    const any=edits.hasKeys,picked=selected();
    return [
      {label:'全选关键帧',keys:'select all',shortcut:'A',enabled:any,run:edits.selectAll},
      {label:'取消选择',keys:'deselect all',shortcut:'Alt A',enabled:picked,run:edits.clear},
      {label:'反选关键帧',keys:'invert selection',icon:'invert',shortcut:'Ctrl I',enabled:any,run:edits.invert},
      null,{label:'选择同列关键帧',keys:'select columns',shortcut:'K',enabled:picked,run:()=>edits.columns()},
      {label:'选择当前帧所在列',keys:'select column current frame',shortcut:'Ctrl K',enabled:any,run:edits.currentColumn}
    ];
  }
  function markers(){
    const mark=here(),items=s.clip.markers||[];
    const prev=items.findLast(m=>m.frame<s.frame),next=items.find(m=>m.frame>s.frame);
    return [
      {label:mark?'重命名标记…':'添加标记…',icon:mark?'text':'plus',keys:'add rename marker',shortcut:'M',run:()=>s.marker()},
      {label:'删除当前标记',keys:'delete marker',icon:'trash',enabled:!!mark,run:()=>s.marker(true)},
      null,{label:'上一个标记',keys:'previous marker',enabled:!!prev,run:()=>s.seek(prev.frame)},
      {label:'下一个标记',keys:'next marker',enabled:!!next,run:()=>s.seek(next.frame)},
      null,{label:'绑定机位…',keys:'bind camera marker',icon:'renderCamera',run:tools}
    ];
  }
  const remove=()=>({label:'删除所选关键帧',icon:'trash',keys:'delete selected keys',shortcut:'Delete',
    enabled:selected()&&!s.saving,run:()=>edits.batchEdit({remove:true})});
  function keys(includeCurrent=true){
    const picked=selected(),edit=picked&&!s.saving;
    const current=[
      {label:'插入或更新关键帧',keys:'插入关键帧 更新关键帧 insert keyframe',icon:'keyframe',shortcut:'I',enabled:!!s.current.target&&edits.canEdit(),run:edits.save},
      {label:'删除当前关键帧',keys:'remove current key',enabled:edits.canRemove()&&!s.saving,run:edits.remove},
      null
    ];
    return [
      ...(includeCurrent?current:[]),
      {label:'移动关键帧',keys:'move translate',icon:'move',enabled:edit,shortcut:'G',run:()=>edits.beginMove()},
      {label:'复制并移动',keys:'duplicate move',enabled:edit,shortcut:'Shift D',run:()=>edits.beginMove(true)},
      null,{label:'复制关键帧',keys:'copy',icon:'copy',enabled:picked,shortcut:'Ctrl C',run:edits.copy},
      {label:'粘贴关键帧',keys:'paste',icon:'paste',enabled:s.hasClipboard&&!s.saving,shortcut:'Ctrl V',run:edits.paste},
      remove(),null,advanced
    ];
  }
  const definitions=[['视图',view],['选择',selection],['标记',markers],['关键帧',keys]];
  const groups=()=>definitions.map(([title,build])=>[title,build()]);
  function create(name){
    const menu=createContextActions(name,ctx.error);
    menus.push(menu);return menu;
  }
  function trigger(title,build,compact=false){
    const b=document.createElement('button');
    b.type='button';b.className=compact?'motion-menu-compact':'motion-menu';
    b.textContent=compact?'编辑 ▾':title;
    b.setAttribute('aria-label','时间轴'+title);
    const menu=create('时间轴'+title);
    menu.bindTrigger(b);
    b.onclick=()=>{
      s.stop();
      const rect=b.getBoundingClientRect();
      menu.open({clientX:rect.left,clientY:rect.bottom},null,build());
    };
    return b;
  }
  const buttons=definitions.map(([name,build])=>trigger(name,build));
  buttons.push(trigger('编辑',()=>groups().map(([label,children])=>({label,children})),true));
  const context=create('关键帧操作');
  // A right-click changes selection but never seeks. A different playhead
  // must not become the target of the first delete action in this menu.
  edits.contextMenu=(event,hit)=>context.open(event,null,keys(!hit));
  edits.deleteMenu=()=>{
    const rect=edits.canvas.getBoundingClientRect();
    context.open(edits.pointer()??{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2},'删除',[remove()]);
    context.focusFirst();
  };
  return {buttons,groups,dispose(){for(const menu of menus)menu.dispose();}};
}
