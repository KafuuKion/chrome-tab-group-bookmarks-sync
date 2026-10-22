// The marker travels with Chrome bookmark sync, independent of an unpacked extension's ID.
export const MARKER_PREFIX = 'about:blank#tab-group-bookmarks-sync=';
export const MARKER_TITLE = '标签组同步关联信息（请保留）';
export const COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
export const isMarker = (node) => typeof node.url === 'string' && node.url.startsWith(MARKER_PREFIX);
export function markerUrl(record) {
  return MARKER_PREFIX + encodeURIComponent(JSON.stringify({ version: 1, id: record.id, color: COLORS.has(record.color) ? record.color : 'grey', ...(record.datedTitle ? { dated: true } : {}) }));
}
export function parseMarker(node) {
  if (!isMarker(node) || node.url.length > 2048) return null;
  try {
    const data = JSON.parse(decodeURIComponent(node.url.slice(MARKER_PREFIX.length)));
    if (data.version !== 1 || typeof data.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(data.id) || ['constructor', 'prototype', '__proto__'].includes(data.id) || !COLORS.has(data.color)) return null;
    return { id: data.id, color: data.color, ...(data.dated === true ? { dated: true } : {}) };
  } catch { return null; }
}
export function scanCloudFolders(tree) {
  const folders = [];
  function visit(node, parent) {
    if (!node.url && !node.unmodifiable) {
      const markers = (node.children || []).filter(isMarker);
      const links = markers.map(parseMarker);
      if (markers.length) folders.push({ node, parent, links, valid: links.every(Boolean) && new Set(links.map((link) => link?.id)).size === 1 });
    }
    for (const child of node.children || []) visit(child, node);
  }
  for (const node of tree) visit(node, null);
  return folders;
}
