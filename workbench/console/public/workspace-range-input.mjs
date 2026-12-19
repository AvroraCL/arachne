import {propertyActions,acceptsNumber} from './property-actions.mjs';
import {adjustmentKeys} from './adjustment-gesture.mjs';
import {scrubRangeStep,snapRangeValue,fieldExpression} from './uv-selection-geometry.mjs';
export {scrubRangeValue} from './uv-selection-geometry.mjs';

// Use the same step for dragging the caption and the value. Keep raw pointer
// movement separate so rounding never eats small increments.
export function snapFieldValue(input,value,fine=false){
  const min=input.min===''?(input.type==='range'?0:-Infinity):Number(input.min);
  const max=input.max===''?(input.type==='range'?100:Infinity):Number(input.max);
  const step=input.step==='any'?0:Number(input.step||1);
  const speed=Number(input.dataset.scrubSpeed)||step||.01;
  const coarse=Number(input.dataset.scrubSnap)||Math.min(speed*10,(max-min)/10);
  const base=Number(input.min||input.defaultValue)||0;
  const snapped=snapRangeValue(value,min,max,base,step,coarse,fine);
  return snapped===value?value:Math.min(max,Math.max(min,Number(snapped.toPrecision(12))));
}

export function fieldDefault(input){
  const raw=input.dataset.scrubDefault??input.defaultValue;
  if(!raw||!Number.isFinite(Number(raw)))return null;
  const value=Number(raw);
  if(input.min!==''&&value<Number(input.min)||input.max!==''&&value>Number(input.max))return null;
  return value;
}

