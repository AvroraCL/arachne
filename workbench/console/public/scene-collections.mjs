const MAX_COLLECTIONS = 128;
const MAX_NAME = 100;
const MAX_OBJECT_FLAGS = 2048;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function cleanName(value) {
  if (typeof value !== 'string') throw Error('集合名称无效');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Error('集合名称无效');
  }
  return trimmed;
}

export function nextCollectionName(collections, base = '集合') {
  const taken = new Set(collections.map(c => c.name));
  let index = 1;
  while (taken.has(`${base} ${index}`)) index++;
  return `${base} ${index}`;
}

function uniqueNames(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item === 'string' && item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function normalizeSceneCollections(value) {
  if (!value || typeof value !== 'object') {
    return { collections: [], members: {}, unselectable: [], holdout: [] };
  }
  const collections = Array.isArray(value.collections) ? value.collections.map(c => ({
    id: c.id,
    name: c.name,
    parentId: c.parentId ?? null,
    ...(c.excluded === true ? { excluded: true } : {}),
    ...(c.selectable === false ? { selectable: false } : {}),
    ...(c.holdout === true ? { holdout: true } : {})
  })) : [];
  const members = value.members && typeof value.members === 'object' && !Array.isArray(value.members)
    ? { ...value.members }
    : {};
  const unselectable = uniqueNames(value.unselectable);
  const holdout = uniqueNames(value.holdout);
  return { collections, members, unselectable, holdout, ...(value.transformLocks && {transformLocks:{...value.transformLocks}}) };
}

export function validateSceneCollections(value) {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('场景集合数据无效');
  for (const key of Object.keys(value)) {
    if (!['collections', 'members', 'unselectable', 'holdout','transformLocks'].includes(key)) {
      throw Error('场景集合数据无效');
    }
  }
  const { collections, members, unselectable, holdout } = value;
  if(value.transformLocks!==undefined){
    const locks=value.transformLocks;
    if(!locks||typeof locks!=='object'||Array.isArray(locks)||Object.keys(locks).length>MAX_OBJECT_FLAGS)throw Error('变换锁数据无效');
    for(const [key,mask] of Object.entries(locks)){
      if(!/^[a-f0-9]{64}:\d+$/.test(key)||!Number.isInteger(mask)||mask<1||mask>511)throw Error('变换锁数据无效');
    }
  }
  if (!Array.isArray(collections) || collections.length > MAX_COLLECTIONS) {
    throw Error('场景集合数量无效');
  }
  const byId = new Map();
  for (const entry of collections) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('场景集合项无效');
    for (const key of Object.keys(entry)) {
      if (!['id', 'name', 'parentId', 'excluded', 'selectable', 'holdout'].includes(key)) {
        throw Error('场景集合项无效');
      }
    }
    if (typeof entry.id !== 'string' || !ID_RE.test(entry.id) || byId.has(entry.id)) {
      throw Error('场景集合标识无效');
    }
    cleanName(entry.name);
    if (entry.parentId !== null && entry.parentId !== undefined && typeof entry.parentId !== 'string') {
      throw Error('父级集合标识无效');
    }
    for (const flag of ['excluded', 'selectable', 'holdout']) {
      if (entry[flag] !== undefined && typeof entry[flag] !== 'boolean') {
        throw Error('场景集合开关无效');
      }
    }
    byId.set(entry.id, entry);
  }
  for (const entry of collections) {
    let cursor = entry.parentId ?? null;
    const seen = new Set([entry.id]);
    while (cursor !== null) {
      if (!byId.has(cursor) || seen.has(cursor)) throw Error('场景集合层级无效');
      seen.add(cursor);
      cursor = byId.get(cursor).parentId ?? null;
    }
  }
  if (!members || typeof members !== 'object' || Array.isArray(members)) {
    throw Error('场景集合成员映射无效');
  }
  for (const [obj, colId] of Object.entries(members)) {
    if (!obj || typeof colId !== 'string' || !byId.has(colId)) {
      throw Error('场景集合成员无效');
    }
  }
  for (const list of [unselectable, holdout]) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > MAX_OBJECT_FLAGS) throw Error('场景物体限制开关无效');
    for (const item of list) {
      if (typeof item !== 'string' || !item) throw Error('场景物体限制开关无效');
    }
  }
}

