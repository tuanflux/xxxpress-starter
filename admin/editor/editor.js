import "/js/board-renderer.js?v=4";
import {
  addMove, createTree, deleteBranch, indexTree, listNags, moveNumberLabel, pathToNode,
  promoteMove, renderTree,
} from "/admin-assets/editor/editor-tree.js";
import { createBoardEditor, notation, parseFen } from "/admin-assets/editor/editor-board.js";
import { createEnginePanel } from "/admin-assets/editor/editor-engine.js";

const $ = (selector) => document.querySelector(selector);
const gameIdMatch = window.location.pathname.match(/^\/admin\/editor\/(\d+)\/?$/);
let enginePanel = null;
const state = {
  gameId: gameIdMatch ? Number(gameIdMatch[1]) : null,
  slug: null,
  setupFen: "",
  tree: createTree(),
  selectedId: "root",
  metadata: {
    title: "Ván cờ mới", red_player: "", black_player: "", event: "",
    year: null, result: "unknown", opening: "", chapter_id: null,
  },
  setupMode: false,
  dirty: false,
  saving: false,
  duplicatePending: false,
  libraryCategories: [],
};
const boardHost = $("#editor-board");
let pendingMoveSnapshot = null;
let draggedFrom = null;

const board = createBoardEditor(boardHost, {
  fen: "",
  onMove: acceptMove,
  onWarning: showMessage,
  onSetupSquare: editSetupSquare,
});

function showMessage(message, error = false) {
  const element = $("#editor-message");
  element.textContent = message || "";
  element.classList.toggle("error", Boolean(error));
}

function markDirty() {
  state.dirty = true;
}

function currentPath() {
  return pathToNode(state.tree, state.selectedId);
}

function syncTreeNotations() {
  const initial = parseFen(state.setupFen);
  const visit = (parent, position, side) => {
    for (const node of parent.children || []) {
      const nextBoard = position.map((row) => row.slice());
      const coord = node.move_coord || node.move_uci || "";
      if (/^[0-8][0-9][0-8][0-9]$/.test(coord)) {
        const [fx, fy, tx, ty] = [...coord].map(Number);
        const piece = nextBoard[fy]?.[fx];
        if (piece) {
          node.move_notation = notation(nextBoard, coord);
          nextBoard[ty][tx] = piece;
          nextBoard[fy][fx] = null;
        }
      }
      visit(node, nextBoard, side === "red" ? "black" : "red");
    }
  };
  visit(state.tree, initial.board, initial.side);
}

function positionAtSelected() {
  enginePanel?.cancelAnalysis();
  syncTreeNotations();
  const position = parseFen(state.setupFen);
  let currentBoard = position.board.map((row) => row.slice());
  let side = position.side;
  let last = {};
  for (const node of currentPath()) {
    const coord = node.move_coord;
    if (!coord || coord.length !== 4) continue;
    const [fx, fy, tx, ty] = [...coord].map(Number);
    if (!currentBoard[fy]?.[fx]) continue;
    const piece = currentBoard[fy][fx];
    currentBoard[ty][tx] = piece;
    currentBoard[fy][fx] = null;
    last = { from: { x: fx, y: fy }, to: { x: tx, y: ty }, color: piece.color };
    side = piece.color === "red" ? "black" : "red";
  }
  board.setPosition(currentBoard, side, last);
  $("#editor-turn").textContent = `Lượt ${side === "red" ? "Đỏ" : "Đen"}`;
  const path = currentPath();
  $("#editor-ply").textContent = path.length
    ? `${path.length} ply · ${path[path.length - 1].move_notation || path[path.length - 1].move_coord}`
    : "Vị trí ban đầu";
  $("#editor-branch-state").textContent = path.some((node) => {
    const parent = indexTree(state.tree).parents.get(node.id);
    return parent?.children?.[0]?.id !== node.id;
  }) ? "Biến phụ" : "Nhánh chính";
  syncCommentEditor();
}

function renderMoveTree() {
  syncTreeNotations();
  const initial = parseFen(state.setupFen);
  const fullMove = Number(state.setupFen.trim().split(/\s+/)[5]) || 1;
  renderTree($("#editor-tree"), state.tree, state.selectedId, (nodeId) => {
    state.selectedId = nodeId;
    positionAtSelected();
    renderMoveTree();
  }, initial.side, fullMove);
}

