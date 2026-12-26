import {enhanceSelectMenu} from './paint-select.mjs';
const count=['数量',6,1,1000000,1],seed=['种子',1,0,4294967295,1];
const offset={x:['X (mm)',0],y:['Y (mm)',0],z:['Z (mm)',0]};
export const geometryFields={
  line:['线性阵列',{count,...offset,x:['X (mm)',100]}],
  ring:['环形阵列',{count,radius:['半径 (mm)',100,.001]}],
  scatter:['表面散布',{count,seed}],
  transform:['变换',{...offset,angle:['旋转 (°)',0],scale:['缩放',1,.00001]}],
  randomize:['随机变化',{seed,angle:['旋转 ±°',30,0],scale:['缩放 ±',.2,0,.999]}]
};

// Each node consumes the output of the preceding node. Assets store parameters
// only. Scene references (scatter targets, render pass files) stay in the host.
export function nodeChain(parent,schema,initial,onChange=()=>{}){
  let rows=structuredClone(initial);
  const el=(tag,cls='')=>Object.assign(document.createElement(tag),{className:cls});
  const root=el('section','node-chain'),toolbar=el('div','chain-tools'),nodes=el('div'),message=el('output');
  const picker=el('select');
  for(const [key,[label]] of Object.entries(schema))picker.add(new Option(label,key));
  picker.setAttribute('aria-label','节点类型');
  toolbar.append(picker);root.append(nodes,toolbar,message);parent.append(root);
  enhanceSelectMenu(picker);
  function button(container,text,title,action){
    const b=el('button');b.type='button';b.textContent=text;b.title=title;b.setAttribute('aria-label',title);
    b.onclick=()=>{message.textContent='';action();};
    container.append(b);
  }
  function changed(){
    draw();root.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function draw(){
    nodes.replaceChildren();
    rows.forEach((row,i)=>{
      const box=el('div','chain-node'),header=el('div','chain-tools'),name=el('strong'),grid=el('div','chain-fields');
      const [label,fields]=schema[row.type];
      name.textContent=(i+1)+'  '+label;
      header.append(name);box.append(header,grid);nodes.append(box);
      function move(j){[rows[i],rows[j]]=[rows[j],rows[i]];changed();}
      if(i)button(header,'↑','上移',()=>move(i-1));
      if(i+1<rows.length)button(header,'↓','下移',()=>move(i+1));
      button(header,'×','移除',()=>{rows.splice(i,1);changed();});
      for(const [key,[caption,defaultValue,min,max,step='any',options]] of Object.entries(fields)){
        const label=el('label'),control=el(options?'select':'input');
        if(options){
          for(const [id,name] of options)control.add(new Option(name,id));
          control.onchange=()=>{row[key]=Number(control.value);};
        }else{
          control.type='number';control.step=step;control.required=true;
          if(min!=null)control.min=min;if(max!=null)control.max=max;
          control.oninput=()=>{row[key]=control.valueAsNumber;};
        }
        row[key]??=defaultValue;control.value=row[key];
        label.append(caption,control);grid.append(label);
        if(options)enhanceSelectMenu(control);
      }
    });
    onChange(rows);
  }
  button(toolbar,'＋','添加节点',()=>{if(rows.length<128){rows.push({type:picker.value});changed();}});
  button(toolbar,'保存','保存节点资产',()=>{
    if(!root.closest('form').reportValidity())return;
    const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,nodes:rows})],{type:'application/json'}));
    a.download='Arachne-nodes.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  });
  button(toolbar,'载入','载入节点资产',()=>{
    const file=el('input');file.type='file';file.accept='.json';
    file.onchange=async()=>{
      try{
        const f=file.files[0];if(!f||f.size>131072)throw Error();
        const {version,nodes}=JSON.parse(await f.text());
        if(version!==1||!Array.isArray(nodes)||!nodes.length||nodes.length>128)throw Error();
        for(const row of nodes){
          if(typeof row?.type!=='string'||!Object.hasOwn(schema,row.type))throw Error();
          const fields=schema[row.type][1];
          if(Object.keys(row).some(k=>k!=='type'&&(!Object.hasOwn(fields,k)||!Number.isFinite(row[k]))))throw Error();
        }
        rows=nodes;changed();
      }catch{message.textContent='节点资产格式不匹配';}
    };
    file.click();
  });
  draw();
  return ()=>structuredClone(rows);
}