function compactState(state) {
  const out = {
    collections: state.collections.map(c => ({
      id: c.id,
      name: c.name,
      parentId: c.parentId ?? null,
      ...(c.excluded === true ? { excluded: true } : {}),
      ...(c.selectable === false ? { selectable: false } : {}),
      ...(c.holdout === true ? { holdout: true } : {})
    })),
    members: { ...state.members }
  };
  const unselectable = uniqueNames(state.unselectable);
  const holdout = uniqueNames(state.holdout);
  if (unselectable.length) out.unselectable = unselectable;
  if (holdout.length) out.holdout = holdout;
  if(Object.keys(state.transformLocks||{}).length)out.transformLocks=state.transformLocks;
  validateSceneCollections(out);
  if (!out.collections.length && !Object.keys(out.members).length && !unselectable.length && !holdout.length && !out.transformLocks) {
    return undefined;
  }
  return out;
}

export function applySceneCollectionsCommand(current, command) {
  if (!command || typeof command !== 'object') throw Error('场景集合命令无效');
  const { action } = command;
  const state = normalizeSceneCollections(current);
  const { collections, members } = state;
  const byId = new Map(collections.map(c => [c.id, c]));

  if (action === 'add') {
    if (collections.length >= MAX_COLLECTIONS) throw Error(`最多可创建 ${MAX_COLLECTIONS} 个集合`);
    const parentId = command.parentId ?? null;
    if (parentId !== null && !byId.has(parentId)) throw Error('父级集合不存在');
    const id = typeof command.id === 'string' && ID_RE.test(command.id) && !byId.has(command.id)
      ? command.id
      : (globalThis.crypto?.randomUUID?.() ?? `col-${Date.now()}-${collections.length + 1}`);
    const name = command.name !== undefined ? cleanName(command.name) : nextCollectionName(collections);
    collections.push({ id, name, parentId });
    if (Array.isArray(command.objects)) {
      for (const obj of command.objects) {
        if (typeof obj === 'string' && obj) members[obj] = id;
      }
    }
  } else if (action === 'rename') {
    const target = byId.get(command.id);
    if (!target) throw Error('集合不存在');
    target.name = cleanName(command.name);
  } else if (action === 'remove') {
    const target = byId.get(command.id);
    if (!target) throw Error('集合不存在');
    const fallbackParent = target.parentId ?? null;
    const nextCollections = collections.filter(c => c.id !== target.id);
    for (const c of nextCollections) {
      if (c.parentId === target.id) c.parentId = fallbackParent;
    }
    for (const [obj, colId] of Object.entries(members)) {
      if (colId === target.id) {
        if (fallbackParent) members[obj] = fallbackParent;
        else delete members[obj];
      }
    }
    state.collections = nextCollections;
  } else if (action === 'move') {
    const target = byId.get(command.id);
    if (!target) throw Error('集合不存在');
    const parentId = command.parentId ?? null;
    if (parentId !== null) {
      if (!byId.has(parentId)) throw Error('目标父级集合不存在');
      if (collectionSubtreeIds(collections, target.id).has(parentId)) {
        throw Error('不能将集合移入自身或子集合');
      }
    }
    target.parentId = parentId;
  } else if (action === 'assign') {
    const targetId = command.collectionId ?? null;
    if (targetId !== null && !byId.has(targetId)) throw Error('目标集合不存在');
    if (!Array.isArray(command.objects) || !command.objects.length) throw Error('请选择物体');
    for (const obj of command.objects) {
      if (typeof obj !== 'string' || !obj) continue;
      if (targetId === null) delete members[obj];
      else members[obj] = targetId;
    }
  } else if (action === 'setFlag') {
    const target = byId.get(command.id);
    if (!target) throw Error('集合不存在');
    if (!['excluded', 'selectable', 'holdout'].includes(command.flag) || typeof command.value !== 'boolean') {
      throw Error('场景集合开关无效');
    }
    if (command.flag === 'excluded') {
      if (command.value) target.excluded = true; else delete target.excluded;
    } else if (command.flag === 'selectable') {
      if (!command.value) target.selectable = false; else delete target.selectable;
    } else if (command.flag === 'holdout') {
      if (command.value) target.holdout = true; else delete target.holdout;
    }
  } else if(action==='setTransformLock'){
    const {key,bit,value}=command;
    if(typeof key!=='string'||!/^[a-f0-9]{64}:\d+$/.test(key)||!Number.isInteger(bit)||bit<0||bit>8||typeof value!=='boolean')throw Error('变换锁无效');
    const locks=state.transformLocks??={}, mask=locks[key]||0;
    locks[key]=value?mask|(1<<bit):mask&~(1<<bit);
    if(!locks[key])delete locks[key];
  } else if (action === 'setObjectFlag') {
    if (!['selectable', 'holdout'].includes(command.flag) || typeof command.value !== 'boolean') {
      throw Error('场景物体限制开关无效');
    }
    if (!Array.isArray(command.objects) || !command.objects.length) throw Error('请选择物体');
    const key = command.flag === 'selectable' ? 'unselectable' : 'holdout';
    const set = new Set(state[key]);
    const shouldAdd = command.flag === 'selectable' ? !command.value : command.value;
    for (const obj of command.objects) {
      if (typeof obj !== 'string' || !obj) continue;
      if (shouldAdd) set.add(obj);
      else set.delete(obj);
    }
    state[key] = [...set];
  } else {
    throw Error('未知的场景集合操作');
  }

  return compactState(state);
}

