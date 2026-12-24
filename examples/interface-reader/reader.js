'use strict';
const byId = id => document.getElementById(id);
const pages = Array.from(document.querySelectorAll('article'));
const tabs = document.querySelector('nav');
const side = document.querySelector('aside');
const menu = byId('menu'), hits = byId('hits'), query = byId('q');
const small = matchMedia('(max-width:820px)');
const btn = byId('copy');
const catalog = [];
let active, headings = [], copyTimer;

for (const table of document.querySelectorAll('table')) {
  const labels = Array.from(table.querySelectorAll('th'), cell => cell.textContent);
  for (const row of table.tBodies[0]?.rows || []) {
    Array.from(row.cells).forEach((cell, index) => cell.dataset.field = labels[index]);
  }
}

for (const page of pages) {
  let section = page.id;
  for (const el of page.querySelectorAll('h2,h3,p,li,tr,pre')) {
    if (el.matches('h2,h3')) section = el.id;
    if (el.closest('details') || el.parentElement.closest('li')) continue;
    const text = el.textContent.trim().replace(/\s+/g, ' ');
    if (text) catalog.push({section, page: page.dataset.tab, text});
  }
}

function positionDrawer() {
  side.style.setProperty('--navbottom', Math.ceil(tabs.getBoundingClientRect().bottom) + 'px');
}
function drawer(open) {
  open = open && small.matches;
  side.classList.toggle('open', open);
  tabs.classList.toggle('open', open);
  document.body.classList.toggle('show-menu', open);
  menu.setAttribute('aria-expanded', String(open));
  menu.textContent = open ? '关闭目录' : '目录与搜索';
  if (open) positionDrawer();
}
menu.onclick = () => drawer(!side.classList.contains('open'));
window.addEventListener('resize', () => {
  if (!small.matches) drawer(false);
  else if (side.classList.contains('open')) positionDrawer();
});

function trackHeading() {
  if (!headings.length) return;
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 3;
  const current = atEnd ? headings.at(-1) :
    headings.findLast(h => h.getBoundingClientRect().top <= 120) || headings[0];
  const links = side.querySelectorAll('section:not([hidden])[data-list] a');
  for (const a of links) {
    if (a.dataset.target === current.id) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  }
}
function route() {
  let target;
  try { target = byId(decodeURIComponent(location.hash.slice(1))); } catch {}
  active = target?.closest('article') || pages[0];
  pages.forEach(p => p.hidden = p !== active);
  for (const list of side.querySelectorAll('[data-list]')) list.hidden = list.dataset.list !== active.id;
  for (const link of tabs.querySelectorAll('a')) {
    if (link.dataset.tab === active.id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('title').textContent = active.dataset.title;
  byId('scope').textContent = active.dataset.scope;
  byId('assets').hidden = active.id !== 'sample';
  document.title = active.dataset.title.startsWith('Arachne') ? active.dataset.title : active.dataset.title + ' · Arachne';
  clearTimeout(copyTimer);
  btn.textContent = active.id === 'sample' ? '复制 PR 说明' : '复制 PR 模板';
  drawer(false);
  hits.hidden = true;
  query.value = '';
  side.scrollTop = 0;
  headings = Array.from(active.querySelectorAll('h2[id],h3[id]'));
  if (target && target !== active && active.contains(target)) {
    target.scrollIntoView({block:'start'});
    const onPage = [...side.querySelectorAll('[data-target]')].find(a => a.dataset.target === target.id);
    if (onPage && onPage.offsetTop > side.clientHeight - 42) side.scrollTop = onPage.offsetTop - side.clientHeight / 2;
  } else window.scrollTo(0,0);
  trackHeading();
}
window.addEventListener('hashchange', route);
window.addEventListener('scroll', trackHeading, {passive:true});
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (a) {
    const same = a.hash === location.hash;
    drawer(false);
    hits.hidden = true;
    if (same) { e.preventDefault(); route(); }
  } else if (!e.target.closest('.search')) hits.hidden = true;
});

function search() {
  const word = query.value.trim().toLowerCase();
  hits.hidden = !word;
  hits.replaceChildren();
  if (!word) return;
  const found = new Set();
  for (const {page,section,text} of catalog) {
    const index = text.toLowerCase().indexOf(word);
    if (index < 0 || found.has(section)) continue;
    found.add(section);
    const a = document.createElement('a'), name = document.createElement('small');
    const mark = document.createElement('mark');
    a.href = '#' + section;
    name.textContent = page + ' / ' + byId(section).textContent.trim().slice(0,38);
    mark.textContent = text.slice(index,index+word.length);
    a.append(name, text.slice(Math.max(0,index-16),index), mark, text.slice(index+word.length,index+word.length+42));
    hits.appendChild(a);
    if (found.size === 20) break;
  }
  if (!found.size) hits.textContent = '未找到相关内容，请换一个关键词。';
}
query.oninput = search;
query.onfocus = search;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { hits.hidden = true; drawer(false); query.blur(); }
  if (event.target === query && event.key === 'Enter' && !event.isComposing)
    hits.querySelector('a')?.click();
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault(); drawer(true); query.focus(); query.select();
  }
});

byId('top').onclick = () => { drawer(false); window.scrollTo(0,0); };
byId('print').onclick = () => window.print();
byId('close').onclick = () => byId('manual').close();
btn.onclick = async () => {
  const sample = active.id === 'sample';
  const text = byId(sample ? 'draft' : 'tpl').textContent;
  const original = sample ? '复制 PR 说明' : '复制 PR 模板';
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = byId('raw');
    box.value = text;
    byId('manual').showModal(); box.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch {}
    if (!done) return;
    byId('manual').close();
  }
  clearTimeout(copyTimer);
  btn.textContent = '已复制';
  copyTimer = setTimeout(() => { btn.textContent = original; }, 1800);
};
// One copy of each font supplies both the stylesheet and the example downloads.
if (byId('bundled')) {
  const files = JSON.parse(byId('bundled').textContent);
  const styles = document.createElement('style');
  let css = byId('theme').textContent;
  for (const [path, [mime, data]] of Object.entries(files)) {
    const ref = 'data:' + mime + ';base64,' + data;
    css = css.replaceAll('url("' + path + '")', 'url("' + ref + '")');
    for (const link of document.querySelectorAll('a[data-file]')) {
      if (link.dataset.file === path) link.href = ref;
    }
  }
  styles.textContent = css;
  document.head.prepend(styles);
  byId('bundled').remove();
}
route();
