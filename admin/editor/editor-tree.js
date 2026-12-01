const NAGS = ["", "!", "?", "!!", "??", "!?", "?!"];

export function createTree() {
  return { id: "root", comment: "", nag: "", children: [] };
}

export function indexTree(tree) {
  const nodes = new Map([[tree.id, tree]]);
  const parents = new Map();
  const visit = (node) => {
    for (const child of node.children || []) {
      nodes.set(child.id, child);
      parents.set(child.id, node);
      visit(child);
    }
  };
  visit(tree);
  return { nodes, parents };
}

export function pathToNode(tree, nodeId) {
  if (nodeId === tree.id) return [];
  const { nodes, parents } = indexTree(tree);
  let node = nodes.get(nodeId);
  if (!node) return [];
  const path = [];
  while (node && node.id !== tree.id) {
    path.unshift(node);
    node = parents.get(node.id);
  }
  return path;
}

export function addMove(tree, parentId, move) {
  const parent = indexTree(tree).nodes.get(parentId);
  if (!parent) throw new Error("Không tìm thấy vị trí cần nối nước đi.");
  const coord = move.move_coord || move.move_uci;
  const existing = (parent.children || []).find((node) => node.move_coord === coord);
  if (existing) return existing;
  const child = {
    id: crypto.randomUUID(),
    parent_id: parentId,
    ply: Number(parent.ply || 0) + 1,
    move_uci: coord,
    move_coord: coord,
    move_notation: move.move_notation || "",
    comment: "",
    nag: "",
    eval_badge: "",
    children: [],
  };
  parent.children ||= [];
  parent.children.push(child);
  return child;
}

export function promoteMove(tree, nodeId) {
  const { parents } = indexTree(tree);
  const parent = parents.get(nodeId);
  if (!parent) return false;
  const index = parent.children.findIndex((node) => node.id === nodeId);
  if (index <= 0) return false;
  parent.children.unshift(parent.children.splice(index, 1)[0]);
  return true;
}

export function deleteBranch(tree, nodeId) {
  const { parents } = indexTree(tree);
  const parent = parents.get(nodeId);
  if (!parent) return false;
  parent.children = parent.children.filter((node) => node.id !== nodeId);
  return true;
}

export function renderTree(host, tree, selectedId, onSelect) {
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[char]));
  const renderNode = (node, branch = false) => {
    const children = node.children || [];
    const variationMarkup = children.slice(1).map((child) =>
      `<li class="variation-branch"><span class="variation-label">Biến phụ</span>${renderNode(child, true)}</li>`
    ).join("");
    const mainMarkup = children[0] ? renderNode(children[0]) : "";
    return `<div class="editor-move-line">
      <button type="button" class="editor-move ${node.id === selectedId ? "selected" : ""} ${branch ? "variation" : ""}" data-editor-node="${escape(node.id)}">
        <span>${Number(node.ply) || 1}${Number(node.ply) % 2 ? "." : "..."}</span>
        <strong>${escape(node.move_notation || node.move_coord)}</strong>
        ${node.nag ? `<b class="move-nag">${escape(node.nag)}</b>` : ""}
        ${node.comment ? '<span class="comment-mark" title="Có bình chú">✎</span>' : ""}
      </button>
      <span class="editor-move-actions">
        ${branch ? `<button type="button" data-tree-action="promote" data-node-id="${escape(node.id)}" title="Đôn làm nhánh chính">⇧</button>` : ""}
        <button type="button" data-tree-action="delete" data-node-id="${escape(node.id)}" title="Xóa nhánh từ đây">×</button>
      </span>
    </div>
    ${mainMarkup || variationMarkup ? `<ul class="editor-move-children">${mainMarkup}${variationMarkup}</ul>` : ""}`;
  };
  host.innerHTML = tree.children.length
    ? `<ol class="editor-move-tree">${tree.children.map((node, index) => `<li>${renderNode(node, index > 0)}</li>`).join("")}</ol>`
    : '<p class="editor-empty">Chưa có nước đi. Chọn quân trên bàn để bắt đầu.</p>';
  host.onclick = (event) => {
    const button = event.target.closest("[data-editor-node]");
    if (button) onSelect(button.dataset.editorNode);
  };
}

export function listNags() {
  return [...NAGS];
}
