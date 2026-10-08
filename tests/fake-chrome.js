import { SyncEngine } from '../extension/sync-engine.js';

const copy = (value) => structuredClone(value);
export function fixture() {
  let clock = 10_000;
  let nextUuid = 0;
  let nextNode = 10;
  let nextTab = 1000;
  let nextGroup = 1000;
  const groups = new Map();
  const tabs = new Map();
  const nodes = new Map([['0', { id: '0', title: '' }], ['1', { id: '1', parentId: '0', title: 'Bookmarks bar', folderType: 'bookmarks-bar', syncing: false, index: 0 }]]);
  const local = {};
  const session = {};
  const calls = [];
  let hook;
  const storage = (data) => ({ get: async (key) => ({ [key]: copy(data[key]) }), set: async (values) => { Object.assign(data, copy(values)); } });
  const children = (id) => [...nodes.values()].filter((node) => node.parentId === id).sort((a, b) => a.index - b.index);
  function requireNode(id) { const node = nodes.get(id); if (!node) throw new Error(`Can't find bookmark for id ${id}`); return node; }
  function insert(node, index) {
    const siblings = children(node.parentId).filter((item) => item.id !== node.id);
    siblings.splice(index ?? siblings.length, 0, node);
    siblings.forEach((item, position) => { item.index = position; nodes.set(item.id, item); });
  }
  async function mutation(name, ...args) {
    calls.push({ name, args: copy(args) });
    if (hook) await hook(name, ...args);
  }
  const api = {
    storage: { local: storage(local), session: storage(session) },
    tabGroups: {
      query: async () => copy([...groups.values()]),
      get: async (id) => { if (!groups.has(id)) throw new Error(`No group with id: ${id}`); return copy(groups.get(id)); },
      update: async (id, changes) => { if (!groups.has(id)) throw new Error(`No group with id: ${id}`); Object.assign(groups.get(id), changes); return copy(groups.get(id)); }
    },
    tabs: {
      query: async ({ groupId }) => copy([...tabs.values()].filter((tab) => groupId === undefined || tab.groupId === groupId)),
      create: async (details) => { const tab = { id: ++nextTab, groupId: -1, url: details.url, title: details.url, index: tabs.size, windowId: details.windowId || 1, incognito: false }; tabs.set(tab.id, tab); return copy(tab); },
      group: async ({ tabIds, createProperties }) => { const id = ++nextGroup; groups.set(id, { id, title: '', color: 'grey', windowId: createProperties.windowId }); for (const tabId of tabIds) tabs.get(tabId).groupId = id; return id; },
      remove: async (ids) => { for (const id of Array.isArray(ids) ? ids : [ids]) tabs.delete(id); for (const [id] of groups) if (![...tabs.values()].some((tab) => tab.groupId === id)) groups.delete(id); }
    },
    bookmarks: {
      getTree: async () => { const tree = (node) => ({ ...copy(node), ...(!node.url ? { children: children(node.id).map(tree) } : {}) }); return [{ id: '0', children: children('0').map(tree) }]; },
      get: async (id) => [copy(requireNode(id))],
      getChildren: async (id) => { requireNode(id); return copy(children(id)); },
      create: async (details) => {
        requireNode(details.parentId);
        await mutation('create', details);
        const node = { ...details, id: String(++nextNode) };
        insert(node, details.index);
        return copy(node);
      },
      update: async (id, changes) => { await mutation('update', id, changes); Object.assign(requireNode(id), changes); return copy(requireNode(id)); },
      move: async (id, destination) => {
        await mutation('move', id, destination);
        const node = requireNode(id);
        node.parentId = destination.parentId || node.parentId;
        insert(node, destination.index);
        return copy(node);
      },
      remove: async (id) => { await mutation('remove', id); requireNode(id); nodes.delete(id); }
    }
  };
  const makeEngine = () => new SyncEngine(api, { now: () => clock, uuid: () => `uuid-${++nextUuid}` });
  let engine = makeEngine();
  return {
    api, groups, tabs, nodes, local, session, calls, children,
    get engine() { return engine; },
    advance: (ms = 2000) => { clock += ms; },
    setHook: (value) => { hook = value; },
    restartWorker: () => { engine = makeEngine(); },
    restartBrowser: () => { for (const key of Object.keys(session)) delete session[key]; engine = makeEngine(); },
    group: (id = 1, title = 'Research', windowId = 1) => { groups.set(id, { id, title, windowId, color: 'blue', collapsed: false }); },
    tab: (id, groupId = 1, url = `https://example.test/${id}`, title = `Tab ${id}`, index = id) => { tabs.set(id, { id, groupId, url, title, index, windowId: groups.get(groupId)?.windowId || 1, incognito: false }); },
    closeGroup: (id = 1) => { groups.delete(id); for (const [tabId, tab] of tabs) if (tab.groupId === id) tabs.delete(tabId); engine.noteGroupRemoved(id); },
    record: (groupId = 1) => engine.state.records[engine.session.bindings[groupId]],
    settle: async () => { await engine.reconcile(); clock += 2000; return engine.reconcile(); }
  };
}
