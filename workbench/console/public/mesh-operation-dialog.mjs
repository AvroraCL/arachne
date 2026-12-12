import {enhanceSelectMenu} from './paint-select.mjs';
import {modelTemplates} from './model-templates.mjs';
export const meshLabels={deleteObjects:'删除物体',deleteElements:'删除网格元素',addPrimitive:'添加网格',extrude:'挤出面区域',inset:'内插面',bevel:'边倒角',loop:'环切并滑移',mirror:'镜像',array:'线性阵列',difference:'布尔差集',weld:'按距离合并'};

export function createMeshOperationDialog({request,preview,focus}){
  const dialog=document.createElement('dialog');dialog.className='paint-form-dialog mesh-smoothing-dialog';
  dialog.innerHTML='<form><header><h2></h2></header><div class="paint-form-content"></div><footer class="paint-form-footer"><span role="alert"></span><button type="button" name="preview">预览</button><button type="button" name="cancel">取消</button><button class="primary" type="submit">应用</button></footer></form>';
  document.body.append(dialog);
  const form=dialog.querySelector('form'),content=form.querySelector('.paint-form-content'),status=form.querySelector('[role=alert]');
  let origin,source,index,objects,version=0,pending=false,clear=null,fields={};
  let countTimer,countInFlight=false,countQueued=false;
  function resetPreview(){clearTimeout(countTimer);countQueued=false;version++;clear?.();clear=null;status.textContent='';}
  function field(name,text,input){
    const label=document.createElement('label');label.append(text,input);content.append(label);fields[name]=input;return input;
  }
  function numeric(name,text,value,step,min,max){
    const input=document.createElement('input');input.type='number';input.value=value;input.required=true;input.step=step;
    if(min!=null)input.min=min;if(max!=null)input.max=max;input.dataset.scrubNumber='';
    field(name,text,input);
  }
  function select(name,text,options,value){
    const input=document.createElement('select');
    for(const [v,label] of options)input.add(new Option(label,String(v)));
    if(value!=null)input.value=value;
    field(name,text,input);enhanceSelectMenu(input);return input;
  }
  function controls(op){
    source=op;fields={};
    content.querySelectorAll('label:not([data-history])').forEach(el=>el.remove());
    const creation=op?.type==='addPrimitive';
    form.elements.preview.hidden=form.querySelector('[type=submit]').hidden=creation;
    if(!op||creation)return;
    const {type}=op;
    // UI axes follow Blender's Z-up frame. The project file uses glTF Y-up.
    const axis={X:'X',Y:'Z',Z:'Y'}[op.axis]??'X';
    if(type==='mirror'||type==='array')select('axis','局部轴',[['X','X'],['Y','Y'],['Z','Z']],axis);
    if(type==='array')numeric('count','数量',op.count??4,1,2,128);
    if(type==='array'||type==='mirror')select('material','副本材质',[['shared','共享材质'],['unique','独立材质槽']],op.uniqueMaterial?'unique':'shared');
    if(['extrude','inset','bevel','mirror','array'].includes(type)){
      const label={extrude:'法线距离',inset:'内插宽度',bevel:'倒角宽度',mirror:'镜像平面偏移',array:'间距'}[type];
      numeric('mm',label+'（mm）',op.mm==null?(type==='mirror'?0:10):op.mm*(axis==='Y'&&fields.axis?-1:1),'any',
        type==='bevel'||type==='inset'?0.000001:undefined);
    }
    if(type==='weld'){
      numeric('mm','合并距离（局部 mm）',op.mm??.1,'any',0);
      const centroid=document.createElement('input');centroid.type='checkbox';centroid.checked=op.centroid===true;
      field('centroid','向质心合并',centroid);
      const checkbox=document.createElement('input');
      checkbox.type='checkbox';checkbox.checked=op.useUnselected===true;
      checkbox.title='允许选中顶点焊到附近的未选中顶点；关闭向质心合并时保留目标位置';
      field('useUnselected','未选中项',checkbox);
      const sharp=document.createElement('input');
      sharp.type='checkbox';sharp.checked=op.sharpEdges===true;
      sharp.title='在焊缝两侧的自定义法线不连续时保留分离法线，并标记锐边';
      field('sharpEdges','锐边',sharp);
    }
    if(type==='bevel')numeric('segments','段数',op.segments??1,1,1,32);
    if(type==='loop')numeric('factor','沿边位置（%）',100*(op.factor??.5),'any',.001,99.999);
    if(index==null&&['extrude','inset','loop','bevel'].includes(type))
      select('scope','编辑范围',[['result','当前网格'],['source','原件及其镜像、阵列副本']],'result');
    if(type==='difference'){
      const choices=objects.filter(o=>o.id!==op.node).map(o=>[o.id,o.label]);
      if(op.cutter!=null&&!choices.some(([id])=>id===op.cutter))choices.push([op.cutter,op.cutterName??'物体 '+op.cutter]);
      select('cutter','切割物体',choices,op.cutter);
    }
  }
  function payload(){
    const op={...source},axis=fields.axis?.value;
    if(axis)op.axis={X:'X',Y:'Z',Z:'Y'}[axis];
    if(fields.mm)op.mm=fields.mm.valueAsNumber*(axis==='Y'?-1:1);
    if(op.type==='weld'&&!(op.mm>0))throw Error('合并距离必须大于零');
    if(fields.centroid)op.centroid=fields.centroid.checked;
    if(fields.sharpEdges)op.sharpEdges=fields.sharpEdges.checked;
    if(fields.useUnselected)op.useUnselected=fields.useUnselected.checked;
    if(fields.factor)op.factor=fields.factor.valueAsNumber/100;
    if(fields.count)op.count=fields.count.valueAsNumber;
    if(fields.material)op.uniqueMaterial=fields.material.value==='unique';
    if(fields.segments)op.segments=fields.segments.valueAsNumber;
    if(fields.cutter){
      if(fields.cutter.value==='')throw Error('需要另一个物体作为切割体');
      op.cutter=Number(fields.cutter.value);
    }
    return {operation:op,index,beforeModifiers:fields.scope?.value==='source',useCurrentMesh:fields.reset?.checked===true};
  }
  async function apply(isPreview){
    if(!source||source.type==='addPrimitive'||pending||!form.reportValidity())return;
    resetPreview();const token=version;
    try{
      const body=payload();pending=isPreview?'preview':'save';
      for(const el of form.elements)el.disabled=true;
      if(isPreview)form.elements.cancel.disabled=false;
      status.textContent=isPreview?'正在计算预览…':'正在保存…';
      const result=await request(origin,{...body,preview:isPreview});
      if(token!==version||!dialog.open)return;
      if(isPreview){
        clear=preview(body.operation,result.parts);
        const layers=result.paintLayers??[];
        status.textContent=(body.operation.type==='weld'?'将合并 '+result.mergedCount+' 个顶点 · ':'')+result.faceCount+' 个面'+(layers.length?' · 请核对高亮区域的涂装：'+layers.join('、'):'');
      }
      else dialog.close();
    }catch(e){
      if(token===version){
        status.textContent=e.message;
        if(index==null&&source&&!fields.reset&&e.message.includes('操作栈之后源模型已更新')){
          const input=document.createElement('input');input.type='checkbox';field('reset','使用当前网格作为新起点',input);
        }
      }
    }
    finally{if(token===version){pending=false;for(const el of form.elements)el.disabled=false;}}
  }
  async function updateCount(){
    if(countInFlight){countQueued=true;return;}
    if(!dialog.open||source?.type!=='weld'||pending||!form.checkValidity())return;
    const token=version;
    countInFlight=true;
    try{
      const result=await request(origin,{...payload(),preview:true,countOnly:true});
      if(dialog.open&&token===version)status.textContent='将合并 '+result.mergedCount+' 个顶点';
    }catch(error){if(dialog.open&&token===version)status.textContent=error.message;}
    finally{
      countInFlight=false;
      if(countQueued){countQueued=false;void updateCount();}
    }
  }
  function scheduleCount(){
    resetPreview();
    if(source?.type!=='weld'||!form.checkValidity())return;
    status.textContent='正在计算合并数量…';
    countTimer=setTimeout(updateCount,120);
  }
  form.oninput=scheduleCount;form.onsubmit=e=>{e.preventDefault();void apply(false);};
  form.elements.preview.onclick=()=>void apply(true);form.elements.cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(pending==='save')e.preventDefault();};
  dialog.onclose=()=>{resetPreview();pending=false;for(const el of form.elements)el.disabled=false;focus();};
  return {
    async open(op,context,items){
      if(dialog.open)return;
      origin=context;objects=items;index=undefined;resetPreview();content.replaceChildren();
      const title=meshLabels[op?.type]??'建模操作栈';form.querySelector('h2').textContent=title;dialog.setAttribute('aria-label',title);
      controls(op);dialog.showModal();if(op?.type==='weld')scheduleCount();
      if(!op){
        const token=version;
        try{
          const steps=await request(context,{history:true});if(!dialog.open||token!==version)return;
          if(!steps.length){status.textContent='当前工程没有网格操作';return;}
          const selector=select('step','操作',steps.map((s,i)=>[i,(i+1)+' · '+meshLabels[s.type]+' · '+(items.find(o=>o.id===s.node)?.label??s.nodeName??'物体 '+s.node)]),steps.length-1);
          selector.closest('label').dataset.history='';
          const choose=()=>{
            resetPreview();index=Number(selector.value);const step=steps[index],added=step.type==='addPrimitive',fixed=added||['deleteObjects','deleteElements'].includes(step.type);
            controls(fixed?null:step);
            form.elements.preview.disabled=form.querySelector('[type="submit"]').disabled=fixed;
            if(fixed&&!added)status.textContent=meshLabels[step.type]+' · 可通过工程历史撤销';
            if(step.type==='weld')scheduleCount();
            if(added)status.textContent=modelTemplates[step.shape]+' · 游标位置 ('+step.position.join(', ')+')';
          };selector.onchange=choose;choose();
        }catch(e){if(dialog.open)status.textContent=e.message;}
      }
    },
    isOpen:()=>dialog.open,dispose(){resetPreview();dialog.remove();}
  };
}
