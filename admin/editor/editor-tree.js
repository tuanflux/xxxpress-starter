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

export function moveNumberLabel(side, moveNumber) {
  return side === "black" ? `${moveNumber}...` : `${moveNumber}.`;
}

export function renderTree(host, tree, selectedId, onSelect, initialSide = "red", initialMoveNumber = 1) {
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[char]));
  const afterMove = (side, moveNumber) => side === "black"
    ? { side: "red", moveNumber: moveNumber + 1 }
    : { side: "black", moveNumber };
  const renderSequence = (firstNode, side, moveNumber, variation = false) => {
    let node = firstNode;
    let currentSide = side;
    let currentNumber = moveNumber;
    let first = true;
    let markup = "";
    while (node) {
      const children = node.children || [];
      const isBranchRoot = variation && first;
      markup += `<div class="editor-move-line ${currentSide === "black" ? "black-move" : "red-move"}">
        <button type="button" class="editor-move ${node.id === selectedId ? "selected" : ""} ${variation ? "variation" : ""}" data-editor-node="${escape(node.id)}">
          <span class="move-number">${moveNumberLabel(currentSide, currentNumber)}</span>
          <strong>${escape(node.move_notation || node.move_coord)}</strong>
          ${node.nag ? `<b class="move-nag">${escape(node.nag)}</b>` : ""}
          ${node.comment ? '<span class="comment-mark" title="Có bình chú">✎</span>' : ""}
        </button>
        <span class="editor-move-actions">
          ${isBranchRoot ? `<button type="button" data-tree-action="promote" data-node-id="${escape(node.id)}" title="Đôn làm nhánh chính">⇧</button>` : ""}
          <button type="button" data-tree-action="delete" data-node-id="${escape(node.id)}" title="Xóa nhánh từ đây">×</button>
        </span>
      </div>`;
      const nextPosition = afterMove(currentSide, currentNumber);
      if (children.length > 1) {
        markup += `<div class="editor-variation-group"><span class="variation-label">Biến phụ</span>${children.slice(1)
          .map((child) => renderSequence(child, nextPosition.side, nextPosition.moveNumber, true)).join("")}</div>`;
      }
      node = children[0] || null;
      currentSide = nextPosition.side;
      currentNumber = nextPosition.moveNumber;
      first = false;
    }
    return `<div class="editor-line-sequence ${variation ? "variation-sequence" : ""}">${markup}</div>`;
  };
  host.innerHTML = tree.children.length
    ? `${renderSequence(tree.children[0], initialSide, initialMoveNumber)}${tree.children.length > 1
      ? `<div class="editor-variation-group root-variation-group"><span class="variation-label">Biến khai cuộc</span>${tree.children.slice(1)
        .map((node) => renderSequence(node, initialSide, initialMoveNumber, true)).join("")}</div>`
      : ""}`
    : '<p class="editor-empty">Chưa có nước đi. Chọn quân trên bàn để bắt đầu.</p>';
  host.onclick = (event) => {
    const button = event.target.closest("[data-editor-node]");
    if (button) onSelect(button.dataset.editorNode);
  };
}

export function listNags() {
  return [...NAGS];
}
