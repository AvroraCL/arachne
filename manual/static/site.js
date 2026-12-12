'use strict';
const $ = s => document.querySelector(s);
const all = s => [...document.querySelectorAll(s)];
const en = document.documentElement.lang === 'en';
const t = (zh, english) => en ? english : zh;
const menu = $('.mobile');
const versions = $('details');
const finder = $('#finder');
const input = $('#finder input');
const results = $('.results');
const lightbox = $('#lightbox');
const norm = text => text.toLowerCase().normalize('NFKC').replace(/\s+/g,' ').trim();
const words = text => norm(text).split(' ').filter(Boolean);

function toggleMenu(open) {
  document.body.classList.toggle('open',open);
  menu.setAttribute('aria-expanded',String(open));
}
menu.onclick = () => toggleMenu(!document.body.classList.contains('open'));
document.addEventListener('click', e => {
  if(!versions.contains(e.target)) versions.open=false;
  if(!e.target.closest('.mobile,nav')) toggleMenu(false);
});
for (const a of all('.language,.versions a')) {
  a.addEventListener('click',()=>{a.hash=location.hash;});
}
const sections=all('article section');
const toc=all('.toc a');
function highlight(){
  const visible=sections.filter(s=>!s.hidden);
  const last=window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-2;
  const current=last?visible.at(-1):visible.findLast(s=>s.getBoundingClientRect().top<=116)||visible[0];
  toc.forEach(a=>a.classList.toggle('active',a.hash==='#'+current?.id));
}
addEventListener('scroll',highlight,{passive:true});
addEventListener('resize',highlight);
addEventListener('load',highlight);
const msg=(parent,text)=>{
  const p=document.createElement('p');
  p.textContent=text;
  parent.replaceChildren(p);
};
if(document.body.classList.contains('shortcuts')){
  const filter=$('#filter');
  filter.hidden=false;
  const empty=document.createElement('p');
  empty.textContent=t('没有匹配的快捷键，请换个关键词。','No matching shortcut. Try another word.');
  filter.after(empty);
  function filterRows(){
    const terms=words(filter.value);
    sections.forEach((s,i)=>{
      const rows=[...s.querySelectorAll('tbody tr')];
      for(const row of rows)row.hidden=!terms.every(w=>norm(s.querySelector('h2').textContent+' '+row.textContent).includes(w));
      s.hidden=toc[i].hidden=rows.every(row=>row.hidden);
    });
    empty.hidden=sections.some(s=>!s.hidden);
    highlight();
  }
  filter.oninput=filterRows;
  filterRows();
}
let index,active;
function select(n){
  const links=all('.results a');
  if(!links.length)return;
  active=(n+links.length)%links.length;
  links.forEach((a,i)=>a.toggleAttribute('aria-current',i===active));
  links[active].scrollIntoView({block:'nearest'});
}
function render(){
  if(!index)return;
  const terms=words(input.value);
  const matches=index.map(item=>{
    const heading=norm(item.title+' '+item.section);
    const body=norm(item.text);
    const rank=terms.map(w=>heading.includes(w)?5:body.includes(w)?1:0);
    const score=rank.includes(0)?-1:rank.reduce((a,b)=>a+b,0);
    return {...item,score};
  }).filter(row=>terms.length?row.score>=0:!row.section).sort((a,b)=>b.score-a.score);
  if(!matches.length)return msg(results,t('没有找到相关内容。试试“打包”或“机位”。','No results. Try “pack” or “camera”.'));
  results.replaceChildren();
  for(const item of matches){
    const a=document.createElement('a');
    a.href=item.url;
    a.textContent=[item.title,item.section].filter(Boolean).join('  /  ');
    a.onclick=()=>finder.close();
    if(terms.length&&item.text){
      const sub=document.createElement('small');
      const start=Math.max(0,norm(item.text).indexOf(terms[0])-24);
      sub.textContent=(start?'…':'')+item.text.slice(start,start+135);
      a.append(sub);
    }
    results.append(a);
  }
  select(0);
}
async function search(){
  versions.open=false;toggleMenu(false);
  if(!finder.open)finder.showModal();
  input.focus();input.select();
  if(!index){
    msg(results,t('正在加载…','Loading…'));
    try{
      const response=await fetch('search.json');
      if(!response.ok)throw Error();
      index=await response.json();
    }catch{return msg(results,t('搜索索引无法加载。请检查网络后重新打开搜索。','Could not load the search index. Reopen search to retry.'));}
  }
  render();
}
if(/Mac|iPhone|iPad/.test(navigator.platform))$('kbd').textContent='⌘ K';
$('.search').onclick=search;
input.oninput=render;
input.onkeydown=e=>{
  if(e.isComposing)return;
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault();select(active+(e.key==='ArrowDown'?1:-1)); }
  if(e.key==='Enter'){e.preventDefault();$('.results a[aria-current]')?.click();}
};
document.addEventListener('keydown',e=>{
  if(e.isComposing)return;
  if(e.key==='Escape'){versions.open=false;toggleMenu(false);}
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!lightbox.open){e.preventDefault();search();}
});
finder.onclick=e=>{if(e.target===finder)finder.close();};
lightbox.onclick=()=>lightbox.close();
for(const img of all('article p img,.demo')){
  img.tabIndex=0;
  img.setAttribute('role','button');
  img.onclick=()=>{
    const zoom=$('#lightbox img');
    zoom.src=img.src;zoom.alt=img.alt;
    lightbox.showModal();
  };
  img.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();img.click();}};
  if(!img.classList.contains('demo'))img.after(document.createTextNode(img.alt));
}
for(const button of all('[data-frame]')){
  button.onclick=()=>{
    for(const b of all('[data-frame]'))b.setAttribute('aria-pressed',String(b===button));
    $('.demo').src=button.dataset.frame;$('.demo').alt=button.textContent;
  };
}
const range=$('.compare input');
if(range){
  range.oninput=()=>$('.compare').style.setProperty('--split',range.value+'%');
  range.oninput();
}
for(const pre of all('pre')){
  const copy=document.createElement('button');
  copy.textContent=t('复制','Copy');
  copy.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(pre.querySelector('code').textContent.trim());
      copy.textContent=t('已复制','Copied');
    }catch{
      const range=document.createRange();range.selectNodeContents(pre.querySelector('code'));
      getSelection().removeAllRanges();getSelection().addRange(range);
      copy.textContent=t('请手动复制','Copy selection');
    }
    setTimeout(()=>copy.textContent=t('复制','Copy'),1800);
  };
  pre.prepend(copy);
}