export function collectionSubtreeIds(collections, rootId) {
  const result = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of collections) {
      if (c.parentId && result.has(c.parentId) && !result.has(c.id)) {
        result.add(c.id);
        grew = true;
      }
    }
  }
  return result;
}

export function collectionObjectIds(sceneCollections, collectionId, sceneItems) {
  const { collections, members } = normalizeSceneCollections(sceneCollections);
  const subtree = collectionSubtreeIds(collections, collectionId);
  return sceneItems
    .filter(item => subtree.has(members[item.sourceLabel ?? item.label]))
    .map(item => item.id);
}

export function collectionEffectiveFlags(sceneCollections, collectionId) {
  return collectionFlagLookup(sceneCollections)(collectionId);
}

// One lookup per snapshot. Resolving parent flags never needs the mesh table.
function collectionFlagLookup(sceneCollections) {
  const collections = Array.isArray(sceneCollections?.collections) ? sceneCollections.collections : [];
  const byId = new Map(collections.map(c => [c.id, c]));
  const flags = new Map();
  return id => {
    if (!flags.has(id)) flags.set(id, resolveFlags(byId, id));
    return flags.get(id);
  };
}

function resolveFlags(byId, collectionId) {
  const self = byId.get(collectionId);
  if (!self) {
    return { excluded: false, selectable: true, holdout: false, inheritedExcluded: false, inheritedUnselectable: false, inheritedHoldout: false };
  }
  let inheritedExcluded = false, inheritedUnselectable = false, inheritedHoldout = false;
  let cursor = self.parentId ?? null;
  const seen = new Set([self.id]);
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    const anc = byId.get(cursor);
    if (anc.excluded === true) inheritedExcluded = true;
    if (anc.selectable === false) inheritedUnselectable = true;
    if (anc.holdout === true) inheritedHoldout = true;
    cursor = anc.parentId ?? null;
  }
  const excluded = self.excluded === true || inheritedExcluded;
  const selectable = self.selectable !== false && !inheritedUnselectable;
  const holdout = self.holdout === true || inheritedHoldout;
  return { excluded, selectable, holdout, inheritedExcluded, inheritedUnselectable, inheritedHoldout };
}

export function objectEffectiveFlags(sceneCollections, sourceName) {
  return sceneRestrictionIndex(sceneCollections).objectFlags(sourceName);
}

export function sceneRestrictionIndex(sceneCollections) {
  const data = normalizeSceneCollections(sceneCollections);
  const flags = collectionFlagLookup(data);
  const locked = new Set(data.unselectable), masked = new Set(data.holdout);
  const excluded = new Set(), unselectable = new Set(locked), holdout = new Set(masked);
  for (const [obj, colId] of Object.entries(data.members)) {
    const col = flags(colId);
    if (col.excluded) excluded.add(obj);
    if (!col.selectable) unselectable.add(obj);
    if (col.holdout) holdout.add(obj);
  }
  return {
    data, excluded, unselectable, holdout, collectionFlags: flags,
    objectFlags: name => resolveObjectFlags(flags(data.members[name]), locked.has(name), masked.has(name))
  };
}

function resolveObjectFlags(colFlags, ownUnselectable, ownHoldout) {
  const inheritedExcluded = !!colFlags?.excluded;
  const inheritedUnselectable = colFlags ? !colFlags.selectable : false;
  const inheritedHoldout = !!colFlags?.holdout;
  return {
    excluded: inheritedExcluded,
    selectable: !ownUnselectable && !inheritedUnselectable,
    holdout: ownHoldout || inheritedHoldout,
    ownUnselectable,
    ownHoldout,
    inheritedUnselectable,
    inheritedHoldout
  };
}

export function excludedObjectNames(sceneCollections) {
  return sceneRestrictionIndex(sceneCollections).excluded;
}

export function unselectableObjectNames(sceneCollections) {
  return sceneRestrictionIndex(sceneCollections).unselectable;
}

export function holdoutObjectNames(sceneCollections) {
  return sceneRestrictionIndex(sceneCollections).holdout;
}