function syncCommentEditor() {
  const node = indexTree(state.tree).nodes.get(state.selectedId) || state.tree;
  $("#editor-comment").value = node.comment || "";
  $("#editor-nags").querySelectorAll("button").forEach((button) => {
    button.classList.toggle("active", button.dataset.nag === (node.nag || ""));
  });
}

function acceptMove(move, { engine = false } = {}) {
  const before = pendingMoveSnapshot;
  pendingMoveSnapshot = null;
  try {
    const node = addMove(state.tree, state.selectedId, move);
    state.selectedId = node.id;
    markDirty();
    positionAtSelected();
    renderMoveTree();
    if (before) {
      window.ChessPressBoardAnimator?.animate(before, board.board, {
        boardId: "editor-board",
        direction: "forward",
        engine,
      });
    }
    showMessage("");
  } catch (error) {
    showMessage(error.message, true);
  }
}

function editSetupSquare({ board: currentBoard, x, y, setBoard }) {
  const next = currentBoard.map((row) => row.slice());
  const choice = $("#editor-piece").value;
  if (choice === "erase") next[y][x] = null;
  else {
    const [color, name] = choice.split(":");
    next[y][x] = { color, name };
  }
  setBoard(next);
  $("#editor-fen").value = board.fen;
  state.setupFen = board.fen;
  state.tree = createTree();
  state.selectedId = "root";
  markDirty();
  renderMoveTree();
}

function metadataFromForm() {
  return {
    title: $("#editor-title").value.trim() || "Ván cờ mới",
    red_player: $("#editor-red").value.trim(),
    black_player: $("#editor-black").value.trim(),
    event: $("#editor-event").value.trim(),
    year: $("#editor-year").value ? Number($("#editor-year").value) : null,
    result: $("#editor-result").value,
    opening: $("#editor-opening").value.trim(),
    chapter_id: $("#editor-chapter").value ? Number($("#editor-chapter").value) : null,
  };
}

function fillMetadata(metadata) {
  state.metadata = { ...state.metadata, ...metadata };
  $("#editor-title").value = state.metadata.title || "Ván cờ mới";
  $("#editor-red").value = state.metadata.red_player || "";
  $("#editor-black").value = state.metadata.black_player || "";
  $("#editor-event").value = state.metadata.event || "";
  $("#editor-year").value = state.metadata.year || "";
  $("#editor-result").value = state.metadata.result || "unknown";
  $("#editor-opening").value = state.metadata.opening || "";
  $("#editor-chapter").value = state.metadata.chapter_id || "";
}

function buildPayload() {
  state.metadata = metadataFromForm();
  return { game_id: state.gameId, setup_fen: state.setupFen || board.fen, tree: state.tree, metadata: state.metadata };
}

function flattenCategories(nodes, depth = 0, items = []) {
  for (const node of nodes) {
    items.push({ ...node, depth });
    flattenCategories((node.children || []).filter((child) => child.type === "category"), depth + 1, items);
  }
  return items;
}

function findLibraryNode(type, id, nodes = state.libraryCategories) {
  for (const node of nodes) {
    if (node.type === type && String(node.id) === String(id)) return node;
    const found = findLibraryNode(type, id, node.children || []);
    if (found) return found;
  }
  return null;
}

