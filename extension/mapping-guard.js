import { isMarker, scanCloudFolders } from './cloud-links.js';

export const MANAGED_ROOT_TITLE = 'Tab Group Sync';

// Folder names are evidence for a confirmation prompt, never proof of group identity.
// This inventory only reads the supplied tree and does not adopt or rename anything.
export function inspectMappingRecovery(tree, records = {}) {
  const knownIds = new Set(Object.values(records).map((record) => record.folderId).filter(Boolean));
  const roots = [];
  const candidates = new Map();
  const writable = new Set();
  const ancestors = new Map();
  function candidate(node, source, rootId) {
    if (knownIds.has(node.id)) return;
    const entries = (node.children || []).filter((child) => child.url && !isMarker(child) && !child.unmodifiable).map((child) => ({ bookmarkId: child.id, url: child.url, title: child.title || child.url }));
    candidates.set(node.id, {
      folderId: node.id, parentId: node.parentId ?? null, rootId: rootId ?? null,
      title: node.title || '', tabCount: entries.length, entries,
      syncing: typeof node.syncing === 'boolean' ? node.syncing : null,
      source, marker: null, markerConflict: false
    });
  }
  function visit(node, rootId = null) {
    if (node.unmodifiable) return;
    const folder = !node.url;
    if (folder) {
      writable.add(node.id);
      if (node.title === MANAGED_ROOT_TITLE) {
        roots.push({ folderId: node.id, parentId: node.parentId ?? null, title: node.title, syncing: typeof node.syncing === 'boolean' ? node.syncing : null });
        rootId = node.id;
        for (const child of node.children || []) if (!child.url && !child.unmodifiable) candidate(child, 'managed-root', rootId);
      }
      ancestors.set(node.id, rootId);
    }
    for (const child of node.children || []) visit(child, rootId);
  }
  for (const node of tree) visit(node);
  const markerFolders = scanCloudFolders(tree).filter(({ node }) => writable.has(node.id));
  const ids = new Map();
  for (const folder of markerFolders) for (const id of new Set(folder.links.filter(Boolean).map((link) => link.id))) ids.set(id, (ids.get(id) || 0) + 1);
  let hasValidMarker = false;
  for (const folder of markerFolders) {
    const { node, links, valid } = folder;
    if (valid) hasValidMarker = true;
    // A malformed marker outside our named roots is not sufficient ownership evidence.
    if (!valid && !candidates.has(node.id)) continue;
    if (!candidates.has(node.id)) candidate(node, 'marker', ancestors.get(node.id));
    const entry = candidates.get(node.id);
    if (!entry) continue;
    entry.source = 'marker';
    entry.markerConflict = !valid || ids.get(links[0].id) > 1;
    if (valid) entry.marker = { ...links[0] };
  }
  return { roots, folders: [...candidates.values()], hasEvidence: roots.length > 0 || hasValidMarker };
}
