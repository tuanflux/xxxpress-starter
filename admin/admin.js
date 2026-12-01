(() => {
  "use strict";
  const $ = (selector) => document.querySelector(selector);
  const state = {
    taxonomy: [], selectedFilter: "all", players: [], previewReady: false, logId: 0, pollTimer: null,
    sessionImports: [], historyPage: 1, historyPages: 1, historyItems: [],
  };
  const categorySelect = $("#category-select"), bookSelect = $("#book-select"), chapterSelect = $("#chapter-select");
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
  async function api(url, options = {}) {
    const response = await fetch(url, options);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = payload.detail;
      const error = new Error(typeof detail === "string" ? detail : detail?.message || `HTTP ${response.status}`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }
  function flattenCategories(nodes, depth = 0, result = []) {
    for (const node of nodes) {
      result.push({ ...node, depth });
      flattenCategories(node.children || [], depth + 1, result);
    }
    return result;
  }
  function optionList(select, items, placeholder, idField = "id", nameField = "title") {
    select.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>` + items.map((item) => `<option value="${item[idField]}">${escapeHtml(item[nameField])}</option>`).join("");
    select.disabled = items.length === 0;
  }
  async function loadTaxonomy() {
    const data = await api("/api/admin/taxonomy");
    state.taxonomy = flattenCategories(data.categories || []);
    categorySelect.innerHTML = `<option value="">Chọn danh mục</option>` + state.taxonomy.map((item) => `<option value="${item.id}">${"　".repeat(item.depth)}${escapeHtml(item.name)}</option>`).join("");
    $("#category-parent").innerHTML = `<option value="">Danh mục gốc</option>` + state.taxonomy.map((item) => `<option value="${item.id}">${"　".repeat(item.depth)}${escapeHtml(item.name)}</option>`).join("");
    $("#taxonomy-json").textContent = JSON.stringify(data.categories, null, 2);
    bookSelect.innerHTML = "<option value=''>Chọn sách</option>"; bookSelect.disabled = true;
    chapterSelect.innerHTML = "<option value=''>Chọn chương</option>"; chapterSelect.disabled = true;
  }
  categorySelect.addEventListener("change", () => {
    const category = state.taxonomy.find((item) => String(item.id) === categorySelect.value);
    optionList(bookSelect, category?.books || [], "Chọn sách");
    optionList(chapterSelect, [], "Chọn chương");
  });
  bookSelect.addEventListener("change", () => {
    const category = state.taxonomy.find((item) => String(item.id) === categorySelect.value);
    const book = category?.books?.find((item) => String(item.id) === bookSelect.value);
    optionList(chapterSelect, book?.chapters || [], "Chọn chương");
  });
  $("#reload-taxonomy").addEventListener("click", () => loadTaxonomy().catch(showPgnError));
  document.querySelectorAll("[data-create]").forEach((button) => button.addEventListener("click", async () => {
    const type = button.dataset.create;
    const nameInput = $(`#${type}-name`);
    const name = nameInput.value.trim();
    if (!name) return showPgnError("Nhập tên trước khi tạo.");
    const payload = { type, name, title: name, menu_group: "ky_pho" };
    const parentCategory = categorySelect.value;
    const parentBook = bookSelect.value;
    if (type === "category" && $("#category-parent").value) payload.parent_id = Number($("#category-parent").value);
    if (type === "book") payload.parent_id = Number(parentCategory);
    if (type === "chapter") payload.parent_id = Number(parentBook);
    try {
      const created = await api("/api/admin/taxonomy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      await loadTaxonomy();
      if (type === "category") { categorySelect.value = String(created.node.id); categorySelect.dispatchEvent(new Event("change")); }
      if (type === "book") { categorySelect.value = parentCategory; categorySelect.dispatchEvent(new Event("change")); bookSelect.value = String(created.node.id); bookSelect.dispatchEvent(new Event("change")); }
      if (type === "chapter") { categorySelect.value = String(state.taxonomy.find((item) => item.books?.some((book) => String(book.id) === parentBook))?.id || ""); categorySelect.dispatchEvent(new Event("change")); bookSelect.value = parentBook; bookSelect.dispatchEvent(new Event("change")); chapterSelect.value = String(created.node.id); }
      nameInput.value = "";
      $("#pgn-message").textContent = `${type} đã tạo.`;
    } catch (error) { showPgnError(error.message); }
  }));
  const pgnFiles = $("#pgn-files");
  pgnFiles.addEventListener("change", renderFileList);
  const dropZone = $("#drop-zone");
  ["dragenter", "dragover"].forEach((event) => dropZone.addEventListener(event, (e) => { e.preventDefault(); dropZone.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((event) => dropZone.addEventListener(event, (e) => { e.preventDefault(); dropZone.classList.remove("dragover"); }));
  dropZone.addEventListener("drop", (event) => { if (event.dataTransfer.files.length) { pgnFiles.files = event.dataTransfer.files; renderFileList(); } });
  function renderFileList() { $("#file-list").textContent = [...pgnFiles.files].map((file) => file.name).join(" · ") || "Chưa chọn file"; }
  function showPgnError(message) { $("#pgn-message").textContent = message; $("#pgn-message").classList.add("error"); }
  function makePgnForm(dryRun) {
    if (!chapterSelect.value) throw new Error("Chọn chương cần nạp.");
    if (!pgnFiles.files.length) throw new Error("Chọn ít nhất một file PGN.");
    const form = new FormData();
    form.append("chapter_id", chapterSelect.value); form.append("dry_run", String(dryRun));
    [...pgnFiles.files].forEach((file) => form.append("files", file, file.name));
    return form;
  }
  async function submitPgn(dryRun) {
    $("#pgn-message").textContent = "Đang phân tích…"; $("#pgn-message").classList.remove("error");
    try {
      const result = await api("/api/admin/import-pgn", { method: "POST", body: makePgnForm(dryRun) });
      state.previewReady = !dryRun;
      $("#save-pgn").disabled = dryRun ? !result.count : false;
      if (!dryRun) $("#save-pgn").disabled = true;
      if (!dryRun) {
        state.sessionImports = [...(result.games || []), ...(result.errors || []), ...state.sessionImports];
        renderSessionImports();
      }
      const failures = result.errors?.length || 0;
      $("#pgn-message").textContent = dryRun
        ? `${result.count} ván sẵn sàng xem trước.`
        : `Đã nạp ${result.count} ván · cập nhật ${result.replaced || 0}${failures ? ` · ${failures} lỗi` : ""}.`;
      if (failures) $("#pgn-message").classList.add("error");
      renderPgnPreview(result.games || []);
    } catch (error) { showPgnError(error.message); }
  }
  function renderPgnPreview(games) {
    if (!games.length) { $("#pgn-preview").innerHTML = '<div class="empty-state">Không tìm thấy ván PGN.</div>'; return; }
    $("#pgn-preview").innerHTML = `<table class="preview-table"><thead><tr><th>Bài / ván</th><th>Nước chính</th><th>Biến</th><th>Chú giải</th><th>FEN / binit</th></tr></thead><tbody>${games.map((game) => `<tr><td>${escapeHtml(game.title)}</td><td>${Number(game.moves ?? game.main_moves_count ?? 0)}</td><td>${Number(game.variations ?? game.variations_count ?? 0)}</td><td>${Number(game.comments ?? 0)}</td><td><code>${escapeHtml(game.fen || "")}</code><br><small>${escapeHtml(game.binit || "")}</small></td></tr>`).join("")}</tbody></table>`;
  }
  function historyRow(item) {
    const success = item.status === "success";
    const historyId = item.history_id ?? item.import_log_id ?? "";
    const location = [item.category_name, item.book_name, item.chapter_name].filter(Boolean).join(" > ");
    const time = item.created_at ? new Date(item.created_at).toLocaleString() : "—";
    const viewer = success && item.viewer_url
      ? `<a class="button quiet" target="_blank" rel="noopener noreferrer" href="${escapeHtml(item.viewer_url)}">👁 Xem</a>`
      : `<button class="button quiet" disabled>👁 Xem</button>`;
    const edit = item.game_id
      ? `<a class="button quiet" href="/admin/editor/${encodeURIComponent(item.game_id)}">✎ Sửa</a>`
      : `<button class="button quiet" disabled>✎ Sửa</button>`;
    return `<tr>
      <td>${escapeHtml(time)}</td>
      <td><span class="history-title">${escapeHtml(item.title || "Không có tiêu đề")}</span><span class="history-file">${escapeHtml(item.filename || "")}</span></td>
      <td><span class="history-location">${escapeHtml(location || "—")}</span></td>
      <td>${Number(item.main_moves_count || 0)} / ${Number(item.variations_count || 0)}</td>
      <td><strong class="history-status ${success ? "success" : "error"}">${success ? "Thành công" : "Lỗi"}</strong></td>
      <td><div class="history-actions">${viewer}${edit}<button class="button quiet" data-history-action="log" data-history-id="${escapeHtml(historyId)}">📋 Log</button><button class="button danger" data-history-action="delete" data-history-id="${escapeHtml(historyId)}">🗑 Xóa</button></div></td>
    </tr>`;
  }
  function renderHistoryTable(target, items) {
    if (!items.length) {
      target.innerHTML = '<div class="empty-state">Chưa có bài nạp nào phù hợp.</div>';
      return;
    }
    target.innerHTML = `<table class="history-table"><thead><tr><th>Thời gian</th><th>Tên bài &amp; file</th><th>Vị trí</th><th>Nước / biến</th><th>Trạng thái</th><th>Thao tác</th></tr></thead><tbody>${items.map(historyRow).join("")}</tbody></table>`;
  }
  function renderSessionImports() {
    $("#session-import-count").textContent = `${state.sessionImports.length} bài`;
    renderHistoryTable($("#session-imports"), state.sessionImports);
  }
  const historyDialog = $("#history-dialog"), logDialog = $("#log-dialog");
  function wireDialog(dialog) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  wireDialog(historyDialog);
  wireDialog(logDialog);
  document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));
  $("#open-import-history").addEventListener("click", () => {
    state.historyPage = 1;
    historyDialog.showModal();
    loadHistory().catch((error) => { $("#history-table").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; });
  });
  async function loadHistory() {
    const params = new URLSearchParams({ page: String(state.historyPage), page_size: "25" });
    const query = $("#history-search").value.trim();
    const filter = $("#history-filter").value;
    if (query) params.set("q", query);
    if (filter === "chapter") {
      if (!chapterSelect.value) throw new Error("Chọn chương ở tab PGN để lọc lịch sử theo chương.");
      params.set("chapter_id", chapterSelect.value);
    } else if (filter !== "all") params.set("status", filter);
    const data = await api(`/api/admin/import-history?${params}`);
    state.historyPages = data.pages || 1;
    state.historyItems = data.items || [];
    renderHistoryTable($("#history-table"), state.historyItems);
    $("#history-page-label").textContent = `Trang ${data.page} / ${data.pages} · ${data.total} bài`;
    $("#history-prev").disabled = data.page <= 1;
    $("#history-next").disabled = data.page >= data.pages;
  }
  $("#search-history").addEventListener("click", () => { state.historyPage = 1; loadHistory().catch((error) => { $("#history-table").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }); });
  $("#history-search").addEventListener("keydown", (event) => {
    if (event.key === "Enter") { state.historyPage = 1; loadHistory().catch((error) => { $("#history-table").textContent = error.message; }); }
  });
  $("#history-filter").addEventListener("change", () => { state.historyPage = 1; loadHistory().catch((error) => { $("#history-table").textContent = error.message; }); });
  $("#history-prev").addEventListener("click", () => { if (state.historyPage > 1) { state.historyPage--; loadHistory().catch(showPgnError); } });
  $("#history-next").addEventListener("click", () => { if (state.historyPage < state.historyPages) { state.historyPage++; loadHistory().catch(showPgnError); } });
  async function openImportLog(historyId) {
    const result = await api(`/api/admin/import-history/${encodeURIComponent(historyId)}/log`);
    $("#log-status").textContent = result.available ? `Import log #${result.id}` : result.message;
    const pipeline = result.pipeline_log || {};
    const steps = [
      ["Bước 1 — Đọc file & Encoding", pipeline.step1_file],
      ["Bước 2 — Parser CCBridge", pipeline.step2_parser],
      ["Bước 3 — Định dạng DhtmlXQ", pipeline.step3_flatten],
      ["Bước 4 — Ghi PostgreSQL & Link", pipeline.step4_database],
    ];
    $("#log-content").innerHTML = result.available
      ? steps.map(([title, data]) => `<details open><summary>${escapeHtml(title)}</summary><pre>${escapeHtml(JSON.stringify(data || {}, null, 2))}</pre></details>`).join("")
      : `<div class="empty-state">${escapeHtml(result.message)}</div>`;
    $("#copy-import-log").disabled = !result.available;
    $("#copy-import-log").onclick = () => navigator.clipboard.writeText(JSON.stringify(pipeline, null, 2));
    logDialog.showModal();
  }
  async function deleteImport(historyId) {
    if (!confirm("Xóa bài này khỏi chương và cơ sở dữ liệu?")) return;
    await api(`/api/admin/import-history/${encodeURIComponent(historyId)}`, { method: "DELETE" });
    state.sessionImports = state.sessionImports.filter((item) => String(item.import_log_id || item.history_id) !== String(historyId));
    renderSessionImports();
    if (historyDialog.open) await loadHistory();
  }
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-history-action]");
    if (!button) return;
    const historyId = button.dataset.historyId;
    if (button.dataset.historyAction === "log") openImportLog(historyId).catch((error) => showPgnError(error.message));
    if (button.dataset.historyAction === "delete") deleteImport(historyId).catch((error) => showPgnError(error.message));
  });
  $("#preview-pgn").addEventListener("click", () => submitPgn(true));
  $("#save-pgn").addEventListener("click", () => submitPgn(false));
  state.libraryTree = [];
  state.librarySelection = new Set();
  state.libraryCollapsed = new Set();
  state.libraryFilter = null;
  state.libraryGames = [];
  state.librarySearchTimer = 0;
  state.libraryMode = "active";
  state.lastCheckedIndex = null;
  state.trashCount = 0;
  state.libraryGameFilter = "all";
  state.visibleLibraryGames = [];
  const nodeDialog = $("#library-node-dialog");
  const moveDialog = $("#library-game-move-dialog");
  function flattenLibrary(nodes, depth = 0, parent = null, result = []) {
    for (const node of nodes) {
      result.push({ ...node, depth, parent });
      const children = [...(node.children || []), ...(node.books || []), ...(node.chapters || [])];
      flattenLibrary(children, depth + 1, node, result);
    }
    return result;
  }
  function libraryNodes() {
    return flattenLibrary(state.libraryTree);
  }
  function libraryEsc(value) {
    return escapeHtml(value);
  }
  function renderAdminLibraryNode(node) {
    const children = [...(node.children || []), ...(node.books || [])]
      .sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || a.name.localeCompare(b.name));
    const key = `${node.type}:${node.id}`;
    const expanded = !state.libraryCollapsed.has(key);
    const childMarkup = node.type === "chapter" || !expanded
      ? ""
      : children.map(renderAdminLibraryNode).join("");
    const addActions = node.type === "category"
      ? `<button type="button" data-node-action="add" data-child-type="category" data-node-type="${node.type}" data-node-id="${node.id}" title="Thêm danh mục con">＋D</button><button type="button" data-node-action="add" data-child-type="book" data-node-type="${node.type}" data-node-id="${node.id}" title="Thêm sách">＋S</button>`
      : node.type === "book"
        ? `<button type="button" data-node-action="add" data-child-type="chapter" data-node-type="${node.type}" data-node-id="${node.id}" title="Thêm chương">＋C</button>`
        : "";
    return `<div class="library-admin-node ${node.type}" data-node="${key}">
      <div class="library-admin-node-row" draggable="true" data-library-drag-type="${node.type}" data-library-drag-id="${node.id}">
        ${children.length ? `<button class="library-admin-collapse" type="button" data-library-collapse="${key}" aria-label="${expanded ? "Thu gọn" : "Mở rộng"}" aria-expanded="${expanded}">${expanded ? "▾" : "▸"}</button>` : '<span class="library-admin-collapse-placeholder"></span>'}
        <button class="library-admin-select" type="button" data-library-select="${key}">
          <span class="library-admin-node-title">${"　".repeat(node.depth || 0)}${libraryEsc(node.name || node.title)}</span>
          <span class="library-admin-count">${Number(node.game_count) || 0} ván</span>
        </button>
        <button type="button" class="library-publish-badge ${node.is_published ? "published" : "draft"}" data-node-action="publish" data-node-type="${node.type}" data-node-id="${node.id}">${node.is_published ? "Công khai" : "Nháp"}</button>
        <div class="library-admin-node-actions">
          ${addActions}
          ${node.type === "book" ? `<a href="/api/admin/library/books/${node.id}/export-zip" class="library-icon-link" title="Xuất toàn bộ sách thành ZIP" aria-label="Xuất ZIP">⬇ ZIP</a>` : ""}
          ${node.type === "chapter" ? `<a href="/api/admin/library/chapters/${node.id}/export-pgn" class="library-icon-link" title="Xuất chương thành PGN" aria-label="Xuất PGN">⬇ PGN</a><button type="button" data-node-action="merge" data-node-type="${node.type}" data-node-id="${node.id}" title="Gộp sang chương khác">⊕</button>` : ""}
          <button type="button" data-node-action="edit" data-node-type="${node.type}" data-node-id="${node.id}" title="Sửa / Chuyển">✎</button>
          <button type="button" data-node-action="up" data-node-type="${node.type}" data-node-id="${node.id}" title="Lên">↑</button>
          <button type="button" data-node-action="down" data-node-type="${node.type}" data-node-id="${node.id}" title="Xuống">↓</button>
          <button type="button" data-node-action="delete" data-node-type="${node.type}" data-node-id="${node.id}" title="Xóa">🗑</button>
        </div>
      </div>
      ${childMarkup ? `<div class="library-admin-children">${childMarkup}</div>` : ""}
    </div>`;
  }
  function renderAdminLibraryTree() {
    const host = $("#library-admin-tree");
    host.innerHTML = state.libraryTree.length
      ? state.libraryTree.map(renderAdminLibraryNode).join("")
      : '<div class="empty-state">Chưa có danh mục kỳ phổ.</div>';
    host.querySelectorAll(".library-admin-select").forEach((button) => {
      const selected = state.libraryFilter && button.dataset.librarySelect === `${state.libraryFilter.type}:${state.libraryFilter.id}`;
      button.classList.toggle("selected", Boolean(selected));
    });
  }
  function findLibraryAdminPath(nodeType, nodeId) {
    const nodes = libraryNodes();
    const node = nodes.find((item) => item.type === nodeType && String(item.id) === String(nodeId));
    if (!node) return [];
    const path = [];
    let cursor = node;
    while (cursor) {
      path.unshift(cursor);
      cursor = cursor.parent;
    }
    return path;
  }
  async function loadLibraryGames() {
    if (state.libraryMode === "trash") {
      const query = $("#library-game-search").value.trim();
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      const data = await api(`/api/admin/library/games/trash?${params}`);
      state.libraryGames = data.items || [];
      renderLibraryGames();
      return;
    }
    const params = new URLSearchParams();
    if (state.libraryFilter) params.set(`${state.libraryFilter.type}_id`, state.libraryFilter.id);
    const query = $("#library-game-search").value.trim();
    if (query) params.set("q", query);
    const data = await api(`/api/admin/library/games?${params}`);
    state.libraryGames = data.items || [];
    renderLibraryGames();
  }
  function renderLibraryGames() {
    const allItems = state.libraryGames;
    const inTrash = state.libraryMode === "trash";
    const items = inTrash ? allItems : allItems.filter((game) => {
      if (state.libraryGameFilter === "no-comments" && Number(game.comment_count) > 0) return false;
      if (state.libraryGameFilter === "comments" && Number(game.comment_count) === 0) return false;
      if (state.libraryGameFilter === "draft" && game.is_public_visible) return false;
      return true;
    });
    state.visibleLibraryGames = items;
    $("#library-breadcrumb").textContent = inTrash ? "🗑 Thùng rác" : state.libraryFilter
      ? findLibraryAdminPath(state.libraryFilter.type, state.libraryFilter.id).map((node) => node.name || node.title).join(" › ")
      : "Toàn bộ thư viện";
    $("#library-selected-count").textContent = `Đã chọn ${state.librarySelection.size} ván`;
    $("#library-bulk-actions").hidden = state.librarySelection.size === 0;
    $("#library-bulk-move").hidden = inTrash;
    $("#library-bulk-delete").hidden = inTrash;
    $("#library-bulk-publish").hidden = inTrash;
    $("#library-bulk-unpublish").hidden = inTrash;
    $("#library-bulk-restore").hidden = !inTrash;
    $("#library-bulk-permanent").hidden = !inTrash;
    $("#library-select-all").textContent = inTrash ? "Chọn toàn bộ trong thùng rác" : "Chọn toàn bộ ván trong mục này";
    $("#library-trash-actions").hidden = !inTrash;
    if (!items.length) {
      $("#library-game-table").innerHTML = `<div class="empty-state">${inTrash ? "Thùng rác đang trống." : allItems.length ? "Không có ván nào khớp bộ lọc." : "Không có bài học trong mục này."}</div>`;
      return;
    }
    const rows = inTrash ? items.map((game) => `<tr data-game-id="${game.game_id}">
        <td><input type="checkbox" class="library-game-check" value="${game.game_id}" ${state.librarySelection.has(Number(game.game_id)) ? "checked" : ""} aria-label="Chọn ${libraryEsc(game.title)}"></td>
        <td><strong>${libraryEsc(game.title)}</strong><small>${libraryEsc(game.filename || "")}</small></td>
        <td>${libraryEsc(game.deleted_from_path || "Không rõ vị trí cũ")}</td>
        <td>${game.deleted_at ? new Date(game.deleted_at).toLocaleString() : "—"}</td>
        <td class="library-game-actions">
          <button class="button small secondary" data-game-action="restore" data-game-id="${game.game_id}" title="Khôi phục về chương cũ">↩ Khôi phục</button>
          <button class="button small danger" data-game-action="permanent" data-game-id="${game.game_id}" title="Xóa vĩnh viễn">✕</button>
        </td></tr>`).join("") : items.map((game) => `<tr data-game-id="${game.game_id}" draggable="${state.libraryFilter?.type === "chapter"}">
        <td><input type="checkbox" class="library-game-check" value="${game.game_id}" ${state.librarySelection.has(Number(game.game_id)) ? "checked" : ""} aria-label="Chọn ${libraryEsc(game.title)}"></td>
        <td><strong>${libraryEsc(game.title)} <span class="library-comment-indicator ${Number(game.comment_count) ? "has-comments" : ""}" title="${Number(game.comment_count) ? `${Number(game.comment_count)} bình chú` : "Chưa có bình chú"}">${Number(game.comment_count) ? `● Đã bình chú (${Number(game.comment_count)})` : "● Chưa bình chú"}</span></strong><small>${libraryEsc(game.filename || "")}</small></td>
        <td>${libraryEsc([game.category_name, game.book_name, game.chapter_name].filter(Boolean).join(" › "))}</td>
        <td>${Number(game.main_moves_count) || 0} / ${Number(game.variations_count) || 0}</td>
        <td class="library-game-actions">
          <button class="library-publish-badge ${game.is_public_visible ? "published" : "draft"}" data-game-action="publish" data-game-id="${game.game_id}" title="${game.is_public_visible ? "Đang công khai" : "Bài đang ẩn hoặc nằm trong mục Nháp"}">${!game.is_published && game.is_public_visible === false ? "Nháp" : game.is_public_visible ? "Công khai" : "Ẩn theo mục cha"}</button>
          <a class="button small quiet" href="${libraryEsc(game.viewer_url)}" target="_blank" rel="noopener noreferrer">Xem</a>
          <a class="button small quiet" href="/admin/editor/${game.game_id}" target="_blank" rel="noopener noreferrer">Sửa cờ</a>
          <button class="button small quiet icon-action" data-game-action="rename" data-game-id="${game.game_id}" title="Đổi tên">✏</button>
          <button class="button small quiet icon-action" data-game-action="move" data-game-id="${game.game_id}" title="Chuyển chương">⇄</button>
          ${state.libraryFilter?.type === "chapter" ? `<button class="button small quiet icon-action" data-game-action="up" data-game-id="${game.game_id}" title="Lên">↑</button><button class="button small quiet icon-action" data-game-action="down" data-game-id="${game.game_id}" title="Xuống">↓</button>` : ""}
          <button class="button small danger icon-action" data-game-action="delete" data-game-id="${game.game_id}" title="Bỏ vào thùng rác">🗑</button>
        </td></tr>`).join("");
    $("#library-game-table").innerHTML = `<table class="library-games-table"><thead><tr>
      <th><input type="checkbox" id="library-select-visible" aria-label="Chọn tất cả bài đang hiển thị"></th>
      <th>Tên bài / file</th><th>${inTrash ? "Vị trí cũ" : "Vị trí"}</th><th>${inTrash ? "Đã xóa lúc" : "Nước / biến"}</th><th>Thao tác</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
    const selectAll = $("#library-select-visible");
    selectAll.checked = items.length > 0 && items.every((game) => state.librarySelection.has(Number(game.game_id)));
    selectAll.indeterminate = !selectAll.checked && items.some((game) => state.librarySelection.has(Number(game.game_id)));
  }
  async function loadLibraryTree() {
    const data = await api("/api/admin/library/tree");
    state.libraryTree = data.categories || [];
    renderAdminLibraryTree();
    $("#library-tree-status").textContent = `${libraryNodes().length} mục`;
    await loadLibraryGames();
  }
  async function loadTrashCount() {
    const data = await api("/api/admin/library/games/trash/count");
    state.trashCount = Number(data.count) || 0;
    $("#library-trash-open").textContent = state.libraryMode === "trash"
      ? `← Thư viện (${state.trashCount})`
      : `🗑 Thùng rác (${state.trashCount})`;
  }
  function libraryOptions(items, selectedId, placeholder, idField = "id", titleField = "name") {
    return `<option value="">${libraryEsc(placeholder)}</option>${items.map((item) =>
      `<option value="${item[idField]}" ${String(item[idField]) === String(selectedId ?? "") ? "selected" : ""}>${"　".repeat(item.depth || 0)}${libraryEsc(item[titleField] || item.title)}</option>`
    ).join("")}`;
  }
  function showLibraryNodeDialog(mode, type, node = null, parentId = null) {
    $("#library-node-mode").value = mode;
    $("#library-node-type").value = type;
    $("#library-node-id").value = node?.id || "";
    $("#library-node-name").value = node ? node.name || node.title : "";
    $("#library-node-dialog-title").textContent = mode === "create" ? `Thêm ${type === "category" ? "danh mục" : type === "book" ? "sách" : "chương"}` : "Sửa / chuyển mục";
    const label = $("#library-node-parent-label");
    const select = $("#library-node-parent");
    if (type === "category") {
      label.hidden = false;
      const categories = libraryNodes().filter((item) => item.type === "category" && (!node || String(item.id) !== String(node.id)));
      select.innerHTML = libraryOptions(categories, mode === "create" ? parentId : node?.parent_id, "Danh mục gốc");
    } else if (type === "book") {
      label.hidden = false;
      const categories = libraryNodes().filter((item) => item.type === "category");
      select.innerHTML = libraryOptions(categories, mode === "create" ? parentId : node?.category_id, "Chọn danh mục");
    } else {
      label.hidden = false;
      const books = libraryNodes().filter((item) => item.type === "book");
      select.innerHTML = libraryOptions(books, mode === "create" ? parentId : node?.book_id, "Chọn sách");
    }
    nodeDialog.showModal();
  }
  function populateMoveBooks() {
    const categories = libraryNodes().filter((item) => item.type === "category");
    $("#library-move-category").innerHTML = libraryOptions(categories, "", "Chọn danh mục");
    $("#library-move-book").innerHTML = '<option value="">Chọn sách</option>';
    $("#library-move-book").disabled = true;
    $("#library-move-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#library-move-chapter").disabled = true;
  }
  function showLibraryMoveDialog(gameIds, mode = "move") {
    state.movingGameIds = gameIds.map(Number);
    state.libraryMoveMode = mode;
    populateMoveBooks();
    $("#library-game-move-dialog h2").textContent = mode === "restore" ? "Khôi phục vào chương" : "Chuyển bài vào chương";
    $("#library-game-move-form button[type='submit']").textContent = mode === "restore" ? "Khôi phục" : "Di chuyển";
    moveDialog.showModal();
  }
  function showLibraryMergeDialog(chapter) {
    state.mergeSourceId = Number(chapter.id);
    $("#library-merge-summary").textContent = `Chương nguồn "${chapter.title || chapter.name}" có ${Number(chapter.game_count) || 0} ván đang hoạt động. Chọn chương đích để nối các ván vào cuối danh sách.`;
    const categories = libraryNodes().filter((item) => item.type === "category");
    $("#library-merge-category").innerHTML = libraryOptions(categories, "", "Chọn danh mục");
    $("#library-merge-book").innerHTML = '<option value="">Chọn sách</option>';
    $("#library-merge-book").disabled = true;
    $("#library-merge-target").innerHTML = '<option value="">Chọn chương</option>';
    $("#library-merge-target").disabled = true;
    $("#library-merge-delete-source").checked = false;
    $("#library-merge-dialog").showModal();
  }
  async function publishLibraryGames(gameIds, isPublished) {
    const ids = [...new Set(gameIds.map(Number))];
    await api("/api/admin/library/games/publish", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game_ids: ids, is_published: isPublished }),
    });
    state.librarySelection.clear();
    await refreshLibraryAfterChange();
  }
  async function updateLibraryNodeOrder(type, id, delta) {
    const nodes = libraryNodes();
    const node = nodes.find((item) => item.type === type && String(item.id) === String(id));
    if (!node) return;
    const siblings = node.parent
      ? (node.parent.type === "category" ? [...(node.parent.children || []), ...(node.parent.books || [])] : node.parent.chapters || [])
      : state.libraryTree;
    const ordered = [...siblings].sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    const index = ordered.findIndex((item) => item.id === node.id);
    const neighbor = ordered[index + delta];
    if (!neighbor) return;
    const nodeOrder = Number(node.sort_order) || 0;
    const neighborOrder = Number(neighbor.sort_order) || 0;
    await Promise.all([
      api(`/api/admin/library/${type}/${node.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sort_order: neighborOrder }) }),
      api(`/api/admin/library/${neighbor.type}/${neighbor.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sort_order: nodeOrder }) }),
    ]);
    await refreshLibraryAfterChange();
  }
  async function refreshLibraryAfterChange() {
    await Promise.all([loadLibraryTree(), loadTaxonomy(), loadTrashCount()]);
  }
  async function deleteLibraryNode(type, id) {
    try {
      await api(`/api/admin/library/${type}/${id}`, { method: "DELETE" });
    } catch (error) {
      if (error.status === 409) {
        state.libraryMode = "active";
        state.libraryFilter = { type, id: String(id) };
        state.librarySelection.clear();
        renderAdminLibraryTree();
        await loadLibraryGames();
        throw new Error(`${error.message} Chọn mục này để xem ván liên quan; hãy chuyển hoặc đưa các ván vào thùng rác, rồi xử lý mục con trước khi xóa.`);
      }
      throw error;
    }
    if (state.libraryFilter?.type === type && String(state.libraryFilter.id) === String(id)) state.libraryFilter = null;
    state.librarySelection.clear();
    await refreshLibraryAfterChange();
  }
  async function deleteLibraryGames(gameIds, chapterId = null) {
    const uniqueIds = [...new Set(gameIds.map(Number))];
    if (!confirm(`Đưa ${uniqueIds.length} ván vào thùng rác? Có thể khôi phục sau.`)) return;
    await api("/api/admin/library/games/delete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game_ids: uniqueIds, chapter_id: chapterId }),
    });
    uniqueIds.forEach((id) => state.librarySelection.delete(id));
    await refreshLibraryAfterChange();
  }
  async function restoreLibraryGames(gameIds, targetChapterId = null) {
    const uniqueIds = [...new Set(gameIds.map(Number))];
    try {
      await api("/api/admin/library/games/trash/restore", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_ids: uniqueIds, target_chapter_id: targetChapterId }),
      });
      uniqueIds.forEach((id) => state.librarySelection.delete(id));
      await refreshLibraryAfterChange();
    } catch (error) {
      if (error.status === 409 && error.payload?.detail?.needs_target_chapter) {
        showLibraryMoveDialog(uniqueIds, "restore");
        return;
      }
      throw error;
    }
  }
  async function permanentlyDeleteLibraryGames(gameIds) {
    const uniqueIds = [...new Set(gameIds.map(Number))];
    if (!confirm(`Xóa vĩnh viễn ${uniqueIds.length} ván khỏi PostgreSQL và lịch sử import? Không thể hoàn tác.`)) return;
    await api("/api/admin/library/games/trash/permanent-delete", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game_ids: uniqueIds }),
    });
    uniqueIds.forEach((id) => state.librarySelection.delete(id));
    await refreshLibraryAfterChange();
  }
  $("#library-admin-tree").addEventListener("click", async (event) => {
    const collapse = event.target.closest("[data-library-collapse]");
    const action = event.target.closest("[data-node-action]");
    const select = event.target.closest("[data-library-select]");
    try {
      if (collapse) {
        const key = collapse.dataset.libraryCollapse;
        if (state.libraryCollapsed.has(key)) state.libraryCollapsed.delete(key);
        else state.libraryCollapsed.add(key);
        renderAdminLibraryTree();
        return;
      }
      if (select) {
        const [type, id] = select.dataset.librarySelect.split(":");
        state.libraryFilter = { type, id };
        state.librarySelection.clear();
        renderAdminLibraryTree();
        await loadLibraryGames();
        return;
      }
      if (!action) return;
      const { nodeType: type, nodeId: id } = action.dataset;
      const node = libraryNodes().find((item) => item.type === type && String(item.id) === String(id));
      if (action.dataset.nodeAction === "add") {
        const childType = action.dataset.childType;
        showLibraryNodeDialog("create", childType, null, node.id);
      } else if (action.dataset.nodeAction === "edit") showLibraryNodeDialog("edit", type, node);
      else if (action.dataset.nodeAction === "publish") {
        await api(`/api/admin/library/${type}/${id}/publish`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_published: !node.is_published }),
        });
        await refreshLibraryAfterChange();
      } else if (action.dataset.nodeAction === "merge") showLibraryMergeDialog(node);
      else if (action.dataset.nodeAction === "up") await updateLibraryNodeOrder(type, id, -1);
      else if (action.dataset.nodeAction === "down") await updateLibraryNodeOrder(type, id, 1);
      else if (action.dataset.nodeAction === "delete") await deleteLibraryNode(type, id);
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-admin-tree").addEventListener("dragstart", (event) => {
    const row = event.target.closest("[data-library-drag-type]");
    if (!row) return;
    event.dataTransfer.setData("application/x-library-node", JSON.stringify({
      type: row.dataset.libraryDragType,
      id: Number(row.dataset.libraryDragId),
    }));
    event.dataTransfer.effectAllowed = "move";
  });
  $("#library-admin-tree").addEventListener("dragover", (event) => {
    const target = event.target.closest(".library-admin-node-row");
    const gameDrag = event.dataTransfer.types.includes("application/x-library-game-ids");
    const nodeDrag = event.dataTransfer.types.includes("application/x-library-node");
    if (!target || (!gameDrag && !nodeDrag)) return;
    const type = target.dataset.libraryDragType;
    if (gameDrag && type !== "chapter") return;
    event.preventDefault();
    target.classList.add("drop-target");
  });
  $("#library-admin-tree").addEventListener("dragleave", (event) => {
    const row = event.target.closest(".library-admin-node-row");
    if (row && !row.contains(event.relatedTarget)) row.classList.remove("drop-target");
  });
  $("#library-admin-tree").addEventListener("drop", async (event) => {
    const target = event.target.closest(".library-admin-node-row");
    if (!target) return;
    event.preventDefault();
    target.classList.remove("drop-target");
    const targetType = target.dataset.libraryDragType;
    const targetId = Number(target.dataset.libraryDragId);
    try {
      const selectedGames = event.dataTransfer.getData("application/x-library-game-ids");
      if (selectedGames && targetType === "chapter") {
        await api("/api/admin/library/games/move", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ game_ids: JSON.parse(selectedGames), target_chapter_id: targetId }),
        });
      } else {
        const source = JSON.parse(event.dataTransfer.getData("application/x-library-node") || "null");
        if (!source) return;
        const bounds = target.getBoundingClientRect();
        const edge = Math.min(20, bounds.height * 0.25);
        const siblingDrop = source.type === targetType && (
          source.type !== "category" || event.clientY < bounds.top + edge || event.clientY > bounds.bottom - edge
        );
        let position = "inside";
        if (siblingDrop) {
          position = event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
        } else {
          const compatibleInside = (source.type === "category" && targetType === "category")
            || (source.type === "book" && targetType === "category")
            || (source.type === "chapter" && targetType === "book");
          if (!compatibleInside) return;
        }
        await api("/api/admin/library/node-drop", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source_type: source.type, source_id: source.id, target_type: targetType, target_id: targetId, position }),
        });
      }
      await refreshLibraryAfterChange();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-add-root").addEventListener("click", () => showLibraryNodeDialog("create", "category"));
  $("#library-node-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const mode = $("#library-node-mode").value;
    const type = $("#library-node-type").value;
    const id = $("#library-node-id").value;
    const name = $("#library-node-name").value.trim();
    const parentValue = $("#library-node-parent").value;
    try {
      if (!name) throw new Error("Nhập tên mục.");
      if (mode === "create") {
        const payload = { type, name, title: name, menu_group: "ky_pho" };
        if (parentValue) payload.parent_id = Number(parentValue);
        if (type !== "category" && !parentValue) throw new Error("Chọn mục cha.");
        await api("/api/admin/taxonomy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      } else {
        const payload = { name, title: name };
        if (type === "category") payload.parent_id = parentValue ? Number(parentValue) : null;
        if (type === "book") payload.category_id = Number(parentValue);
        if (type === "chapter") payload.book_id = Number(parentValue);
        if (type !== "category" && !parentValue) throw new Error("Chọn mục cha.");
        await api(`/api/admin/library/${type}/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      }
      nodeDialog.close();
      await refreshLibraryAfterChange();
      $("#library-message").textContent = "Đã lưu thay đổi.";
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-game-search").addEventListener("input", () => {
    clearTimeout(state.librarySearchTimer);
    state.librarySearchTimer = setTimeout(() => loadLibraryGames().catch((error) => { $("#library-game-table").textContent = error.message; }), 250);
  });
  $("#library-game-table").addEventListener("change", (event) => {
    if (event.target.id === "library-select-visible") {
      state.visibleLibraryGames.forEach((game) => {
        if (event.target.checked) state.librarySelection.add(Number(game.game_id));
        else state.librarySelection.delete(Number(game.game_id));
      });
    } else if (event.target.matches(".library-game-check")) {
      const id = Number(event.target.value);
      if (event.target.checked) state.librarySelection.add(id);
      else state.librarySelection.delete(id);
      state.lastCheckedIndex = state.visibleLibraryGames.findIndex((game) => Number(game.game_id) === id);
    }
    renderLibraryGames();
  });
  $("#library-game-table").addEventListener("click", (event) => {
    const checkbox = event.target.closest(".library-game-check");
    if (!checkbox || !event.shiftKey) return;
    event.preventDefault();
    const currentIndex = state.visibleLibraryGames.findIndex((game) => Number(game.game_id) === Number(checkbox.value));
    if (currentIndex < 0) return;
    const start = state.lastCheckedIndex ?? currentIndex;
    const shouldSelect = !state.librarySelection.has(Number(checkbox.value));
    for (let index = Math.min(start, currentIndex); index <= Math.max(start, currentIndex); index += 1) {
      const id = Number(state.visibleLibraryGames[index].game_id);
      if (shouldSelect) state.librarySelection.add(id);
      else state.librarySelection.delete(id);
    }
    state.lastCheckedIndex = currentIndex;
    renderLibraryGames();
  });
  $("#library-game-table").addEventListener("dragstart", (event) => {
    const row = event.target.closest("tr[data-game-id][draggable='true']");
    if (!row) return;
    const id = Number(row.dataset.gameId);
    const ids = state.librarySelection.has(id) ? [...state.librarySelection] : [id];
    event.dataTransfer.setData("application/x-library-game-ids", JSON.stringify(ids));
    event.dataTransfer.effectAllowed = "move";
  });
  $("#library-game-table").addEventListener("dragover", (event) => {
    const target = event.target.closest("tr[data-game-id][draggable='true']");
    if (!target || !event.dataTransfer.types.includes("application/x-library-game-ids")) return;
    event.preventDefault();
    target.classList.add("drop-target");
  });
  $("#library-game-table").addEventListener("dragleave", (event) => {
    const row = event.target.closest("tr[data-game-id]");
    if (row && !row.contains(event.relatedTarget)) row.classList.remove("drop-target");
  });
  $("#library-game-table").addEventListener("drop", async (event) => {
    const target = event.target.closest("tr[data-game-id][draggable='true']");
    if (!target || !state.libraryFilter || state.libraryFilter.type !== "chapter") return;
    event.preventDefault();
    target.classList.remove("drop-target");
    try {
      const movingIds = JSON.parse(event.dataTransfer.getData("application/x-library-game-ids") || "[]").map(Number);
      const targetId = Number(target.dataset.gameId);
      if (!movingIds.length || movingIds.includes(targetId)) return;
      const chapterId = Number(state.libraryFilter.id);
      const fullChapter = await api(`/api/admin/library/games?chapter_id=${chapterId}`);
      const ordered = (fullChapter.items || []).map((game) => Number(game.game_id));
      const moving = ordered.filter((id) => movingIds.includes(id));
      const remaining = ordered.filter((id) => !movingIds.includes(id));
      const targetIndex = remaining.indexOf(targetId);
      const bounds = target.getBoundingClientRect();
      const insertAt = targetIndex + (event.clientY >= bounds.top + bounds.height / 2 ? 1 : 0);
      remaining.splice(insertAt, 0, ...moving);
      await api("/api/admin/library/games/reorder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chapter_id: chapterId, ordered_game_ids: remaining }),
      });
      await refreshLibraryAfterChange();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-game-table").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-game-action]");
    if (!button) return;
    const id = Number(button.dataset.gameId);
    const game = state.libraryGames.find((item) => Number(item.game_id) === id);
    try {
      if (button.dataset.gameAction === "rename") {
        const title = prompt("Tên bài học:", game?.title || "");
        if (title === null || !title.trim()) return;
        await api(`/api/admin/library/games/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: title.trim() }) });
        await refreshLibraryAfterChange();
      } else if (button.dataset.gameAction === "move") showLibraryMoveDialog([id]);
      else if (button.dataset.gameAction === "delete") await deleteLibraryGames([id], game?.chapter_id);
      else if (button.dataset.gameAction === "restore") await restoreLibraryGames([id]);
      else if (button.dataset.gameAction === "permanent") await permanentlyDeleteLibraryGames([id]);
      else if (button.dataset.gameAction === "publish") {
        await api(`/api/admin/library/game/${id}/publish`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_published: !game.is_published }),
        });
        await refreshLibraryAfterChange();
      }
      else if (button.dataset.gameAction === "up" || button.dataset.gameAction === "down") {
        const ordered = [...state.libraryGames].sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
        const index = ordered.findIndex((item) => Number(item.game_id) === id);
        const neighbor = ordered[index + (button.dataset.gameAction === "up" ? -1 : 1)];
        if (!neighbor) return;
        await Promise.all([
          api(`/api/admin/library/games/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sort_order: neighbor.sort_order, chapter_id: game.chapter_id }) }),
          api(`/api/admin/library/games/${neighbor.game_id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sort_order: game.sort_order, chapter_id: neighbor.chapter_id }) }),
        ]);
        await refreshLibraryAfterChange();
      }
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-bulk-move").addEventListener("click", () => {
    if (state.librarySelection.size) showLibraryMoveDialog([...state.librarySelection]);
  });
  $("#library-bulk-delete").addEventListener("click", () => deleteLibraryGames([...state.librarySelection]).catch((error) => { $("#library-message").textContent = error.message; }));
  $("#library-bulk-publish").addEventListener("click", () => publishLibraryGames([...state.librarySelection], true).catch((error) => { $("#library-message").textContent = error.message; }));
  $("#library-bulk-unpublish").addEventListener("click", () => publishLibraryGames([...state.librarySelection], false).catch((error) => { $("#library-message").textContent = error.message; }));
  document.querySelectorAll("[data-library-filter]").forEach((button) => button.addEventListener("click", () => {
    state.libraryGameFilter = button.dataset.libraryFilter;
    document.querySelectorAll("[data-library-filter]").forEach((item) => item.classList.toggle("active", item === button));
    renderLibraryGames();
  }));
  $("#library-merge-category").addEventListener("change", () => {
    const categoryId = Number($("#library-merge-category").value);
    const books = libraryNodes().filter((item) => item.type === "book" && Number(item.category_id) === categoryId);
    $("#library-merge-book").innerHTML = libraryOptions(books, "", "Chọn sách");
    $("#library-merge-book").disabled = !books.length;
    $("#library-merge-target").innerHTML = '<option value="">Chọn chương</option>';
    $("#library-merge-target").disabled = true;
  });
  $("#library-merge-book").addEventListener("change", () => {
    const bookId = Number($("#library-merge-book").value);
    const chapters = libraryNodes().filter((item) => item.type === "chapter" && Number(item.book_id) === bookId && Number(item.id) !== state.mergeSourceId);
    $("#library-merge-target").innerHTML = libraryOptions(chapters, "", "Chọn chương đích");
    $("#library-merge-target").disabled = !chapters.length;
  });
  $("#library-merge-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const targetId = Number($("#library-merge-target").value);
      const source = libraryNodes().find((node) => node.type === "chapter" && Number(node.id) === state.mergeSourceId);
      const target = libraryNodes().find((node) => node.type === "chapter" && Number(node.id) === targetId);
      if (!target || targetId === state.mergeSourceId) throw new Error("Hãy chọn một chương đích khác chương nguồn.");
      const removeSource = $("#library-merge-delete-source").checked;
      if (removeSource && !confirm(`Gộp ${source?.game_count || 0} ván vào "${target.name}", sau đó xóa chương nguồn?`)) return;
      const result = await api(`/api/admin/library/chapters/${state.mergeSourceId}/merge`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_chapter_id: targetId, delete_source: removeSource }),
      });
      $("#library-merge-dialog").close();
      $("#library-message").textContent = `Đã gộp ${result.merged} ván vào chương đích.`;
      await refreshLibraryAfterChange();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-select-all").addEventListener("click", async () => {
    try {
      const params = new URLSearchParams();
      if (state.libraryMode === "trash") {
        const data = await api("/api/admin/library/games/trash");
        (data.items || []).forEach((game) => state.librarySelection.add(Number(game.game_id)));
      } else {
        if (state.libraryFilter) params.set(`${state.libraryFilter.type}_id`, state.libraryFilter.id);
        const data = await api(`/api/admin/library/games?${params}`);
        (data.items || []).forEach((game) => state.librarySelection.add(Number(game.game_id)));
      }
      renderLibraryGames();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-clear-selection").addEventListener("click", () => {
    state.librarySelection.clear();
    state.lastCheckedIndex = null;
    renderLibraryGames();
  });
  $("#library-bulk-restore").addEventListener("click", () => restoreLibraryGames([...state.librarySelection]).catch((error) => { $("#library-message").textContent = error.message; }));
  $("#library-bulk-permanent").addEventListener("click", () => permanentlyDeleteLibraryGames([...state.librarySelection]).catch((error) => { $("#library-message").textContent = error.message; }));
  $("#library-trash-open").addEventListener("click", async () => {
    state.librarySelection.clear();
    state.libraryMode = state.libraryMode === "trash" ? "active" : "trash";
    $("#library-trash-open").textContent = state.libraryMode === "trash" ? `← Thư viện (${state.trashCount})` : `🗑 Thùng rác (${state.trashCount})`;
    try {
      await loadLibraryGames();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-trash-purge").addEventListener("click", async () => {
    if (!confirm("Dọn sạch toàn bộ thùng rác? Tất cả ván đã xóa sẽ bị xóa vĩnh viễn và không thể khôi phục.")) return;
    try {
      await api("/api/admin/library/games/trash/purge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      state.librarySelection.clear();
      await refreshLibraryAfterChange();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  $("#library-move-category").addEventListener("change", () => {
    const categoryId = Number($("#library-move-category").value);
    const books = libraryNodes().filter((item) => item.type === "book" && String(item.category_id) === String(categoryId));
    $("#library-move-book").innerHTML = libraryOptions(books, "", "Chọn sách");
    $("#library-move-book").disabled = !books.length;
    $("#library-move-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#library-move-chapter").disabled = true;
  });
  $("#library-move-book").addEventListener("change", () => {
    const bookId = $("#library-move-book").value;
    const chapters = libraryNodes().filter((item) => item.type === "chapter" && String(item.book_id) === String(bookId));
    $("#library-move-chapter").innerHTML = libraryOptions(chapters, "", "Chọn chương");
    $("#library-move-chapter").disabled = !chapters.length;
  });
  $("#library-game-move-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const chapterId = Number($("#library-move-chapter").value);
      if (state.libraryMoveMode === "restore") await restoreLibraryGames(state.movingGameIds, chapterId);
      else await api("/api/admin/library/games/move", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_ids: state.movingGameIds, target_chapter_id: chapterId }),
      });
      state.movingGameIds.forEach((id) => state.librarySelection.delete(id));
      moveDialog.close();
      await refreshLibraryAfterChange();
    } catch (error) {
      $("#library-message").textContent = error.message;
      $("#library-message").classList.add("error");
    }
  });
  const matchState = {
    facets: { events: [], players: [], years: [], openings: [], counts: {} },
    items: [], selected: new Set(), page: 1, total: 0, pageSize: 50, view: "list",
    hygiene: "all", searchTimer: 0, lastChecked: null, scanTime: null,
    editingId: null, promoteId: null,
    groups: [], selectedGroups: new Set(),
  };
  const matchEsc = (value) => escapeHtml(value);
  const matchFilters = [
    ["#match-search", "input"], ["#match-event", "change"], ["#match-player", "change"],
    ["#match-player-side", "change"], ["#match-opponent", "change"],
    ["#match-year-from", "change"], ["#match-year-to", "change"],
    ["#match-opening", "change"], ["#match-result", "change"],
  ];
  function matchQuery() {
    const params = new URLSearchParams({ page: String(matchState.page), page_size: String(matchState.pageSize), hygiene: matchState.hygiene });
    const missingYear = $("#match-year-from").value === "missing" || $("#match-year-to").value === "missing";
    const values = {
      q: $("#match-search").value.trim(), event_id: $("#match-event").value,
      player_id: $("#match-player").value, player_side: $("#match-player-side").value,
      opponent_id: $("#match-opponent").value, opening_id: $("#match-opening").value,
      result: $("#match-result").value,
    };
    Object.entries(values).forEach(([key, value]) => { if (value) params.set(key, value); });
    if (missingYear) params.set("missing_year", "true");
    else {
      if ($("#match-year-from").value) params.set("year_from", $("#match-year-from").value);
      if ($("#match-year-to").value) params.set("year_to", $("#match-year-to").value);
    }
    return params;
  }
  function renderMatchStrip() {
    const counts = matchState.facets.counts || {};
    const chips = [
      ["all", "Tất cả", counts.all_count], ["invalid_moves", "Lỗi nước đi", counts.invalid_moves],
      ["empty_or_short", "Cụt / <6 nước", counts.empty_or_short], ["duplicate", "Trùng lặp", counts.duplicate],
      ["missing_meta", "Thiếu metadata", counts.missing_meta], ["trash", "🗑 Thùng rác & Chặn 01xq", counts.trash_count + counts.blacklist_count],
    ];
    $("#match-hygiene-strip").innerHTML = `<button id="matches-scan-invalid" class="button primary match-scan-invalid">🔍 Quét lỗi nước đi</button>` + chips.map(([key, label, count]) =>
      `<button class="match-hygiene-chip ${matchState.hygiene === key ? "active" : ""}" data-match-hygiene="${key}">${label} (${Number(count) || 0})</button>`
    ).join("");
  }
  function fillMatchFilters() {
    const facets = matchState.facets;
    const fill = (selector, items, label, nameField = "name", detail = () => "") => {
      const select = $(selector), previous = select.value;
      select.innerHTML = `<option value="">${label}</option>` + items.map((item) =>
        `<option value="${item.id}">${matchEsc(item[nameField])}${detail(item)}</option>`
      ).join("");
      if ([...select.options].some((option) => option.value === previous)) select.value = previous;
    };
    const gamesLabel = (item) => ` (${Number(item.games_count ?? item.count) || 0} ván)`;
    fill("#match-event", facets.events, "Tất cả giải đấu", "name", (item) =>
      ` (${item.latest_year || "Chưa rõ năm"} · ${Number(item.games_count ?? item.count) || 0} ván)`);
    fill("#match-player", facets.players, "Tất cả danh thủ", "name", gamesLabel);
    fill("#match-opponent", facets.players, "Gặp đối thủ", "name", gamesLabel);
    fill("#match-opening", facets.openings, "Tất cả khai cuộc", "name", gamesLabel);
    for (const selector of ["#match-year-from", "#match-year-to"]) {
      const select = $(selector), previous = select.value;
      select.innerHTML = `<option value="">${selector.endsWith("from") ? "Năm từ" : "Năm đến"}</option>`
        + '<option value="missing">Chưa có năm</option>'
        + facets.years.map((item) => `<option value="${item.year}">${item.year} (${item.count})</option>`).join("");
      if ([...select.options].some((option) => option.value === previous)) select.value = previous;
    }
    renderMatchStrip();
  }
  async function loadMatchFacets() {
    matchState.facets = await api("/api/admin/matches/facets");
    fillMatchFilters();
  }
  function renderMatchRows() {
    $("#match-selected-count").textContent = `Đã chọn ${matchState.selected.size} ván`;
    $("#match-bulk-actions").hidden = !matchState.selected.size;
    const trash = matchState.hygiene === "trash";
    $("#match-bulk-trash").hidden = trash;
    $("#match-bulk-restore").hidden = !trash;
    $("#match-bulk-purge").hidden = !trash;
    const items = matchState.items;
    if (!items.length) {
      $("#match-content").innerHTML = '<div class="empty-state">Không tìm thấy ván đấu phù hợp.</div>';
      return;
    }
    $("#match-content").innerHTML = `<table class="match-games-table"><thead><tr>
      <th><input type="checkbox" id="match-select-page" aria-label="Chọn tất cả trang hiện tại"></th>
      <th>Ván đấu</th><th>Giải đấu &amp; Năm</th><th>Khai cuộc</th><th>Tình trạng</th><th>Thao tác</th>
      </tr></thead><tbody>${items.map((game) => {
        const issues = Array.isArray(game.hygiene_issues) ? game.hygiene_issues : [];
        const issue = issues[0];
        const resultLabel = { red_win: "1-0 (Đỏ thắng)", black_win: "0-1 (Đen thắng)", draw: "½-½ (Hòa)", unknown: "*" }[game.result] || "*";
        const status = !issue ? '<span class="hygiene-badge clean">Chuẩn</span>'
          : `<span class="hygiene-badge ${issue.code === "invalid_moves" || issue.code === "empty_or_short" ? "error" : "warning"}">${issue.code === "invalid_moves" ? `Lỗi nước #${issue.ply || "?"}` : issue.code === "empty_or_short" ? `Cụt ${issue.ply || 0} nước` : issue.code === "duplicate" ? "Trùng" : "Thiếu metadata"}</span>`;
        return `<tr data-match-id="${game.game_id}">
          <td><input class="match-game-check" type="checkbox" value="${game.game_id}" ${matchState.selected.has(game.game_id) ? "checked" : ""} aria-label="Chọn ván đấu"></td>
          <td><strong>${matchEsc(game.red_name || "Chưa rõ")} <span class="match-versus">vs</span> ${matchEsc(game.black_name || "Chưa rõ")}</strong>
            <small>${matchEsc(game.title)} · ${resultLabel} · ${Number(game.moves_count) || 0} nước · 01xq ${matchEsc(game.source_game_id || "—")}</small></td>
          <td>${matchEsc(game.event_name || "Chưa rõ giải")}<small>${game.played_year || "Chưa rõ năm"}</small></td>
          <td>${matchEsc(game.opening_name || "Chưa rõ")}</td><td title="${matchEsc(issues.map((entry) => entry.detail).join("; "))}">${status}</td>
          <td class="match-row-actions">
            <button class="button small quiet match-preview-open" data-match-action="preview" data-id="${game.game_id}" title="Xem nhanh ván cờ">Xem</button>
            <a class="button small quiet" href="${matchEsc(game.viewer_url)}" target="_blank" rel="noopener noreferrer" title="Mở ván ở tab mới">↗</a>
            <button class="button small quiet icon-action" data-match-action="promote" data-id="${game.game_id}" title="Đưa vào Sách Kỳ phổ">📚</button>
            <button class="button small quiet icon-action" data-match-action="edit" data-id="${game.game_id}" title="Sửa metadata">✎</button>
            ${trash ? `<button class="button small secondary icon-action" data-match-action="restore" data-id="${game.game_id}" title="Khôi phục ván">↩</button><button class="button small danger icon-action" data-match-action="purge" data-id="${game.game_id}" title="Xóa vĩnh viễn">✕</button>` : `<button class="button small danger icon-action" data-match-action="trash" data-id="${game.game_id}" title="Bỏ thùng rác và chặn cào lại">🗑</button>`}
          </td></tr>`;
      }).join("")}</tbody></table>`;
    const selectAll = $("#match-select-page");
    selectAll.checked = items.every((game) => matchState.selected.has(game.game_id));
    selectAll.indeterminate = !selectAll.checked && items.some((game) => matchState.selected.has(game.game_id));
  }
  async function loadMatchRows() {
    const params = matchQuery();
    const result = await api(`/api/admin/matches?${params}`);
    matchState.items = result.items || [];
    matchState.total = Number(result.total) || 0;
    $("#match-page-label").textContent = `Trang ${result.page} / ${result.pages} · ${result.total} ván`;
    $("#match-prev").disabled = matchState.page <= 1;
    $("#match-next").disabled = matchState.page >= result.pages;
    renderMatchRows();
  }
  async function loadMatchGroups() {
    const by = matchState.view;
    const result = await api(`/api/admin/matches/groups?by=${by}&q=${encodeURIComponent($("#match-search").value.trim())}`);
    matchState.groups = result.items || [];
    const mergeable = by === "event" || by === "player";
    $("#match-merge-entities").hidden = !mergeable || matchState.selectedGroups.size < 2;
    $("#match-content").innerHTML = matchState.groups.length ? `<table class="match-groups-table"><thead><tr>
      ${mergeable ? "<th><input type='checkbox' id='match-select-groups' aria-label='Chọn tất cả nhóm'></th>" : ""}
      <th>${by === "event" ? "Giải đấu" : by === "player" ? "Danh thủ" : "Năm"}</th><th>Số ván</th><th>Ván lỗi</th><th>Khoảng năm</th>
      </tr></thead><tbody>${matchState.groups.map((group) => `<tr data-group-id="${group.entity_id ?? ""}">
        ${mergeable ? `<td><input class="match-group-check" type="checkbox" value="${group.entity_id}" ${matchState.selectedGroups.has(Number(group.entity_id)) ? "checked" : ""}></td>` : ""}
        <td><button class="match-group-link" data-group-open="${group.entity_id ?? ""}" data-group-year="${by === "year" ? matchEsc(group.name_value) : ""}">${matchEsc(group.name_value)}</button></td>
        <td>${Number(group.games_count) || 0}</td><td>${Number(group.error_count) || 0}</td>
        <td>${group.year_from || "—"} – ${group.year_to || "—"}</td></tr>`).join("")}</tbody></table>`
      : '<div class="empty-state">Không có nhóm phù hợp.</div>';
  }
  function setMatchView(view) {
    matchState.view = view;
    document.querySelectorAll("[data-match-view]").forEach((button) => {
      button.classList.toggle("active", button.dataset.matchView === view);
      button.classList.toggle("quiet", button.dataset.matchView !== view);
    });
    if (view === "list") loadMatchRows().catch(showMatchError);
    else loadMatchGroups().catch(showMatchError);
  }
  function showMatchError(error) {
    $("#match-message").textContent = error.message || String(error);
    $("#match-message").classList.add("error");
  }
  async function refreshMatches() {
    await loadMatchFacets();
    if (matchState.view === "list") await loadMatchRows();
    else await loadMatchGroups();
  }
  async function runInvalidMoveScan(button) {
    button.disabled = true;
    try {
      await api("/api/admin/matches/scan-invalid", { method: "POST" });
      let status;
      do {
        status = await api("/api/admin/matches/scan-invalid/status");
        button.textContent = status.running
          ? `⏳ Quét nước đi ${status.scanned || 0} / ${status.total || 0}`
          : "🔍 Quét lỗi nước đi";
        if (status.running) await new Promise((resolve) => setTimeout(resolve, 600));
      } while (status.running);
      if (status.error) throw new Error(status.error);
      matchState.scanTime = status.finished_at ? new Date(status.finished_at * 1000).toLocaleString() : "—";
      $("#matches-scan-time").textContent = `Đã kiểm tra ${status.scanned} ván · ${matchState.scanTime}`;
      await refreshMatches();
    } finally {
      button.disabled = false;
      button.textContent = "🔍 Quét lỗi nước đi";
    }
  }
  async function changeMatchTrash(ids, action) {
    if (!ids.length) return;
    const endpoint = action === "trash" ? "trash" : action === "restore" ? "restore" : "purge";
    if (action !== "restore" && !confirm(action === "purge"
      ? `Xóa vĩnh viễn ${ids.length} ván? Blacklist 01xq vẫn được giữ.`
      : `Đưa ${ids.length} ván vào thùng rác và chặn crawler 01xq?`)) return;
    const result = await api(`/api/admin/matches/${endpoint}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game_ids: ids }),
    });
    matchState.selected.clear();
    $("#match-message").textContent = action === "trash" ? `Đã bỏ thùng rác và chặn ${result.trashed} ván.` :
      action === "restore" ? `Đã khôi phục ${result.restored} ván.` : `Đã xóa ${result.purged} ván; blacklist vẫn được giữ.`;
    $("#match-message").classList.remove("error");
    await refreshMatches();
  }
  function showMatchEdit(game) {
    matchState.editingId = Number(game.game_id);
    const setOptions = (selector, options, selected, title) => {
      $(selector).innerHTML = `<option value="">${title}</option>` + options.map((item) =>
        `<option value="${item.id}" ${Number(item.id) === Number(selected) ? "selected" : ""}>${matchEsc(item.name)}</option>`
      ).join("");
    };
    setOptions("#match-edit-event", matchState.facets.events, game.event_id, "Chưa chọn giải");
    setOptions("#match-edit-red", matchState.facets.players, game.red_player_id, "Chưa xác định");
    setOptions("#match-edit-black", matchState.facets.players, game.black_player_id, "Chưa xác định");
    setOptions("#match-edit-opening", matchState.facets.openings, game.opening_id, "Chưa rõ khai cuộc");
    $("#match-edit-year").value = game.played_year || "";
    $("#match-edit-date").value = game.played_date_text || "";
    $("#match-edit-result").value = game.result || "unknown";
    $("#match-edit-dialog").showModal();
  }
  async function openMatchPreview(game) {
    await window.MatchPreview.open(game, api, showMatchError);
  }
  function showMatchPromote(gameId) {
    matchState.promoteId = Number(gameId);
    const categories = libraryNodes().filter((node) => node.type === "category");
    $("#match-promote-category").innerHTML = libraryOptions(categories, "", "Chọn danh mục");
    $("#match-promote-book").innerHTML = '<option value="">Chọn sách</option>';
    $("#match-promote-book").disabled = true;
    $("#match-promote-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#match-promote-chapter").disabled = true;
    $("#match-promote-dialog").showModal();
  }
  for (const [selector, eventName] of matchFilters) {
    $(selector).addEventListener(eventName, () => {
      clearTimeout(matchState.searchTimer);
      matchState.searchTimer = setTimeout(() => {
        matchState.page = 1;
        (matchState.view === "list" ? loadMatchRows() : loadMatchGroups()).catch(showMatchError);
      }, eventName === "input" ? 250 : 0);
    });
  }
  $("#match-hygiene-strip").addEventListener("click", (event) => {
    const scanButton = event.target.closest("#matches-scan-invalid");
    if (scanButton) {
      runInvalidMoveScan(scanButton).catch(showMatchError);
      return;
    }
    const chip = event.target.closest("[data-match-hygiene]");
    if (!chip) return;
    matchState.hygiene = chip.dataset.matchHygiene;
    matchState.page = 1;
    matchState.selected.clear();
    renderMatchStrip();
    loadMatchRows().catch(showMatchError);
    setMatchView("list");
  });
  document.querySelectorAll("[data-match-view]").forEach((button) => button.addEventListener("click", () => {
    matchState.selectedGroups.clear();
    setMatchView(button.dataset.matchView);
  }));
  $("#match-reset").addEventListener("click", () => {
    $("#match-search").value = "";
    ["#match-event","#match-player","#match-opponent","#match-year-from","#match-year-to","#match-opening","#match-result"].forEach((selector) => $(selector).value = "");
    $("#match-player-side").value = "any";
    matchState.hygiene = "all"; matchState.page = 1; matchState.selected.clear();
    setMatchView("list"); renderMatchStrip();
  });
  $("#matches-scan").addEventListener("click", async () => {
    const button = $("#matches-scan");
    button.disabled = true; button.textContent = "⏳ Đang quét…";
    try {
      const result = await api("/api/admin/matches/scan-hygiene", { method: "POST" });
      matchState.scanTime = new Date(result.scanned_at * 1000).toLocaleString();
      $("#matches-scan-time").textContent = `Quét ${result.scanned} ván · ${matchState.scanTime}`;
      await refreshMatches();
    } catch (error) { showMatchError(error); }
    finally { button.disabled = false; button.textContent = "🔍 Quét toàn bộ vệ sinh"; }
  });
  $("#match-content").addEventListener("change", (event) => {
    if (event.target.id === "match-select-page") {
      matchState.items.forEach((game) => event.target.checked ? matchState.selected.add(Number(game.game_id)) : matchState.selected.delete(Number(game.game_id)));
    } else if (event.target.matches(".match-game-check")) {
      const id = Number(event.target.value), index = matchState.items.findIndex((game) => Number(game.game_id) === id);
      if (event.target.checked) matchState.selected.add(id); else matchState.selected.delete(id);
      matchState.lastChecked = index;
    } else if (event.target.matches(".match-group-check")) {
      const id = Number(event.target.value);
      if (event.target.checked) matchState.selectedGroups.add(id); else matchState.selectedGroups.delete(id);
      $("#match-merge-entities").hidden = matchState.selectedGroups.size < 2 || !["event","player"].includes(matchState.view);
    } else if (event.target.id === "match-select-groups") {
      matchState.groups.forEach((group) => event.target.checked ? matchState.selectedGroups.add(Number(group.entity_id)) : matchState.selectedGroups.delete(Number(group.entity_id)));
      $("#match-merge-entities").hidden = matchState.selectedGroups.size < 2;
    }
    if (matchState.view === "list") renderMatchRows();
    else loadMatchGroups().catch(showMatchError);
  });
  $("#match-content").addEventListener("click", async (event) => {
    const checkbox = event.target.closest(".match-game-check");
    if (checkbox && event.shiftKey) {
      event.preventDefault();
      const index = matchState.items.findIndex((game) => Number(game.game_id) === Number(checkbox.value));
      if (index >= 0) {
        const select = !matchState.selected.has(Number(checkbox.value));
        for (let i = Math.min(index, matchState.lastChecked ?? index); i <= Math.max(index, matchState.lastChecked ?? index); i++) {
          const id = Number(matchState.items[i].game_id);
          if (select) matchState.selected.add(id); else matchState.selected.delete(id);
        }
        matchState.lastChecked = index;
        renderMatchRows();
      }
      return;
    }
    const groupOpen = event.target.closest("[data-group-open]");
    if (groupOpen) {
      if (matchState.view === "event") $("#match-event").value = groupOpen.dataset.groupOpen;
      else if (matchState.view === "player") $("#match-player").value = groupOpen.dataset.groupOpen;
      else if (groupOpen.dataset.groupYear && /^\d{4}$/.test(groupOpen.dataset.groupYear)) {
        $("#match-year-from").value = groupOpen.dataset.groupYear;
        $("#match-year-to").value = groupOpen.dataset.groupYear;
      }
      matchState.page = 1; setMatchView("list"); return;
    }
    const action = event.target.closest("[data-match-action]");
    if (!action) return;
    const game = matchState.items.find((item) => Number(item.game_id) === Number(action.dataset.id));
    if (!game) return;
    try {
      if (action.dataset.matchAction === "preview") await openMatchPreview(game);
      else if (action.dataset.matchAction === "edit") showMatchEdit(game);
      else if (action.dataset.matchAction === "promote") showMatchPromote(game.game_id);
      else if (["trash", "restore", "purge"].includes(action.dataset.matchAction)) await changeMatchTrash([game.game_id], action.dataset.matchAction);
    } catch (error) { showMatchError(error); }
  });
  $("#match-select-visible").addEventListener("click", () => {
    matchState.items.forEach((game) => matchState.selected.add(Number(game.game_id)));
    renderMatchRows();
  });
  $("#match-clear-selection").addEventListener("click", () => { matchState.selected.clear(); renderMatchRows(); });
  $("#match-bulk-trash").addEventListener("click", () => changeMatchTrash([...matchState.selected], "trash").catch(showMatchError));
  $("#match-bulk-restore").addEventListener("click", () => changeMatchTrash([...matchState.selected], "restore").catch(showMatchError));
  $("#match-bulk-purge").addEventListener("click", () => changeMatchTrash([...matchState.selected], "purge").catch(showMatchError));
  $("#match-prev").addEventListener("click", () => { matchState.page = Math.max(1, matchState.page - 1); loadMatchRows().catch(showMatchError); });
  $("#match-next").addEventListener("click", () => { matchState.page += 1; loadMatchRows().catch(showMatchError); });
  $("#match-edit-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const valueOrNull = (selector) => $(selector).value ? Number($(selector).value) : null;
    const year = $("#match-edit-year").value;
    const date = $("#match-edit-date").value;
    const payload = {
      event_id: valueOrNull("#match-edit-event"), played_year: year ? Number(year) : null,
      played_date_text: date || null, red_player_id: valueOrNull("#match-edit-red"),
      black_player_id: valueOrNull("#match-edit-black"), result: $("#match-edit-result").value,
      opening_id: valueOrNull("#match-edit-opening"),
    };
    try {
      await api(`/api/admin/matches/${matchState.editingId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      $("#match-edit-dialog").close(); await refreshMatches();
    } catch (error) { showMatchError(error); }
  });
  window.MatchPreview.setActions({
    onTrash: (gameId) => changeMatchTrash([gameId], "trash"),
    onPromote: showMatchPromote,
    onError: showMatchError,
  });
  $("#match-promote-category").addEventListener("change", () => {
    const categoryId = Number($("#match-promote-category").value);
    const books = libraryNodes().filter((node) => node.type === "book" && Number(node.category_id) === categoryId);
    $("#match-promote-book").innerHTML = libraryOptions(books, "", "Chọn sách");
    $("#match-promote-book").disabled = !books.length;
    $("#match-promote-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#match-promote-chapter").disabled = true;
  });
  $("#match-promote-book").addEventListener("change", () => {
    const bookId = Number($("#match-promote-book").value);
    const chapters = libraryNodes().filter((node) => node.type === "chapter" && Number(node.book_id) === bookId);
    $("#match-promote-chapter").innerHTML = libraryOptions(chapters, "", "Chọn chương");
    $("#match-promote-chapter").disabled = !chapters.length;
  });
  $("#match-promote-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const result = await api(`/api/admin/matches/${matchState.promoteId}/promote-to-book`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chapter_id: Number($("#match-promote-chapter").value) }),
      });
      $("#match-promote-dialog").close();
      $("#match-message").textContent = `Đã tạo bản sao độc lập trong Sách Kỳ phổ (${result.slug}).`;
      await refreshLibraryAfterChange();
    } catch (error) { showMatchError(error); }
  });
  $("#match-merge-entities").addEventListener("click", async () => {
    const ids = [...matchState.selectedGroups];
    if (ids.length < 2) return;
    const entityType = matchState.view;
    const selected = matchState.groups.filter((group) => ids.includes(Number(group.entity_id)));
    const choice = prompt(`Chọn số thứ tự thực thể đích:\n${selected.map((group, index) => `${index + 1}. ${group.name_value}`).join("\n")}`);
    const targetIndex = Number(choice) - 1;
    if (!choice || !Number.isInteger(targetIndex) || !selected[targetIndex]) return;
    const target = Number(selected[targetIndex].entity_id);
    try {
      const result = await api("/api/admin/matches/entities/merge", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity_type: entityType, source_ids: ids.filter((id) => id !== target), target_id: target }),
      });
      matchState.selectedGroups.clear();
      $("#match-message").textContent = `Đã gộp ${result.merged} thực thể; cập nhật ${result.games_updated} ván.`;
      await refreshMatches();
    } catch (error) { showMatchError(error); }
  });
  $("#match-edit-dialog").addEventListener("click", (event) => {
    if (event.target.matches("[data-close='match-edit-dialog']")) $("#match-edit-dialog").close();
  });
  $("#match-promote-dialog").addEventListener("click", (event) => {
    if (event.target.matches("[data-close='match-promote-dialog']")) $("#match-promote-dialog").close();
  });
  refreshMatches().catch(showMatchError);
  $("#library-refresh").addEventListener("click", () => refreshLibraryAfterChange().catch((error) => { $("#library-message").textContent = error.message; }));
  loadTrashCount().catch((error) => { $("#library-message").textContent = error.message; });
  document.querySelectorAll(".tab").forEach((button) => button.addEventListener("click", () => {
    document.querySelectorAll(".tab,.panel").forEach((item) => item.classList.remove("active"));
    button.classList.add("active"); $(`#${button.dataset.tab}-panel`).classList.add("active");
    if (button.dataset.tab === "crawler") { loadPlayers().catch((error) => appendLog(`ERROR: ${error.message}`)); pollStatus(); }
    if (button.dataset.tab === "library") refreshLibraryAfterChange().catch((error) => { $("#library-message").textContent = error.message; });
    if (button.dataset.tab === "matches") refreshMatches().catch(showMatchError);
    if (button.dataset.tab === "pgn") loadTaxonomy().catch(showPgnError);
  }));
  async function loadPlayers() {
    const data = await api("/api/admin/crawler/players-status");
    state.players = data.players || [];
    $("#roster-count").textContent = `${data.count} kỳ thủ`;
    renderPlayers();
  }
  function renderPlayers() {
    const needle = $("#player-search").value.trim().toLocaleLowerCase();
    const visible = state.players.filter((player) => {
      if (state.selectedFilter === "zero" && player.games_count !== 0) return false;
      if (state.selectedFilter === "incomplete" && player.exhausted) return false;
      return !needle || [player.zh, player.vi, player.pinyin].some((value) => String(value || "").toLocaleLowerCase().includes(needle));
    });
    $("#players-list").innerHTML = visible.map((player) => `<label class="player-row"><input type="checkbox" value="${escapeHtml(player.zh)}"><span><strong>${escapeHtml(player.vi || player.zh)} <small>${escapeHtml(player.zh)}</small></strong><small>${escapeHtml(player.pinyin || "")}${player.nickname ? ` · ${escapeHtml(player.nickname)}` : ""}${player.exhausted ? " · Đã hết trang" : player.crawl_page ? ` · trang ${player.crawl_page}` : ""}</small></span><b class="player-count">${player.games_count} ván</b></label>`).join("") || '<div class="empty-state">Không có kỳ thủ phù hợp.</div>';
  }
  $("#player-search").addEventListener("input", renderPlayers);
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => { state.selectedFilter = button.dataset.filter; renderPlayers(); }));
  $("#start-sync").addEventListener("click", async () => {
    try { await api("/api/admin/crawler/sync-new", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: Number($("#sync-limit").value), lookback: Number($("#sync-lookback").value), filter_whitelist: $("#filter-whitelist").checked, both_players: $("#both-players").checked }) }); pollStatus(); }
    catch (error) { appendLog(`ERROR: ${error.message}`); }
  });
  $("#start-players").addEventListener("click", async () => {
    const selected = [...$("#players-list").querySelectorAll("input:checked")].map((input) => input.value);
    const manual = $("#manual-player").value.split(/[，,]/).map((name) => name.trim()).filter(Boolean);
    const players = [...new Set([...selected, ...manual])];
    if (!players.length) return appendLog("Select at least one player or enter a new name.");
    try { await api("/api/admin/crawler/by-players", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ players, max_pages: Number($("#max-pages").value), limit: Number($("#player-limit").value), save_manual_players: $("#save-manual").checked }) }); pollStatus(); }
    catch (error) { appendLog(`ERROR: ${error.message}`); }
  });
  $("#stop-crawler").addEventListener("click", async () => { try { await api("/api/admin/crawler/stop", { method: "POST" }); } catch (error) { appendLog(`ERROR: ${error.message}`); } });
  function appendLog(message, error = false) {
    const container = $("#crawler-console");
    const line = document.createElement("div"); line.className = `console-line${error ? " error" : ""}`; line.textContent = message;
    container.append(line); container.scrollTop = container.scrollHeight;
  }
  $("#clear-log").addEventListener("click", () => { $("#crawler-console").innerHTML = ""; });
  async function pollStatus() {
    try {
      const status = await api(`/api/admin/crawler/status?after=${state.logId}`);
      for (const item of status.logs || []) { appendLog(item.text, item.text.startsWith("ERROR:")); state.logId = Math.max(state.logId, item.id); }
      const pill = $("#crawler-status"); pill.textContent = status.running ? `Đang chạy · ${status.mode}` : status.error ? "Có lỗi" : status.finished_at ? "Hoàn tất" : "Sẵn sàng";
      pill.className = `status-pill${status.running ? " running" : status.error ? " error" : status.finished_at ? " done" : ""}`;
      $("#stop-crawler").disabled = !status.running;
      if (status.running) $("#crawler-summary").textContent = `Bắt đầu ${new Date(status.started_at * 1000).toLocaleTimeString()}`;
      else if (status.stats && Object.keys(status.stats).length) $("#crawler-summary").textContent = `Đã tải ${status.stats.saved || 0} · skip trùng ${status.stats.skipped_existing || 0} · ngoài lọc ${status.stats.skipped_filter || 0}`;
      if (status.error) $("#crawler-summary").textContent = status.error;
    } catch (error) { $("#crawler-status").textContent = `Lỗi kết nối: ${error.message}`; }
    clearTimeout(state.pollTimer); state.pollTimer = setTimeout(pollStatus, 1800);
  }
  loadTaxonomy().catch(showPgnError);
})();