function setSaveOptions(select, items, placeholder, selectedId = "") {
  select.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>` + items.map((item) =>
    `<option value="${item.id}" ${String(item.id) === String(selectedId) ? "selected" : ""}>${escapeHtml(item.title || item.name)}</option>`
  ).join("");
}

async function loadSaveLibrary() {
  const response = await fetch("/api/admin/library/tree");
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
  state.libraryCategories = result.categories || [];
}

function saveLocationForChapter(chapterId) {
  if (!chapterId) return null;
  let match = null;
  const visit = (nodes, category = null) => {
    for (const node of nodes) {
      const currentCategory = node.type === "category" ? node : category;
      if (node.type === "chapter" && String(node.id) === String(chapterId)) {
        const book = findLibraryNode("book", node.book_id);
        match = { category: currentCategory, book, chapter: node };
        return;
      }
      visit(node.children || [], currentCategory);
    }
  };
  visit(state.libraryCategories);
  return match;
}

function updateSaveBooks(selectedBookId = "") {
  const categoryId = $("#editor-save-category").value;
  const category = findLibraryNode("category", categoryId);
  const books = (category?.children || []).filter((node) => node.type === "book");
  setSaveOptions($("#editor-save-book"), books, "Chọn sách", selectedBookId);
  $("#editor-save-book").disabled = !books.length;
  updateSaveChapters();
}

function updateSaveChapters(selectedChapterId = "") {
  const bookId = $("#editor-save-book").value;
  const book = findLibraryNode("book", bookId);
  const chapters = (book?.children || []).filter((node) => node.type === "chapter");
  setSaveOptions($("#editor-save-chapter"), chapters, "Chọn chương", selectedChapterId);
  $("#editor-save-chapter").disabled = !chapters.length;
}

async function openSaveDialog(duplicate = false) {
  try {
    await loadSaveLibrary();
    const categories = flattenCategories(state.libraryCategories);
    if (!categories.length) throw new Error("Chưa có danh mục thư viện. Hãy tạo danh mục trước khi lưu.");
    state.duplicatePending = duplicate;
    const currentLocation = saveLocationForChapter(state.metadata.chapter_id);
    setSaveOptions($("#editor-save-category"), categories, "Chọn danh mục", currentLocation?.category?.id || "");
    updateSaveBooks(currentLocation?.book?.id || "");
    updateSaveChapters(currentLocation?.chapter?.id || "");
    $("#editor-save-title").value = $("#editor-title").value.trim() || "Ván cờ mới";
    $("#editor-save-heading").textContent = duplicate ? "Tạo bản sao trong thư viện" : "Chọn vị trí lưu ván";
    $("#editor-save-confirm").textContent = duplicate ? "Tạo bản sao mới" : "Lưu ván cờ";
    $("#editor-save-message").textContent = "";
    $("#editor-save-dialog").showModal();
  } catch (error) {
    showMessage(error.message, true);
  }
}

async function saveGame(duplicate = false, chapterId = null, title = null) {
  if (state.saving) return;
  state.saving = true;
  const button = duplicate ? $("#editor-duplicate") : $("#editor-save");
  button.disabled = true;
  $("#editor-save-confirm").disabled = true;
  try {
    const payload = buildPayload();
    if (chapterId) payload.metadata.chapter_id = Number(chapterId);
    if (title) payload.metadata.title = title.trim();
    const endpoint = duplicate && state.gameId
      ? `/api/admin/editor/${state.gameId}/duplicate`
      : "/api/admin/editor/save";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(duplicate ? { ...payload, game_id: null } : payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
    state.gameId = result.game_id;
    state.slug = result.slug;
    state.metadata.chapter_id = payload.metadata.chapter_id;
    $("#editor-chapter").value = payload.metadata.chapter_id || "";
    $("#editor-title").value = payload.metadata.title;
    $("#editor-record-label").textContent = `Đang sửa: ${payload.metadata.title}`;
    history.replaceState(null, "", `/admin/editor/${result.game_id}`);
    $("#editor-preview").href = result.viewer_url || "/";
    state.dirty = false;
    showMessage(duplicate ? "Đã tạo bản sao mới, bản gốc không thay đổi." : "Đã lưu ván cờ.");
    $("#editor-save-dialog").close();
  } catch (error) {
    if ($("#editor-save-dialog").open) {
      $("#editor-save-message").textContent = error.message;
      $("#editor-save-message").classList.add("error");
    } else showMessage(error.message, true);
  } finally {
    state.saving = false;
    button.disabled = false;
    $("#editor-save-confirm").disabled = false;
  }
}

async function loadGame(id) {
  const response = await fetch(`/api/admin/editor/game/${id}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
  state.gameId = result.game_id;
  state.slug = result.slug;
  state.setupFen = result.setup_fen;
  state.tree = result.tree || createTree();
  state.selectedId = state.tree.id || "root";
  fillMetadata(result.metadata || {});
  $("#editor-record-label").textContent = `Đang sửa: ${state.metadata.title || "Ván cờ"}`;
  board.setFen(state.setupFen);
  $("#editor-fen").value = board.fen;
  $("#editor-preview").href = result.viewer_url || "/";
  renderMoveTree();
  positionAtSelected();
  state.dirty = false;
}