// The native input remains the sole value, validation and application event
// source. Pointer drafts emit input; only an explicit commit emits change.
export function setupRangeInput(root=document){
  let gesture=null,editing=null;
  const fieldFor=target=>target instanceof Element?target.closest('.workspace-range-field'):null;
  const rangeFor=target=>fieldFor(target)?.querySelector(':scope > input[type=range],:scope > input[type=number][data-scrub-number]');
  const editable=input=>input&&!input.matches(':disabled')&&!input.readOnly&&input.isConnected;
  const changed=(input,a,b)=>input.type==='number'?Number(a)!==Number(b):a!==b;
  const emit=(input,type)=>input.dispatchEvent(new Event(type,{bubbles:true}));
  function assign(input,value){
    const previous=input.value;
    input.value=String(value);
    if(input.value!==previous)emit(input,'input');
  }
  function write(input,value){
    if(gesture||editing||!editable(input)||!acceptsNumber(input,value)||value===input.valueAsNumber)return;
    input.focus({preventScroll:true});
    if(!editable(input))return;
    const original=input.value;
    assign(input,value);
    if(input.isConnected&&changed(input,original,input.value))emit(input,'change');
  }
  function finishGesture(commit){
    const state=gesture;if(!state)return;
    gesture=null;state.releaseKeys();delete state.field.dataset.dragging;
    if(state.field.hasPointerCapture(state.pointer))state.field.releasePointerCapture(state.pointer);
    if(!state.input.isConnected)return;
    if(!commit)assign(state.input,state.original);
    if(commit&&changed(state.input,state.input.value,state.original))emit(state.input,'change');
    else if(state.moved)emit(state.input,'workspace-range-cancel');
  }
  function finishEditor(commit,{focus=false,validate=false}={}){
    const state=editing;if(!state)return true;
    const {editor,original,validator}=state;
    const value=commit?fieldExpression(editor.value,original===''?NaN:Number(original)):NaN;
    const hasEdit=original===''||value!==Number(original);
    if(commit&&hasEdit){
      // Validate the result before touching the live field. A range input would
      // otherwise silently clamp or round it and fire an unintended edit.
      const valid=Number.isFinite(value);
      if(valid)validator.valueAsNumber=value;
      if(!valid||!validator.checkValidity()){
        if(validate){
          editor.setCustomValidity(valid?validator.validationMessage:'请输入有效算式，除数不能为零');
          editor.setAttribute('aria-invalid','true');editor.reportValidity();return false;
        }
        commit=false;
      }
    }
    editing=null;delete state.field.dataset.editing;
    state.input.tabIndex=state.tabIndex;
    if(commit&&hasEdit&&editable(state.input)){
      assign(state.input,value);
      if(state.original===''||changed(state.input,state.input.value,state.original))emit(state.input,'change');
    }
    state.editor.remove();
    if(focus&&state.input.isConnected)state.input.focus({preventScroll:true});
    return true;
  }
  function startEditor(input){
    if(!editable(input)||editing?.input===input)return;
    finishGesture(false);finishEditor(true);
    const field=fieldFor(input),editor=document.createElement('input');
    editor.type='text';editor.className='workspace-range-editor';editor.spellcheck=false;editor.autocomplete='off';
    const validator=document.createElement('input');
    validator.type='number';validator.required=true;
    validator.min=input.min||(input.type==='range'?'0':'');validator.max=input.max||(input.type==='range'?'100':'');validator.step=input.step||'1';
    if(input.type==='number')validator.defaultValue=input.defaultValue;
    editor.value=input.value;
    editor.setAttribute('aria-label','输入数值');editor.title='支持算式，x 代表当前值。Enter 确认，Esc 取消';
    editing={input,field,editor,validator,original:input.value,tabIndex:input.tabIndex};
    input.tabIndex=-1;field.dataset.editing='';field.append(editor);editor.focus({preventScroll:true});editor.select();
    editor.addEventListener('input',()=>{editor.setCustomValidity('');editor.removeAttribute('aria-invalid');});
    editor.addEventListener('blur',()=>{if(editing?.editor===editor)finishEditor(true);});
  }
  root.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.target.closest?.('.property-reset'))return;
    const input=rangeFor(event.target);
    if(editing&&!editing.field.contains(event.target))finishEditor(true);
    if(event.target.classList?.contains('workspace-range-editor')||!editable(input)||!Number.isFinite(input.valueAsNumber))return;
    finishGesture(false);
    input.focus({preventScroll:true});
    const initial=input.valueAsNumber,field=fieldFor(input);
    delete field.dataset.numberTyping;
    gesture={input,field,pointer:event.pointerId,original:input.value,initial,
      startX:event.clientX,lastX:event.clientX,raw:initial,moved:false,
      min:input.min!==''?Number(input.min):(input.type==='range'?0:-Infinity),
      max:input.max!==''?Number(input.max):(input.type==='range'?100:Infinity),
      step:input.type==='number'&&input.step!=='any'?Number(input.step||1):0,
      base:Number(input.min||input.defaultValue)||0,
      span:input.type==='range'?Math.max(0,Number(input.max||100)-Number(input.min||0)):240*(Number(input.dataset.scrubSpeed)||(Number(input.step)>0?Number(input.step):.01))};
    gesture.releaseKeys=adjustmentKeys(input,finishGesture,{rightCancel:true});
    gesture.field.setPointerCapture(event.pointerId);
    event.preventDefault();event.stopPropagation();
  },true);
  root.addEventListener('pointermove',event=>{
    const state=gesture;if(!state||event.pointerId!==state.pointer)return;
    if(!editable(state.input)){finishGesture(false);return;}
    const numeric=state.input.type==='number';
    const next=scrubRangeStep(state,event.clientX,event.shiftKey,numeric);
    if(!next)return;
    state.moved=true;state.field.dataset.dragging='';
    state.raw=next.raw;state.lastX=event.clientX;
    const value=next.unchanged?state.original:
      numeric&&next.value!==state.min&&next.value!==state.max?Number(next.value.toPrecision(15)):next.value;
    assign(state.input,(event.ctrlKey||event.metaKey)&&!next.unchanged?snapFieldValue(state.input,value,event.shiftKey):value);
    event.preventDefault();event.stopPropagation();
  },true);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])root.addEventListener(type,event=>{
    if(!gesture||event.pointerId!==gesture.pointer)return;
    finishGesture(type==='pointerup');event.preventDefault();event.stopPropagation();
  },true);
  // Prevent the label/native click activation from reapplying an absolute
  // pointer position after the relative drag, without swallowing double-click.
  root.addEventListener('click',event=>{
    if(event.detail>0&&!event.target.closest?.('.property-reset')&&rangeFor(event.target)&&!event.target.classList?.contains('workspace-range-editor')){
      event.preventDefault();event.stopPropagation();
    }
  },true);
  root.addEventListener('dblclick',event=>{
    const input=rangeFor(event.target);
    if(!editable(input)||event.target.classList?.contains('workspace-range-editor'))return;
    event.preventDefault();event.stopPropagation();startEditor(input);
  },true);
  root.addEventListener('keydown',event=>{
    if(gesture&&event.key==='Enter'&&!event.isComposing){
      event.preventDefault();event.stopImmediatePropagation();finishGesture(true);return;
    }
    if(event.key==='Backspace'&&!event.isComposing&&!event.altKey&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!editing){
      const input=rangeFor(root.querySelector('.workspace-range-field:hover'));
      if(!input||event.target.closest?.('textarea,[contenteditable],[role=textbox],select,input')&&
         (event.target!==input||input.closest('[data-number-typing]')))return;
      // Never let a reset fall through to an editor's Delete selection handler.
      event.preventDefault();event.stopImmediatePropagation();
      const value=fieldDefault(input);
      if(value===null||gesture||event.repeat||!editable(input)||input.valueAsNumber===value)return;
      write(input,value);
      return;
    }
    if(event.key==='Escape'&&(gesture||editing)){
      event.preventDefault();event.stopImmediatePropagation();finishGesture(false);finishEditor(false,{focus:true});return;
    }
    if(event.key==='F2'&&!editing&&!event.metaKey&&!event.ctrlKey&&!event.altKey){
      const input=rangeFor(event.target);
      if(input===event.target&&editable(input)){event.preventDefault();event.stopImmediatePropagation();startEditor(input);return;}
    }
    if(!editing||event.target!==editing.editor||event.isComposing)return;
    if(event.key==='Enter'){
      event.preventDefault();event.stopImmediatePropagation();finishEditor(true,{focus:true,validate:true});
    }else if(event.key==='Tab'){
      if(!finishEditor(true,{focus:true,validate:true}))event.preventDefault();
      event.stopPropagation();
    }
  },true);
  return propertyActions(root,{fieldDefault,editable,rangeFor,write,active:()=>!!gesture||!!editing});
}
