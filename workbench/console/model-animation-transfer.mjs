import {isDeepStrictEqual} from 'node:util';

// Animation uses flat per-object vertex indices across material primitives.
// Only send unique sparse indices to the native correspondence check.
function* bindings(clip){
  for(const bone of clip?.bones??[]){
    yield [bone.object,bone,'weights'];
    for(const [name,binding] of Object.entries(bone.bindings??{}))yield [name,binding,'weights'];
  }
  for(const shape of clip?.shapes??[])yield [shape.object,shape,'deltas'];
}

export function animationVertices(clip){
  const vertices=new Map();
  for(const [name,item,key] of bindings(clip)){
    const rows=item[key];
    if(!rows)continue;
    let used=vertices.get(name);
    for(const index of Object.keys(rows)){
      if(!used){used=new Set();vertices.set(name,used);}
      used.add(Number(index));
    }
  }
  if(vertices.size)return Object.fromEntries(Array.from(vertices,([name,indices])=>[name,Array.from(indices)]));
}

// Only request extra comparisons for actual welds. No full weight tables
// or shape deltas need to cross the registration process boundary.
export function checkAnimationWelds(clip,welds){
  if(!welds)return;
  const links=new Map();
  for(const [name,pairs] of Object.entries(welds)){
    const map=new Map();
    for(const [i,j] of pairs){
      if(!map.has(i))map.set(i,[]);
      if(!map.has(j))map.set(j,[]);
      map.get(i).push(j);map.get(j).push(i);
    }
    links.set(name,map);
  }
  // Inspect only populated bindings. The bidirectional links also catch a
  // missing row, which may depend on a future change to the default weight.
  for(const [name,item,key] of bindings(clip)){
    const map=links.get(name),rows=item[key];
    if(!map||!rows)continue;
    for(const index in rows){
      const others=map.get(Number(index));
      if(!others)continue;
      for(const other of others){
        if(!Object.hasOwn(rows,other)||!isDeepStrictEqual(rows[index],rows[other])){
          const channel=key==='weights'?'骨骼权重':'形态偏移';
          throw Error('「'+name+'」顶点 #'+index+' 和 #'+other+' 的'+channel+'不同，无法合并。请保留分离顶点或统一绑定后再更新');
        }
      }
    }
  }
}

export function transferAnimationVertices(clip,changes){
  if(!changes)return;
  const maps=new Map();
  for(const [object,pairs] of Object.entries(changes)){
    const map=new Map();
    for(const [from,to] of pairs){
      if(!map.has(from))map.set(from,[]);
      map.get(from).push(to);
    }
    maps.set(object,map);
  }
  for(const [name,item,key] of bindings(clip)){
    const map=maps.get(name),rows=item[key];
    if(!map||!rows)continue;
    // Build new tables rather than mutating keys in place. Permutations
    // contain cycles, and an explicit zero can override a nonzero bone weight.
    const next={};
    for(const [index,value] of Object.entries(rows)){
      const targets=map.get(Number(index))??[index];
      for(const target of targets){
        if(Object.hasOwn(next,target)){
          if(!isDeepStrictEqual(next[target],value))throw Error('动画绑定发生重叠，请检查网格');
          continue;
        }
        next[target]=Array.isArray(value)?[...value]:value;
      }
    }
    item[key]=next;
  }
}