async function loadChapters() {
  const response = await fetch("/api/admin/editor/chapters");
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || `HTTP ${response.status}`);
  $("#editor-chapter").innerHTML = '<option value="">Không gắn vào sách</option>' +
    (data.items || []).map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join("");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[char]));
}

function navigate(step) {
  const beforeLength = currentPath().length;
  const before = step === "back" || step === "forward"
    ? window.ChessPressBoardAnimator?.snapshot(boardHost, board.board)
    : null;
  const path = currentPath();
  if (step === "start") state.selectedId = "root";
  else if (step === "back") state.selectedId = path.length > 1 ? path[path.length - 2].id : "root";
  else if (step === "forward") {
    const current = indexTree(state.tree).nodes.get(state.selectedId);
    if (current?.children?.[0]) state.selectedId = current.children[0].id;
    else if (state.selectedId === "root" && state.tree.children[0]) state.selectedId = state.tree.children[0].id;
  } else if (step === "end") {
    let node = indexTree(state.tree).nodes.get(state.selectedId);
    if (node?.id === "root") node = state.tree.children[0];
    while (node?.children?.[0]) node = node.children[0];
    if (node) state.selectedId = node.id;
  }
  positionAtSelected();
  const lengthDelta = currentPath().length - beforeLength;
  if (before && Math.abs(lengthDelta) === 1) {
    window.ChessPressBoardAnimator?.animate(before, board.board, {
      boardId: "editor-board",
      direction: lengthDelta < 0 ? "backward" : "forward",
    });
  } else if (step === "start" && beforeLength) {
    window.ChessPressSoundManager?.play("begin");
  }
  renderMoveTree();
}

boardHost.addEventListener("click", (event) => {
  const point = event.target.closest(".point");
  if (!point) return;
  const x = Number(point.dataset.x), y = Number(point.dataset.y);
  const selected = boardHost.querySelector(".editor-selected-point");
  if (selected && point.classList.contains("editor-legal-target")) {
    pendingMoveSnapshot = window.ChessPressBoardAnimator?.snapshot(boardHost, board.board) || null;
  } else {
    pendingMoveSnapshot = null;
    if (board.board[y]?.[x]?.color === board.side) window.ChessPressSoundManager?.play("pick");
  }
}, true);

boardHost.addEventListener("dragstart", (event) => {
  const point = event.target.closest(".point");
  if (point) {
    const x = Number(point.dataset.x), y = Number(point.dataset.y);
    draggedFrom = { x, y };
    if (board.board[y]?.[x]?.color === board.side) window.ChessPressSoundManager?.play("pick");
  }
}, true);

boardHost.addEventListener("drop", (event) => {
  const point = event.target.closest(".point");
  if (!point || !draggedFrom) return;
  pendingMoveSnapshot = window.ChessPressBoardAnimator?.snapshot(boardHost, board.board) || null;
  draggedFrom = null;
}, true);

$("#editor-tree").addEventListener("click", (event) => {
  const action = event.target.closest("[data-tree-action]");
  if (!action) return;
  const id = action.dataset.nodeId;
  if (action.dataset.treeAction === "promote") {
    promoteMove(state.tree, id);
    markDirty();
    renderMoveTree();
    positionAtSelected();
  } else if (action.dataset.treeAction === "delete") {
    if (id === state.selectedId || pathToNode(state.tree, state.selectedId).some((node) => node.id === id)) {
      state.selectedId = indexTree(state.tree).parents.get(id)?.id || "root";
    }
    deleteBranch(state.tree, id);
    markDirty();
    renderMoveTree();
    positionAtSelected();
  }
});

$("#editor-comment").addEventListener("input", (event) => {
  const node = indexTree(state.tree).nodes.get(state.selectedId) || state.tree;
  node.comment = event.target.value;
  markDirty();
  renderMoveTree();
  event.target.focus();
});

$("#editor-nags").innerHTML = listNags().map((nag) =>
  `<button type="button" data-nag="${nag}" aria-label="${nag || "Không đánh giá"}">${nag || "Không"}</button>`
).join("");
$("#editor-nags").addEventListener("click", (event) => {
  const button = event.target.closest("[data-nag]");
  if (!button) return;
  const node = indexTree(state.tree).nodes.get(state.selectedId) || state.tree;
  node.nag = button.dataset.nag;
  node.eval_badge = button.dataset.nag;
  markDirty();
  syncCommentEditor();
  renderMoveTree();
});

