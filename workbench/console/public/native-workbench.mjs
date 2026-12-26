import {trackTextComposition} from './text-input.mjs';
import {projectTemplates} from './project-templates.mjs';

// A narrow, one-way interface for desktop hosts. Project mutations still go
// through the same buttons, keyboard handlers and revision checks as the Web UI.
const commands={
  ...Object.fromEntries(Object.keys(projectTemplates).map(key=>['newProject:'+key,'file-new-'+key])),
  clearRecentProjects:'clear-recent-projects',newProject:'new',openImageFile:'open-image-file',openProject:'open-projects',saveProjectCopy:'open-project-copy',projectDetails:'open-project-details',
  importArchive:'open-paint-import',searchCommands:'open-command-picker',workspaceLayouts:'open-workspace-layouts',createBackup:'create-paint-backup',downloadBackup:'download-paint-backup',
  export:'open-delivery',history:'open-history',renderTasks:'open-task-monitor',renderSettings:'open-render-settings',settings:'open-settings'};

const textTarget='textarea,[contenteditable]:not([contenteditable="false"]),input:is(:not([type]),[type=text],[type=search],[type=url],[type=email],[type=tel],[type=password],[type=number])';
const clipboardActions=new Set(['cut','copy','paste','selectAll']);

export function createNativeWorkbench({window,document,status,flush,imageCommand,editorCommand,save,openImportedProject,removeRecent}){
  const composing=trackTextComposition(document);
  function focusedControl(){
    let focused=document.activeElement;
    while(focused?.shadowRoot?.activeElement)focused=focused.shadowRoot.activeElement;
    return focused;
  }
  function command(name,{nativeEdit=false}={}){
    if(composing())return false;
    const focused=focusedControl();
    const text=focused?.matches?.(textTarget),modal=document.querySelector('dialog[open]');
    if(name==='save'){
      if(modal)return false;
      if(text)focused.blur();
      save?.();
      return true;
    }
    if(name==='undo'||name==='redo'){
      if(text)return document.execCommand(name);
      if(modal)return false;
      const handled=editorCommand?.(name,focused);
      if(handled!==undefined)return handled;
      const control=document.getElementById(name);
      if(!control||control.disabled)return false;
      control.click();return true;
    }
    if(clipboardActions.has(name)){
      const fallback=()=>nativeEdit?'native-text':document.execCommand(name);
      if(text)return fallback();
      if(modal)return name==='paste'&&nativeEdit?'native-text':false;
      const handled=editorCommand?.(name,focused);
      if(handled!==undefined)return handled;
      if(name==='cut')return imageCommand?.('cutSelection',focused)===true;
      if(name==='paste'&&nativeEdit)return imageCommand?.('pasteSystemImage',focused)===true?true:'native-text';
      return name==='copy'&&window.getSelection?.()?.toString()?fallback():false;
    }
    if(['copyMerged','pasteInPlace'].includes(name)){
      if(text||modal)return false;
      return imageCommand?.(name,focused)===true;
    }
    const recent=/^(openRecent|removeRecent):([a-zA-Z0-9_-]{1,100})$/.exec(name);
    const id=recent?'recent-project-'+recent[2]:commands[name];
    if(!id||(modal&&modal.id!=='welcome-dialog'))return false;
    const element=document.getElementById(id);
    if(!element||element.disabled||element.hidden)return false;
    if(recent?.[1]==='removeRecent'){
      if(!removeRecent)return false;
      removeRecent(recent[2]);return true;
    }
    if(element.getAttribute?.('aria-disabled')==='true')return false;
    if(name!=='clearRecentProjects')modal?.close();
    element.click();return true;
  }
  function prepareToClose(){
    if(composing())return {state:'editing'};
    if(document.querySelector('dialog[open]'))return status();
    const focused=focusedControl();
    if(focused?.matches?.(textTarget)){
      if(focused.validity&&!focused.validity.valid)return {state:'editing'};
      focused.blur();
    }
    return status();
  }
  async function prepareToCloseAsync(){
    const before=prepareToClose();
    if(!['ready','jobs'].includes(before.state))return before;
    if(await flush?.()===false)return {state:'unsaved'};
    return status();
  }
  return Object.freeze({command,status,prepareToClose,prepareToCloseAsync,openImportedProject});
}

export function notifyNativeProject(window,project){
  if(!project?.id)return;
  try{
    if(window.arachneDesktop){
      if(window.arachneDesktop.openTitleMenu){
        const title=project.name?project.name+' · Arachne 阿拉克涅':'Arachne 阿拉克涅';
        if(window.document.title!==title)window.document.title=title;
      }
      window.arachneDesktop.notifyProject(project.id,project.name||'');
    }
    else window.webkit?.messageHandlers?.arachne?.postMessage({type:'project',id:project.id,name:project.name||''});
  }catch{}
}
