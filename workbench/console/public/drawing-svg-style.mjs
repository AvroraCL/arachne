// The SVG stays in DOMParser's detached XML document. Use the browser's CSS
// declaration parser and selector engine there, never a live or adopted sheet.
// Only the simple static paint subset below can reach either native parser.
const inherited=new Map(Object.entries({
  'font-family':'serif','font-size':'16px','font-weight':'400','font-style':'normal','text-anchor':'start',
  'letter-spacing':'normal','word-spacing':'normal','dominant-baseline':'auto',
  color:'black',fill:'black','fill-rule':'nonzero','fill-opacity':'1','clip-rule':'nonzero',
  stroke:'none','stroke-width':'1','stroke-opacity':'1','stroke-linecap':'butt',
  'stroke-linejoin':'miter','stroke-miterlimit':'4','stroke-dasharray':'none',
  'color-interpolation':'sRGB',visibility:'visible'
}));
const supported=new Set([...inherited.keys(),'display','opacity','overflow','clip-path','stop-color','stop-opacity',
  'transform','transform-origin','transform-box','vector-effect','paint-order','mix-blend-mode']);
const invalid='SVG 样式表仅支持静态绘制属性，请先展开复杂样式';
const limit='SVG 样式表过于复杂，请简化选择器或拆分文件';
const local=/^url\(\s*(["']?)#[^"'\s#();{}]+\1\s*\)$/i;
const compound=/^(?:\*|[-_a-zA-Z][\w-]*)?(?:[.#][-_a-zA-Z][\w-]*)*$/;
const whitespace=/[\t\n\r\f ]+/g;

function specificity(selector){
  // No attributes, pseudo-classes, escaped delimiters, nesting or sibling
  // combinators. Bound chain length before invoking querySelectorAll.
  if(selector.length>384)throw Error(limit);
  const parts=selector.replace(whitespace,' ').replace(/ *> */g,'>').split(/[ >]/);
  if(parts.length>8||parts.some(p=>!p||!compound.test(p)))
    throw Error('SVG 样式选择器仅支持标签、类名、ID、后代和直接子元素');
  const ids=selector.split('#').length-1,classes=selector.split('.').length-1;
  const tags=parts.filter(p=>!'.#*'.includes(p[0])).length;
  if(ids+classes+tags>32)throw Error(limit);
  return ids*1024+classes*32+tags;
}

function clean(text){
  // Do not decode CSS escapes or accept at-rules. Remove complete comments
  // only, so malformed comments cannot hide a declaration from validation.
  const parts=text.split('/*');
  let result=parts.shift();
  for(const part of parts){
    const end=part.indexOf('*/');
    if(end<0)throw Error(invalid);
    result+=part.slice(end+2);
  }
  if(/[@\\\0]|\*\//.test(result))throw Error(invalid);
  return result;
}

function declarations(style,body){
  if(body.length>8192)throw Error(limit);
  // CSSOM normally drops unknown properties without a diagnostic. Check all
  // declarations first, including unmatched rules and overridden values.
  for(const pair of body.split(';')){
    if(!pair.trim())continue;
    const colon=pair.indexOf(':');
    if(colon<1)throw Error(invalid);
    const name=pair.slice(0,colon).trim().toLowerCase();
    const value=pair.slice(colon+1).trim().replace(/!\s*important$/i,'').trim();
    if(!supported.has(name))throw Error('SVG 样式暂不支持属性 '+name.slice(0,48)+'，请先展开外观');
    if(/url\s*\(/i.test(value)&&(!['fill','clip-path'].includes(name)||!local.test(value)))
      throw Error('SVG 样式只能引用本文件内的渐变和裁剪');
    if(!CSS.supports(name,value)||/\b(?:var|attr|env|calc|min|max|clamp|light-dark|if)\s*\(|^revert/i.test(value))
      throw Error('SVG 样式属性 '+name+' 需要静态值');
    if(name==='stroke-width'&&!/^(?:initial|inherit|unset|(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:px)?)$/i.test(value))
      throw Error('请将 SVG 描边宽度转换为像素');
  }
  // CSSStyleDeclaration handles repeated properties, !important and colour
  // syntax consistently with inline style declarations on the SVG itself.
  style.cssText=body;
  return Array.from(style,name=>({name,value:style.getPropertyValue(name),important:style.getPropertyPriority(name)==='important'}));
}

export function resolveSVGStyles(root){
  const doc=root.ownerDocument,sheets=[...root.querySelectorAll('style')];
  if(!sheets.length)return false;
  const all=doc.querySelectorAll('*'),nodes=all.length;
  if(nodes>32768)throw Error(limit);
  const parser=doc.createElementNS(root.namespaceURI,'g').style;
  const matched=new Map();
  let size=0,selectors=0,cost=0;
  for(const sheet of sheets){
    if(sheet.namespaceURI!==root.namespaceURI||sheet.children.length||
      [...sheet.attributes].some(a=>!['id','type','media','class','xml:space'].includes(a.name))||
      !/^(?:text\/css)?$/i.test(sheet.getAttribute('type')?.trim()||'')||
      !/^(?:all)?$/i.test(sheet.getAttribute('media')?.trim()||''))throw Error(invalid);
    const text=sheet.textContent;
    if((size+=text.length)>256*1024)throw Error(limit);
    const css=clean(text);
    const rule=/([^{}]+)\{([^{}]*)\}/gy;
    let end=0;
    while(end<css.length){
      const found=rule.exec(css);
      if(!found){
        if(css.slice(end).trim())throw Error(invalid);
        break;
      }
      end=rule.lastIndex;
      const paint=declarations(parser,found[2]);
      for(const raw of found[1].split(',')){
        const selector=raw.trim(),rank=specificity(selector);
        if(++selectors>2048||(cost+=nodes)>4_000_000)throw Error(limit);
        let elements;
        try{elements=doc.querySelectorAll(selector);}catch{throw Error(invalid);}
        if((cost+=elements.length*(found[2].length+1))>4_000_000)throw Error(limit);
        for(const element of elements){
          const winners=matched.get(element)??new Map();
          matched.set(element,winners);
          for(const prop of paint){
            const prior=winners.get(prop.name);
            if(!prior||(prior.important!==prop.important?prop.important:rank>=prior.rank))
              winners.set(prop.name,{...prop,rank});
          }
        }
      }
    }
  }
  for(const sheet of sheets)sheet.remove();
  for(const [element,winners] of matched){
    const style=element.style;
    if(!style||(!element.parentElement&&element!==root))continue;
    for(const {name,value,important} of winners.values()){
      if(style.getPropertyValue(name)&&(!important||style.getPropertyPriority(name)==='important'))continue;
      element.removeAttribute(name);
      style.setProperty(name,value);
    }
  }
  // SVGLoader inherits an absent property. Keep that inheritance unresolved
  // until local use/symbol copies have been expanded into their new parents.
  for(const element of all){
    const style=element.style;
    if(!style)continue;
    const names=new Set(Array.from(style));
    for(const attr of element.attributes)if(inherited.has(attr.name))names.add(attr.name);
    for(const name of names){
      const value=(style.getPropertyValue(name)||element.getAttribute(name))?.trim().toLowerCase();
      if(!supported.has(name)||!['initial','inherit','unset'].includes(value))continue;
      if(value==='inherit'&&!inherited.has(name))throw Error('SVG 属性 '+name+' 暂不支持显式继承');
      element.removeAttribute(name);
      style.removeProperty(name);
      if(value==='initial'&&inherited.has(name))style.setProperty(name,inherited.get(name));
    }
  }
  return true;
}