document.querySelectorAll("[data-editor-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    state.setupMode = button.dataset.editorMode === "setup";
    board.setupMode = state.setupMode;
    document.querySelectorAll("[data-editor-mode]").forEach((mode) => mode.classList.toggle("active", mode === button));
    $("#editor-setup-tools").hidden = !state.setupMode;
    showMessage(state.setupMode ? "Xếp cờ: chọn quân rồi bấm vào giao điểm cần đặt; chọn Xóa quân để gỡ." : "");
  });
});

document.querySelectorAll("[data-editor-nav]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.editorNav)));
$("#editor-save").addEventListener("click", () => {
  if (!state.gameId || !state.metadata.chapter_id) openSaveDialog(false);
  else saveGame(false);
});
$("#editor-duplicate").addEventListener("click", () => openSaveDialog(true));
$("#editor-info-open").addEventListener("click", () => $("#editor-info-dialog").showModal());
$("#editor-info-apply").addEventListener("click", () => {
  state.metadata = metadataFromForm();
  markDirty();
  $("#editor-info-dialog").close();
  $("#editor-title").value = state.metadata.title;
  $("#editor-record-label").textContent = state.gameId ? `Đang sửa: ${state.metadata.title}` : "Tạo ván cờ mới";
});
$("#editor-board-reset").addEventListener("click", () => {
  window.ChessPressSoundManager?.play("begin");
  board.reset();
  state.setupFen = board.fen;
  state.tree = createTree();
  state.selectedId = "root";
  markDirty();
  renderMoveTree();
  $("#editor-fen").value = board.fen;
  positionAtSelected();
});
$("#editor-turn-toggle").addEventListener("click", () => {
  board.setSide(board.side === "red" ? "black" : "red");
  state.setupFen = board.fen;
  $("#editor-fen").value = board.fen;
  state.tree = createTree();
  state.selectedId = "root";
  markDirty();
  renderMoveTree();
  positionAtSelected();
});
$("#editor-fen-load").addEventListener("click", () => {
  try {
    const fen = $("#editor-fen").value.trim();
    parseFen(fen);
    state.setupFen = fen;
    board.setFen(fen);
    state.tree = createTree();
    state.selectedId = "root";
    markDirty();
    renderMoveTree();
    positionAtSelected();
    $("#editor-fen").value = board.fen;
    showMessage("Đã nạp thế cờ từ FEN.");
  } catch (error) {
    showMessage(error.message, true);
  }
});
$("#editor-fen-copy").addEventListener("click", async () => {
  try {
    $("#editor-fen").value = board.fen;
    await navigator.clipboard.writeText(board.fen);
    showMessage("Đã sao chép FEN hiện tại.");
  } catch (error) {
    showMessage(`Không thể sao chép FEN: ${error.message}`, true);
  }
});
$("#editor-new").addEventListener("click", () => {
  if (state.gameId && state.dirty && !confirm("Các thay đổi chưa lưu sẽ bị mất. Tạo ván mới?")) return;
  window.ChessPressSoundManager?.play("begin");
  state.gameId = null;
  state.slug = null;
  state.setupFen = "";
  state.tree = createTree();
  state.selectedId = "root";
  state.metadata = {
    title: "Ván cờ mới", red_player: "", black_player: "", event: "",
    year: null, result: "unknown", opening: "", chapter_id: null,
  };
  state.dirty = false;
  state.setupMode = false;
  board.setupMode = false;
  board.reset();
  fillMetadata({});
  $("#editor-title").value = "Ván cờ mới";
  $("#editor-record-label").textContent = "Tạo ván cờ mới";
  $("#editor-preview").href = "/";
  $("#editor-fen").value = board.fen;
  $("#editor-setup-tools").hidden = true;
  document.querySelectorAll("[data-editor-mode]").forEach((mode) => mode.classList.toggle("active", mode.dataset.editorMode === "play"));
  history.replaceState(null, "", "/admin/editor");
  renderMoveTree();
  positionAtSelected();
  showMessage("Đã tạo ván mới trên bàn cờ chuẩn.");
});
$("#editor-save-category").addEventListener("change", () => updateSaveBooks());
$("#editor-save-book").addEventListener("change", () => updateSaveChapters());
document.querySelectorAll("[data-close-editor-dialog]").forEach((button) => {
  button.addEventListener("click", () => {
    const dialog = $(`#${button.dataset.closeEditorDialog}`);
    if (dialog?.open) dialog.close();
  });
});
$("#editor-save-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const chapterId = Number($("#editor-save-chapter").value);
  if (!chapterId) {
    $("#editor-save-message").textContent = "Hãy chọn chương cần lưu.";
    $("#editor-save-message").classList.add("error");
    return;
  }
  saveGame(state.duplicatePending, chapterId, $("#editor-save-title").value);
});
$("#editor-create-book").addEventListener("click", async () => {
  const categoryId = Number($("#editor-save-category").value);
  const name = $("#editor-new-book-name").value.trim();
  try {
    if (!categoryId || !name) throw new Error("Chọn danh mục và nhập tên sách.");
    await createLibraryNode("book", categoryId, name);
    $("#editor-new-book-name").value = "";
    $("#editor-save-message").textContent = "Đã tạo sách.";
  } catch (error) {
    $("#editor-save-message").textContent = error.message;
    $("#editor-save-message").classList.add("error");
  }
});
$("#editor-create-chapter").addEventListener("click", async () => {
  const bookId = Number($("#editor-save-book").value);
  const name = $("#editor-new-chapter-name").value.trim();
  try {
    if (!bookId || !name) throw new Error("Chọn sách và nhập tên chương.");
    await createLibraryNode("chapter", bookId, name);
    $("#editor-new-chapter-name").value = "";
    $("#editor-save-message").textContent = "Đã tạo chương.";
  } catch (error) {
    $("#editor-save-message").textContent = error.message;
    $("#editor-save-message").classList.add("error");
  }
});

