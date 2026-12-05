import { $, api, escapeHtml, formatDate, notify, publishAdminEvent, state } from "/admin-assets/admin-core.js?v=2";

export function initImportTab() {
  const categorySelect = $("#category-select"), bookSelect = $("#book-select"), chapterSelect = $("#chapter-select");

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
    publishAdminEvent("taxonomy-refreshed", state.taxonomy);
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
  function showPgnError(message) { notify("#pgn-message", message, true); }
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
    const time = formatDate(item.created_at);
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
  loadTaxonomy().catch(showPgnError);
  return { activate: loadTaxonomy, refresh: loadTaxonomy };
}
