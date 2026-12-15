import {activeExtension} from './extension-center.mjs';
// Bridge between project revisions and disposable workspace areas.
// Keep the renderer, audio and editing state out of the layout tree.
export function compositionWorkspace({areas,write,report}){
  const mounts=new Set();
  let studio,id,record,currentDoc,editingScene=false,writing=false,generation=0,failed='';
  const refresh=()=>{for(const view of mounts)view.refresh();};
  function toggle(){
    if(!record||writing||studio?.busy)return;
    editingScene=!editingScene;
    areas().useComposition(!editingScene);
  }
  function mount(ctx,kind){
    let controls;
    const view={refresh(){
      controls?.dispose();controls=null;
      ctx.host.replaceChildren();ctx.title.textContent='';
      if(studio){
        controls=studio.mount({...ctx,toggle,showInspector:()=>areas().openEditor('motion',{placement:'sidebar'})},kind);
      }else{
        const tip=document.createElement('button');
        tip.className='composition-open';
        tip.textContent=failed|| (record?'正在加载合成…':'新建动画合成');
        tip.disabled=!!record;
        tip.onclick=()=>document.getElementById('new-composition').click();
        ctx.host.append(tip);
      }
    }};
    mounts.add(view);view.refresh();
    return {kind,isEditing:()=>writing||studio?.busy,getState:()=>controls?.getState()??ctx.state,
      setVisible:on=>controls?.setVisible(on),dispose(){mounts.delete(view);controls?.dispose();}};
  }
  async function publish(project,assets,mediaChanged){
    writing=true;
    try{
      const next=await write(id,project,assets,mediaChanged);
      currentDoc=next;
      record=next.composition;
      if(mediaChanged)areas()?.sync();
    }finally{writing=false;}
  }
  async function sync(doc,preloaded){
    if(!activeExtension('video'))doc=null;
    const changed=doc!==currentDoc;
    currentDoc=doc;
    if(!doc?.composition||doc.id!==id)editingScene=false;
    if(writing)return;
    if(changed&&studio&&doc?.id===id)studio.invalidateScene();
    if(doc?.id===id&&doc?.composition===record)return;
    const next=doc?.composition;
    if(id===doc?.id&&JSON.stringify(record)===JSON.stringify(next)){record=next;return;}
    const previous=record,same=id===doc?.id,token=++generation;
    record=next;id=doc?.id;failed='';
    const frame=same?studio?.frame:0;
    try{
      if(studio&&same&&next&&JSON.stringify(previous.hashes)===JSON.stringify(next.hashes)){
        const {hashes,...project}=structuredClone(next);
        await studio.restoreProject(project);
        return;
      }
      studio?.dispose();studio=null;refresh();
      if(!next)return;
      const {createStudio}=await import('./composition-studio.mjs');
      const {hashes,...project}=structuredClone(next);
      const assets=preloaded??{};
      if(!preloaded){
        const {readCompositionMedia}=await import('./composition-project.mjs');
        await readCompositionMedia(doc.id,hashes,assets);
      }
      if(token!==generation)return;
      const ready=await createStudio({project,assets},publish,frame,()=>record.hashes,()=>currentDoc);
      if(token!==generation){ready.dispose();return;}
      studio=ready;refresh();areas()?.sync();
    }catch(error){
      if(token!==generation)return;
      failed=error.message;report(failed);refresh();
    }
  }
  return {mount,sync,toggle,get editingScene(){return editingScene;},get active(){return !!record&&!editingScene;},get current(){return studio;}};
}