["#editor-title", "#editor-red", "#editor-black", "#editor-event", "#editor-year", "#editor-result", "#editor-opening", "#editor-chapter"].forEach((selector) => {
  $(selector).addEventListener("input", markDirty);
  $(selector).addEventListener("change", markDirty);
});

async function createLibraryNode(type, parentId, name) {
  const response = await fetch("/api/admin/taxonomy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type, name, title: name, parent_id: parentId, menu_group: "ky_pho" }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
  const previousCategoryId = $("#editor-save-category").value;
  await loadSaveLibrary();
  setSaveOptions($("#editor-save-category"), flattenCategories(state.libraryCategories), "Chọn danh mục", previousCategoryId);
  if (type === "book") updateSaveBooks(result.node.id);
  else {
    const location = saveLocationForChapter(result.node.id);
    updateSaveBooks(location?.book?.id || $("#editor-save-book").value);
    updateSaveChapters(result.node.id);
  }
}
$("#editor-preview").addEventListener("click", (event) => {
  if (!state.gameId) {
    event.preventDefault();
    showMessage("Hãy lưu ván trước khi mở trang xem thử.", true);
  }
});
document.addEventListener("keydown", (event) => {
  if ($("#editor-info-dialog").open || $("#editor-save-dialog").open) return;
  if (event.target.matches("input, textarea, select, [contenteditable='true']")) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); navigate("back"); }
  else if (event.key === "ArrowRight") { event.preventDefault(); navigate("forward"); }
  else if (event.key === "Home") { event.preventDefault(); navigate("start"); }
  else if (event.key === "End") { event.preventDefault(); navigate("end"); }
});

enginePanel = createEnginePanel({
  getFen: () => board.fen,
  board,
  onTryMove: (coord) => {
    const moveNotation = notation(board.board, coord);
    pendingMoveSnapshot = window.ChessPressBoardAnimator?.snapshot(boardHost, board.board) || null;
    acceptMove({ move_coord: coord, move_notation: moveNotation }, { engine: true });
  },
});

loadChapters().then(() => {
  if (state.gameId) return loadGame(state.gameId);
  fillMetadata({});
  state.setupFen = board.fen;
  $("#editor-fen").value = board.fen;
  $("#editor-record-label").textContent = "Tạo ván cờ mới";
  renderMoveTree();
  positionAtSelected();
}).catch((error) => showMessage(error.message, true));
