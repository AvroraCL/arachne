import {normalizeDesktopPreferences} from './uv-selection-geometry.mjs';
import {keyCommands} from './studio-runtime.mjs';
import {menuShortcut} from './menu-shortcut.mjs';

const mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/.test(navigator.platform);
const equivalent=s=>mac?s:s.replace('Ctrl+','Mod+');
const codeNames={Space:' ',BracketLeft:'[',BracketRight:']',Comma:',',Period:'.',Slash:'/',Minus:'-',Equal:'=',Semicolon:';'};
export function chord(e){
  if(e.isComposing||e.getModifierState?.('AltGraph'))return '';
  const key=e.code==='Space'?'Space':codeNames[e.code]??(/^(Key[A-Z]|Digit\d)$/.test(e.code)?e.code.at(-1):e.key);
  if(!/^(?:[A-Z0-9,.\/\[\]=;-]|F\d{1,2}|Space|Tab|Home|End|PageUp|PageDown|Delete|Backspace|Arrow(?:Left|Right|Up|Down))$/.test(key))return '';
  return [(e.metaKey||e.ctrlKey&&!mac)&&'Mod',mac&&e.ctrlKey&&'Ctrl',e.altKey&&'Alt',e.shiftKey&&'Shift',key].filter(Boolean).join('+');
}
const idOf=([scope,name])=>scope+'.'+name;
const original=(entry,p)=>p.bindings[entry[1]]??entry[4];
export function routeKeys(p,area){
  const target=new Map(),removed=new Set();
  for(const entry of keyCommands){
    if(entry[0]!=='global'&&entry[0]!==area)continue;
    const old=original(entry,p),override=p.keymap?.[idOf(entry)];
    if(!override||override===old)continue;
    removed.add(equivalent(old));target.set(equivalent(override),old);
  }
  return {target,removed};
}
// Feed the original chord through the same focused editor and command handlers.
// Do not intercept text fields, modal interactions, IME or transform constraints.
export function installKeymap(read,area){
  const dispatched=new WeakSet();
  let last,scope,routes;
  function handle(e){
    if(dispatched.has(e)||e.defaultPrevented||e.isComposing||e.target?.closest?.('input,textarea,select,[contenteditable=true],[role=textbox]')||document.querySelector('dialog[open]'))return;
    const p=read(),a=area();
    if(last!==p||scope!==a){last=p;scope=a;routes=routeKeys(p,a);}
    if(!routes.target.size)return;
    const k=chord(e),to=routes.target.get(k);
    if(!to&&!routes.removed.has(k))return;
    if(document.querySelector('.editor-viewport[data-transforming=true]'))return;
    e.stopImmediatePropagation();e.preventDefault();
    if(!to)return;
    const keys=to.split('+'),name=keys.pop(),shiftKey=keys.includes('Shift');
    const code=/^[A-Z]$/.test(name)?'Key'+name:/^\d$/.test(name)?'Digit'+name:Object.keys(codeNames).find(c=>codeNames[c]===name)??name;
    const key=name==='Space'?' ':name.length===1&&!shiftKey?name.toLowerCase():name;
    const event=new KeyboardEvent(e.type,{key,code,shiftKey,repeat:e.repeat,altKey:keys.includes('Alt'),
      ctrlKey:keys.includes('Ctrl')||!mac&&keys.includes('Mod'),metaKey:mac&&keys.includes('Mod'),bubbles:true,cancelable:true,composed:true});
    dispatched.add(event);e.target.dispatchEvent(event);
  }
  for(const type of ['keydown','keyup'])window.addEventListener(type,handle,true);
}
export const keyConflicts=(keymap,bindings={})=>normalizeDesktopPreferences('studio-key-conflicts',{keymap,bindings});
const presets={
  Blender:{'drawing.brush':'D','drawing.defaults':'Shift+D','drawing.eraser':'E','drawing.hand':'H','drawing.eyedropper':'S'},
  Photoshop:{'drawing.brush':'B','drawing.eraser':'E','drawing.hand':'H','drawing.eyedropper':'I','drawing.zoom':'Z','drawing.transform':'Mod+T','drawing.marquee':'M','drawing.lasso':'L'},
  Painter:{'material.channel':'C','material.material':'M','drawing.brush':'1','drawing.eraser':'2','drawing.eyedropper':'P'}
};
export function keymapEditor(panel,onChange){
  const dl=panel.querySelector('dl'),ref=document.createElement('details');
  ref.innerHTML='<summary>默认操作参考</summary>';dl.replaceWith(ref);ref.append(dl);
  const bar=document.createElement('div');
  bar.className='studio-row';
  bar.innerHTML='<select aria-label="键位预设"><option value="">应用常用键位预设…</option><option>Arachne</option><option>Blender</option><option value="Painter">Substance 3D Painter</option><option>Photoshop</option></select><select aria-label="快捷键工作区"><option value="">全部工作区</option></select>';
  panel.insertBefore(bar,ref);
  const [preset,scope]=bar.children,rows=[],sections=new Map();
  const conflicts=document.createElement('div');
  conflicts.className='key-conflicts';conflicts.setAttribute('aria-live','polite');bar.after(conflicts);
  let map={},bindings={},capture;
  function filter(){for(const [key,group] of sections)group.hidden=!!scope.value&&scope.value!==key;}
  scope.onchange=filter;
  function refresh(){
    capture=null;
    const issues=keyConflicts(map,bindings),taken=new Set();
    conflicts.replaceChildren();
    for(const issue of issues){
      const pair=issue.ids.map(id=>rows.find(row=>row.id===id));
      const item=document.createElement('div');item.append(menuShortcut(issue.key)+' 重复');
      for(const row of pair){
        taken.add(row);
        const link=document.createElement('button');link.type='button';
        link.textContent=sections.get(row.entry[0]).querySelector('h3').textContent+' / '+row.title;
        link.onclick=()=>{row.show();row.el.focus();row.el.scrollIntoView({block:'center'});};
        item.append(link);
      }
      conflicts.append(item);
    }
    for(const row of rows){
      row.el.setAttribute('aria-invalid',String(taken.has(row)));
      const key=map[row.id]??bindings[row.entry[1]]??row.entry[4];
      row.el.textContent=menuShortcut(key);row.el.dataset.key=key;
      row.reset.disabled=!map[row.id];row.el.classList.toggle('custom',!!map[row.id]);
    }
  }
  preset.onchange=()=>{
    if(!preset.value)return;
    map={...presets[preset.value]};preset.selectedIndex=0;refresh();onChange();
  };
  for(const entry of keyCommands){
    const [group,,zh,en]=entry,id=idOf(entry);
    if(!sections.has(group)){
      const box=document.createElement('div'),title=document.createElement('h3');
      const text={global:'全局',modeling:'建模',material:'材质',drawing:'绘制',animation:'动画'}[group];
      title.textContent=text;scope.add(new Option(text,group));box.append(title);panel.insertBefore(box,ref);sections.set(group,box);
    }
    const line=document.createElement('div');line.className='studio-binding';
    const label=document.createElement('span'),el=document.createElement('button'),reset=document.createElement('button');
    label.textContent=zh;label.dataset.en=en.replaceAll('_',' ');
    el.type=reset.type='button';el.dataset.binding=id;el.setAttribute('aria-label',zh);
    reset.textContent='↺';reset.title='恢复默认';reset.setAttribute('aria-label','恢复默认 '+zh);
    el.onclick=()=>{refresh();capture=el;el.textContent='按下组合键…';};
    el.onblur=()=>{if(capture===el)refresh();};
    el.onkeydown=e=>{
      if(capture!==el)return;
      e.preventDefault();e.stopPropagation();
      if(e.key==='Escape'){refresh();return;}
      const value=chord(e);if(!value)return;
      if(value===(bindings[entry[1]]??entry[4]))delete map[id];else map[id]=value;
      refresh();onChange();
    };
    reset.onclick=()=>{delete map[id];refresh();onChange();};
    line.append(label,el,reset);sections.get(group).append(line);
    rows.push({id,entry,el,reset,title:zh,aliases:en+' '+group,show(){scope.value=group;filter();}});
  }
  return {rows,read:()=>({...map}),write:p=>{map={...p.keymap};bindings=p.bindings;refresh();}};
}
