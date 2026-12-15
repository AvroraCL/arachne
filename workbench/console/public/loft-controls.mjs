export function loftControls(content,op){
  const grid=document.createElement('div');grid.className='loft-grid';
  grid.innerHTML='<span>X</span><span>Y</span><span>Z</span><span>半径 A</span><span>半径 B</span><span></span>';
  const add=document.createElement('button');add.type='button';add.textContent='添加截面';
  const title=document.createElement('span');title.textContent='截面中心与半径（毫米，相对三维游标）';
  content.append(title,grid,add);
  for(const el of [title,add,grid])el.dataset.loft='';
  const rows=[];
  const change=()=>grid.dispatchEvent(new Event('input',{bubbles:true}));
  function append(values){
    const inputs=values.map((value,i)=>{
      const field=document.createElement('input');field.type='number';field.step='any';
      field.required=true;field.value=value;if(i>=3)field.min=.001;
      field.setAttribute('aria-label',grid.children[i].textContent);field.dataset.scrubNumber='';
      grid.append(field);return field;
    });
    const remove=document.createElement('button');remove.textContent='×';remove.type='button';remove.title='移除截面';
    remove.onclick=()=>{
      if(rows.length<=2)return;
      rows.splice(rows.indexOf(inputs),1);inputs.forEach(input=>input.remove());remove.remove();change();
    };
    grid.append(remove);rows.push(inputs);
  }
  for(const row of op.sections??[[0,0,0,100,100],[0,0,400,90,90],[220,0,700,60,60]])append(row);
  add.onclick=()=>{
    if(rows.length>=64)return;
    const row=rows.at(-1).map(input=>input.valueAsNumber);
    row[2]+=200;append(row);change();rows.at(-1)[0].focus();
  };
  return ()=>rows.map(row=>row.map(input=>input.valueAsNumber));
}
