const MAX_COLLECTIONS = 128;
const MAX_NAME = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function cleanName(value) {
  if (typeof value !== 'string') throw Error('集合名称无效');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(value)) {
    throw Error('集合名称无效');
  }
  return trimmed;
}

function nextCollectionName(collections, base = '集合') {
  const taken = new Set(collections.map(c => c.name));
  let index = 1;
  while (taken.has(`${base} ${index}`)) index++;
  return `${base} ${index}`;
}

export function normalizeSceneCollections(value) {
  if (!value || typeof value !== 'object') return { collections: [], members: {} };
  const collections = Array.isArray(value.collections) ? value.collections.map(c => ({
    id: c.id,
    name: c.name,
    parentId: c.parentId ?? null
  })) : [];
  const members = value.members && typeof value.members === 'object' && !Array.isArray(value.members)
    ? { ...value.members }
    : {};
  return { collections, members };
}

export function validateSceneCollections(value) {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('场景集合数据无效');
  for (const key of Object.keys(value)) {
    if (key !== 'collections' && key !== 'members') throw Error('场景集合数据无效');
  }
  const { collections, members } = value;
  if (!Array.isArray(collections) || collections.length > MAX_COLLECTIONS) {
    throw Error('场景集合数量无效');
  }
  const byId = new Map();
  for (const entry of collections) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('场景集合项无效');
    for (const key of Object.keys(entry)) {
      if (key !== 'id' && key !== 'name' && key !== 'parentId') throw Error('场景集合项无效');
    }
    if (typeof entry.id !== 'string' || !ID_RE.test(entry.id) || byId.has(entry.id)) {
      throw Error('场景集合标识无效');
    }
    cleanName(entry.name);
    if (entry.parentId !== null && entry.parentId !== undefined && typeof entry.parentId !== 'string') {
      throw Error('父级集合标识无效');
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
  } else {
    throw Error('未知的场景集合操作');
  }

  validateSceneCollections(state);
  if (!state.collections.length && !Object.keys(state.members).length) return undefined;
  return state;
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
