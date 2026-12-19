import {setupRangeInput,fieldDefault} from './workspace-range-input.mjs';
import {rangePercent} from './uv-selection-geometry.mjs';
export {rangePercent} from './uv-selection-geometry.mjs';

export function axisField(axis,input){
  const field=document.createElement('span'),tag=document.createElement('span');
  field.className='workspace-range-field workspace-axis-field';
  tag.className='workspace-axis-tag';tag.textContent=axis;tag.setAttribute('aria-hidden','true');
  input.dataset.scrubNumber='';
  field.append(tag,input);
  return field;
}

export function formatTransformField(input,tool,unit){
  input.dataset.scrubDefault=tool==='scale'?'1':'0';
  const suffix=tool==='translate'?unit:tool==='rotate'?'°':'';
  if(input.dataset.scrubSuffix!==suffix)input.dataset.scrubSuffix=suffix;
  if(tool==='scale')input.dataset.scrubDecimals='3';
  else if(input.hasAttribute('data-scrub-decimals'))delete input.dataset.scrubDecimals;
}

export function numericReadout(value){
  if(!Number.isFinite(value))return '';
  const magnitude=Math.abs(value);
  if(magnitude>=1e7||magnitude>0&&magnitude<.0001)return Number(value.toPrecision(5)).toExponential();
  return String(Number(value.toFixed(4)));
}

export function setupRangeControls(root=document){
  const inputs=new WeakMap(),mark=setupRangeInput(root);
  const native=HTMLInputElement.prototype;
  const numeric=input=>input.type==='number'&&!input.hasAttribute('data-native-range')&&!input.classList.contains('workspace-range-editor')&&(input.hasAttribute('data-scrub-number')||input.matches('#properties input,#model-numeric input,.shader-params input,#drawing-layer-opacity,.paint-form-dialog input[type=number],#settings-dialog input[type=number],#delivery-dialog input[type=number]'));
  const supported=input=>input.type==='range'?!input.hasAttribute('data-native-range'):numeric(input);
  function sync(input){
    if(!supported(input))return;
    const fill=numeric(input)&&(input.min===''||input.max==='')?0:rangePercent(input.value,input.min===''?0:input.min,input.dataset.scrubDisplayMax??(input.max===''?100:input.max));
    const value=Number(fill.toFixed(4))+'%';
    if(input.style.getPropertyValue('--range-fill')!==value)input.style.setProperty('--range-fill',value);
    const presentation=inputs.get(input);
    if(!presentation)return;
    presentation.field.style.setProperty('--range-fill',value);
    mark(input);
    if(numeric(input)){
      const number=input.dataset.scrubDecimals==='3'&&Number.isFinite(input.valueAsNumber)?input.valueAsNumber.toFixed(3):numericReadout(input.valueAsNumber);
      const label=number?number+(input.dataset.scrubSuffix||''):'';
      if(presentation.readout.textContent!==label)presentation.readout.textContent=label;
    }else if(presentation.owned){
      const step=input.step||'1',places=step.includes('e-')?Number(step.split('e-')[1]):(step.split('.')[1]||'').length;
      presentation.readout.textContent=Number(input.value).toFixed(Math.min(4,places))+(input.dataset.scrubSuffix||'');
    }
  }
  function enhance(input){
    if(!supported(input))return;
    if(!inputs.has(input)){
      const number=numeric(input);
      input.classList.add(number?'workspace-number-input':'workspace-range');
      if(number)input.dataset.scrubNumber='';
      const field=input.parentElement?.classList.contains('workspace-range-field')?input.parentElement:document.createElement('span');
      field.classList.add('workspace-range-field');field.dataset.kind=number?'number':'range';
      field.title=[input.title,'拖动调整，Shift 精调，Ctrl 吸附','双击或 F2 输入数值或算式，如 x/2，Esc 取消',
        '右键收藏或复制参数',fieldDefault(input)!==null?'Backspace 恢复默认值':''].filter(Boolean).join('\n');
      const sibling=input.nextElementSibling;
      let readout=number?null:sibling?.matches('output,#zoom-label,.workspace-range-value')?sibling:input.closest('.vp-setting')?.querySelector('output');
      const owned=!readout||readout.dataset.rangeOwned==='true';
      if(!readout){readout=document.createElement('span');readout.className='workspace-range-value';readout.dataset.rangeOwned='true';readout.setAttribute('aria-hidden','true');}
      readout?.classList.add('workspace-range-value');
      if(field!==input.parentElement){input.before(field);field.append(input);if(readout)field.append(readout);}
      else if(readout&&readout.parentElement!==field)field.append(readout);
      // Keep existing outputs immediately after the native input: application
      // readout formatters and IDs continue working, now inside the numeric bar.
      inputs.set(input,{field,readout,owned});
      if(number){
        input.addEventListener('beforeinput',event=>{if(event.inputType)field.dataset.numberTyping='';});
        input.addEventListener('blur',()=>delete field.dataset.numberTyping);
      }
      // Restore/default/preset code often assigns values without emitting input.
      // Update only presentation; never synthesize edits or save events.
      for(const key of ['value','valueAsNumber']){
        const descriptor=Object.getOwnPropertyDescriptor(native,key);
        if(!descriptor?.set||Object.hasOwn(input,key))continue;
        Object.defineProperty(input,key,{configurable:true,enumerable:descriptor.enumerable,
          get(){return descriptor.get.call(this);},set(value){descriptor.set.call(this,value);sync(this);}});
      }
    }
    sync(input);
  }
  function scan(node){
    if(node instanceof HTMLInputElement)enhance(node);
    node.querySelectorAll?.('input[type=range],input[type=number]').forEach(enhance);
  }
  scan(root);
  root.addEventListener('input',event=>{if(event.target instanceof HTMLInputElement)enhance(event.target);},true);
  root.addEventListener('change',event=>{if(event.target instanceof HTMLInputElement)enhance(event.target);},true);
  root.addEventListener('reset',event=>queueMicrotask(()=>scan(event.target)));
  new MutationObserver(records=>{
    for(const record of records){
      if(record.type==='attributes'&&record.target instanceof HTMLInputElement)enhance(record.target);
      else for(const node of record.addedNodes)scan(node);
    }
  }).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['min','max','step','value','disabled','type','data-scrub-suffix','data-scrub-decimals','data-scrub-default']});
}

if(typeof document!=='undefined')setupRangeControls(document);
