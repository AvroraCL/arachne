import {recordActivity,studio} from './studio-runtime.mjs';
import {setGesturePlayback} from './ui-gesture.mjs';
import {playFlow,validateFlow} from './ui-flow.mjs';
import {recordFlow} from './ui-controls.mjs';
import {claimUIFlow,createUIFlowHost} from './ui-runner.mjs';
import {viewportReadOnly} from './viewport-commands.mjs';

// No local recorder UI. The dedicated agent tab owns a single control session.
export function connectFlow(context,ticket){
  const css=document.createElement('link');
  css.rel='stylesheet';css.href=new URL('./ui-session.css',import.meta.url);document.head.append(css);
  const status=document.createElement('span');
  status.className='agent-status';status.setAttribute('role','status');
  document.querySelector('.workbench-status').prepend(status);
  const driver=window.arachneTestInput;
  const host=createUIFlowHost(context,driver);
  const id=host.snapshot().project,path='/api/projects/'+id+'/ui/';
  const channel=new EventSource(path+'connect?ticket='+encodeURIComponent(ticket));
  let record,controller,recovery,currentKey,token,closed=false;
  function sync(){
    const state=controller?'playing':record?'recording':token?'ready':'connecting';
    status.dataset.state=state;
    status.textContent=({playing:'AI 演示中 · Esc 中止',recording:'● AI 正在记录操作 · Esc 放弃',
      ready:'AI 已连接',connecting:'AI 连接中'})[state];
  }
  function close(){
    if(closed)return;
    closed=true;channel.close();controller?.abort(Error('连接已断开'));
    record?.discard();record=null;recovery=null;
    status.remove();css.remove();
    window.removeEventListener('keydown',stopRecording,true);
    window.removeEventListener('pagehide',close);
  }
  function stopRecording(event){
    if(!record||event.key!=='Escape')return;
    record.discard();record=null;sync();
  }
  function cancel(event){
    if(event.key==='Escape'||(!driver&&event.isTrusted)){
      if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();}
      controller?.abort(Error('用户已中止回放'));
    }
  }
  async function handle(req){
    if(controller)throw Error('正在回放');
    const state=host.snapshot();
    if(req.action==='query')return {passed:true,...state,controls:host.query(req.prefix)};
    if(req.action==='viewport'&&viewportReadOnly(req.value))return host.viewport(req.value);
    if(studio.agentAccess==='read')throw Error('工作台仅允许智能体查询');
    if(req.action==='stop'){
      if(!record)throw Error('没有录制中的操作');
      // The service can expose the new revision before the editor has
      // acknowledged it and bound the recorded gesture to the saved layer.
      // Wait for that acknowledgement without sending the write again.
      const pending=record;
      if(context.busy()){
        const signal=AbortSignal.timeout(8000);
        try{await host.idle(signal);}
        catch(error){if(!signal.aborted)throw error;}
        if(record!==pending)throw Error('录制已取消');
      }
      if(context.busy())throw Error('操作尚未完成，请稍后再次停止录制');
      const session=record;record=null;sync();
      return {passed:true,...session.stop()};
    }
    if(record)throw Error('请先停止录制');
    if(req.action==='record'){
      record=recordFlow(host);recovery=null;
      sync();return {passed:true,...state};
    }
    if(req.action==='viewport'){
      if(context.editing()||context.busy())throw Error('请先完成当前编辑');
      if(document.hidden||document.querySelector('dialog[open]'))throw Error('请将已连接工作台切至前台并关闭对话框');
      const release=claimUIFlow('cli-viewport');
      try{
        const result=host.viewport(req.value);
        recovery=null;
        return result;
      }finally{release();}
    }
    if(!['run','resume'].includes(req.action))throw Error('未知请求');
    let start=0;
    if(req.action==='resume'){
      if(!recovery||recovery.project!==state.project||recovery.revision!==state.revision||recovery.workspace!==state.workspace)
        throw Error('工作区或工程修订已变化，无法继续');
      start=recovery.start;req=recovery.req;
    }else if(req.revision!=null&&req.revision!==state.revision)throw Error('工程修订不符');
    if(context.editing())throw Error('请先完成当前编辑');
    if(document.hidden||document.querySelector('dialog[open]'))throw Error('请将工作台切至前台并关闭对话框');
    if(!(req.speed>=.1&&req.speed<=8))throw Error('无效的回放速度');
    const script=validateFlow(req.script);recovery=null;
    const releaseFlow=claimUIFlow('cli-ui');
    controller=new AbortController();setGesturePlayback(true);sync();
    const {signal}=controller;
    window.addEventListener('keydown',cancel,{capture:true,signal});
    if(!driver){
      for(const type of ['pointerdown','wheel'])window.addEventListener(type,cancel,{capture:true,signal,passive:true});
      document.addEventListener('visibilitychange',()=>{
        if(document.hidden)controller?.abort(Error('工作台已切至后台'));
      },{signal});
    }
    let show;
    try{
      if(req.teach)show=(await import('./ui-presentation.mjs')).presenter(req.speed);
      const result=await playFlow(script,host,{signal,start,show});
      if(result.canResume)recovery={req,start:result.step-1,...result.final};
      return result;
    }finally{
      setGesturePlayback(false);show?.dispose();controller.abort();controller=null;releaseFlow();sync();
    }
  }
  async function request(req){
    try{return await handle(req);}
    catch(error){return {passed:false,error:error.message};}
  }
  channel.onerror=()=>{
    if(closed)return;
    close();
    document.getElementById('status').textContent='AI 连接已失效，请用 arachne ui connect 重新获取链接';
  };
  channel.onmessage=async event=>{
    if(closed)return;
    if(host.snapshot().project!==id){close();return;}
    const message=JSON.parse(event.data);
    if(message.token){token=message.token;sync();return;}
    if(message.disconnect){close();return;}
    if(message.cancel){if(message.cancel===currentKey)controller?.abort(Error('CLI 已取消'));return;}
    currentKey=message.key;
    const result=await request(message.request);
    recordActivity('UI '+message.request.action+' '+(result.passed?'完成':'失败'));
    if(closed)return;
    currentKey=null;
    try{
      const r=await fetch(path+'result',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({token,key:message.key,result})});
      if(!r.ok)throw Error('回执未送达');
    }catch{
      close();
      document.getElementById('status').textContent='AI 回执未送达，请检查工程状态';
    }
  };
  sync();
  window.addEventListener('pagehide',close);
  window.addEventListener('keydown',stopRecording,true);
  return {close,
    onCommandSuccess(){record?.commandSucceeded();},
    onCommandError(error){record?.commandFailed();controller?.abort(error);}
  };
}
