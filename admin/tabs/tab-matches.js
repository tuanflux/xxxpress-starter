import { $, api, escapeHtml, formatMatchResult, notify, state } from "/admin-assets/admin-core.js?v=2";

export function initMatchesTab({ services }) {
  const matchState = {
    facets: { events: [], players: [], years: [], openings: [], source_types: [], counts: {} },
    items: [], selected: new Set(), selectedScoreStatus: new Map(), sourceTypesById: new Map(), page: 1, total: 0, pageSize: 50, view: "list",
    hygiene: "all", searchTimer: 0, lastChecked: null, scanTime: null,
    editingId: null, promoteId: null,
    groups: [], selectedGroups: new Set(),
    evaluationRunning: false, evaluationPollTimer: null, lastEvaluationCompleted: 0,
    recentlyScoredIds: new Set(),
  };
  const matchEsc = (value) => escapeHtml(value);
  const matchFilters = [
    ["#match-search", "input"], ["#match-source", "change"], ["#match-event", "change"], ["#match-player", "change"],
    ["#match-player-side", "change"], ["#match-opponent", "change"],
    ["#match-year-from", "change"], ["#match-year-to", "change"],
    ["#match-opening", "change"], ["#match-result", "change"], ["#match-score-status", "change"],
    ["#match-exclude-short-draws", "change"],
  ];
  function matchQuery() {
    const params = new URLSearchParams({ page: String(matchState.page), page_size: String(matchState.pageSize), hygiene: matchState.hygiene });
    if ($("#match-source").value) params.set("source_type", $("#match-source").value);
    const missingYear = $("#match-year-from").value === "missing" || $("#match-year-to").value === "missing";
    const values = {
      q: $("#match-search").value.trim(), event_id: $("#match-event").value,
      player_id: $("#match-player").value, player_side: $("#match-player-side").value,
      opponent_id: $("#match-opponent").value, opening_id: $("#match-opening").value,
      result: $("#match-result").value, score_status: $("#match-score-status").value,
    };
    Object.entries(values).forEach(([key, value]) => { if (value) params.set(key, value); });
    if ($("#match-exclude-short-draws").checked) params.set("exclude_short_draws", "true");
    if (missingYear) params.set("missing_year", "true");
    else {
      if ($("#match-year-from").value) params.set("year_from", $("#match-year-from").value);
      if ($("#match-year-to").value) params.set("year_to", $("#match-year-to").value);
    }
    return params;
  }
  function renderMatchStrip() {
    const counts = matchState.facets.counts || {};
    const source = $("#match-source").value;
    const strip = $("#match-hygiene-strip");
    strip.hidden = source !== "all" && source !== "01xq";
    $("#matches-scan").hidden = source !== "all" && source !== "01xq";
    if (strip.hidden) return;
    const prefix = source === "all" ? "Bắc Cái · " : "";
    const chips = [
      ["all", `${prefix}Tất cả`, counts.all_count], ["invalid_moves", `${prefix}Lỗi nước đi`, counts.invalid_moves],
      ["empty_or_short", `${prefix}Cụt / <6 nước`, counts.empty_or_short], ["duplicate", `${prefix}Trùng lặp`, counts.duplicate],
      ["missing_meta", `${prefix}Thiếu metadata`, counts.missing_meta], ["trash", "🗑 Thùng rác & Chặn 01xq", counts.trash_count + counts.blacklist_count],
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
    const sourceSelect = $("#match-source"), previousSource = sourceSelect.value;
    const sourceLabels = { all: "Tất cả nguồn", "01xq": "Bắc Cái", kydao: "Nam Đế", dhtmlxq_json: "DhtmlXQ / JSON", pgn_book: "PGN / Sách" };
    const sourceTypes = new Set(["01xq", "kydao", "dhtmlxq_json", "pgn_book", ...(facets.source_types || [])]);
    sourceSelect.innerHTML = [...sourceTypes].sort().map((source) =>
      `<option value="${matchEsc(source)}">${matchEsc(sourceLabels[source] || source)}</option>`
    ).join("");
    sourceSelect.insertAdjacentHTML("afterbegin", '<option value="all">Tất cả nguồn</option>');
    if ([...sourceSelect.options].some((option) => option.value === previousSource)) sourceSelect.value = previousSource;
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
    const source = encodeURIComponent($("#match-source").value || "all");
    matchState.facets = await api(`/api/admin/matches/facets?source_type=${source}`);
    fillMatchFilters();
  }
  function renderScoreControls() {
    const hidden = matchState.hygiene === "trash" || matchState.view !== "list" || matchState.evaluationRunning;
    const button = $("#match-score-selected");
    const hasScoredSelection = [...matchState.selected].some((id) => matchState.selectedScoreStatus.get(id) === true);
    button.hidden = hidden || matchState.selected.size === 0;
    button.disabled = matchState.evaluationRunning || hasScoredSelection;
    button.title = hasScoredSelection ? "Bỏ chọn các ván đã có điểm trước khi chấm." : "";
    $("#match-eval-movetime").closest("label").hidden = hidden;
  }
  function setGameSelected(game, selected) {
    const id = Number(game.game_id);
    if (selected) {
      matchState.selected.add(id);
      matchState.selectedScoreStatus.set(id, Boolean(game.has_score));
    } else {
      matchState.selected.delete(id);
      matchState.selectedScoreStatus.delete(id);
    }
  }
  function renderMatchRows() {
    $("#match-selected-count").textContent = `Đã chọn ${matchState.selected.size} ván`;
    $("#match-bulk-actions").hidden = !matchState.selected.size;
    const trash = matchState.hygiene === "trash";
    const selectedAreNorthCai = matchState.selected.size > 0 && [...matchState.selected].every((id) => matchState.sourceTypesById.get(id) === "01xq");
    $("#match-bulk-trash").hidden = trash || !selectedAreNorthCai;
    $("#match-bulk-restore").hidden = !trash || !selectedAreNorthCai;
    $("#match-bulk-purge").hidden = !trash || !selectedAreNorthCai;
    renderScoreControls();
    const items = matchState.items;
    if (!items.length) {
      $("#match-content").innerHTML = '<div class="empty-state">Không tìm thấy ván đấu phù hợp.</div>';
      return;
    }
    $("#match-content").innerHTML = `<table class="match-games-table"><thead><tr>
      <th><input type="checkbox" id="match-select-page" aria-label="Chọn tất cả trang hiện tại"></th>
      <th>Ván đấu</th><th>Giải đấu &amp; Năm</th><th>Khai cuộc</th><th>KQ / Nước</th><th>Điểm</th><th>Tình trạng</th><th>Thao tác</th>
      </tr></thead><tbody>${items.map((game) => {
        const issues = Array.isArray(game.hygiene_issues) ? game.hygiene_issues : [];
        const issue = issues[0];
        const resultLabel = formatMatchResult(game.result);
        const resultBadge = {
          red_win: ["1-0", "match-result-red"],
          black_win: ["0-1", "match-result-black"],
          draw: ["½-½", "match-result-draw"],
        }[game.result] || ["*", "match-result-unknown"];
        const earlyDraw = Boolean(game.is_early_draw);
        const moveCount = Number(game.moves_count) || 0;
        const status = !issue ? '<span class="hygiene-badge clean">Chuẩn</span>'
          : `<span class="hygiene-badge ${issue.code === "invalid_moves" || issue.code === "empty_or_short" ? "error" : "warning"}">${issue.code === "invalid_moves" ? `Lỗi nước #${issue.ply || "?"}` : issue.code === "empty_or_short" ? `Cụt ${issue.ply || 0} nước` : issue.code === "duplicate" ? "Trùng" : "Thiếu metadata"}</span>`;
        const scoreTime = game.evaluated_at ? new Date(game.evaluated_at).toLocaleString() : "";
        const source = game.source_type || "unknown";
        const sourceLabels = { "01xq": "Bắc Cái", kydao: "Nam Đế", dhtmlxq_json: "DhtmlXQ / JSON", pgn_book: "PGN / Sách" };
        const sourceActions = source === "01xq" ? `<button class="button small quiet icon-action" data-match-action="promote" data-id="${game.game_id}" title="Đưa vào Sách Kỳ phổ">📚</button>
            <button class="button small quiet icon-action" data-match-action="edit" data-id="${game.game_id}" title="Sửa metadata">✎</button>
            ${trash ? `<button class="button small secondary icon-action" data-match-action="restore" data-id="${game.game_id}" title="Khôi phục ván">↩</button><button class="button small danger icon-action" data-match-action="purge" data-id="${game.game_id}" title="Xóa vĩnh viễn">✕</button>` : `<button class="button small danger icon-action" data-match-action="trash" data-id="${game.game_id}" title="Bỏ thùng rác và chặn cào lại">🗑</button>`}` : "";
        const scoreBadge = game.has_score
          ? `<span class="hygiene-badge ${game.justScored ? "score-fresh" : "score-ready"}" title="${matchEsc(scoreTime || "Đã có dữ liệu đánh giá")}">${game.justScored ? "Vừa chấm" : "Đã chấm"}${game.score_label ? ` · ${matchEsc(game.score_label)}` : ""}</span>${scoreTime ? `<small>${matchEsc(scoreTime)}</small>` : ""}`
          : '<span class="hygiene-badge score-missing">Chưa có điểm</span>';
        return `<tr data-match-id="${game.game_id}">
          <td><input class="match-game-check" type="checkbox" value="${game.game_id}" ${matchState.selected.has(game.game_id) ? "checked" : ""} aria-label="Chọn ván đấu"></td>
          <td><strong>${matchEsc(game.red_name || "Chưa rõ")} <span class="match-versus">vs</span> ${matchEsc(game.black_name || "Chưa rõ")}</strong>
            <small>${matchEsc(game.title)} · ${resultLabel} · ${matchEsc(sourceLabels[source] || source)}${game.source_game_id ? ` ${matchEsc(game.source_game_id)}` : ""}</small></td>
          <td>${matchEsc(game.event_name || "Chưa rõ giải")}<small>${game.played_year || "Chưa rõ năm"}</small></td>
          <td>${matchEsc(game.opening_name || "Chưa rõ")}</td>
          <td class="match-result-cell${earlyDraw ? " is-early-draw" : ""}" title="${earlyDraw ? "Hòa trước 20 hiệp (dưới 40 bán nước)" : "Số nước tính theo bán nước (ply)"}">
            <span class="match-result-badge ${earlyDraw ? "match-result-early" : resultBadge[1]}">${resultBadge[0]}</span>
            <small>${moveCount} bán nước</small>
            ${earlyDraw ? '<span class="match-early-draw-badge">Hòa sớm</span>' : ""}
          </td>
          <td>${scoreBadge}</td><td title="${matchEsc(issues.map((entry) => entry.detail).join("; "))}">${status}</td>
          <td class="match-row-actions">
            <button class="button small quiet match-preview-open" data-match-action="preview" data-id="${game.game_id}" title="Xem nhanh ván cờ">Xem</button>
            <a class="button small quiet" href="${matchEsc(game.viewer_url)}" target="_blank" rel="noopener noreferrer" title="Mở ván ở tab mới">↗</a>
            ${sourceActions}
          </td></tr>`;
      }).join("")}</tbody></table>`;
    const selectAll = $("#match-select-page");
    selectAll.checked = items.every((game) => matchState.selected.has(game.game_id));
    selectAll.indeterminate = !selectAll.checked && items.some((game) => matchState.selected.has(game.game_id));
  }
  async function loadMatchRows() {
    matchState.recentlyScoredIds.clear();
    const params = matchQuery();
    const result = await api(`/api/admin/matches?${params}`);
    matchState.items = result.items || [];
    for (const game of matchState.items) {
      const id = Number(game.game_id);
      matchState.sourceTypesById.set(id, game.source_type);
      if (matchState.selected.has(id)) matchState.selectedScoreStatus.set(id, Boolean(game.has_score));
    }
    matchState.total = Number(result.total) || 0;
    $("#match-page-label").textContent = `Trang ${result.page} / ${result.pages} · ${result.total} ván`;
    $("#match-prev").disabled = matchState.page <= 1;
    $("#match-next").disabled = matchState.page >= result.pages;
    renderMatchRows();
  }
  function renderEvaluationProgress(job) {
    const running = job.status === "running";
    $("#match-eval-progress").hidden = !running;
    $("#match-eval-progress-label").textContent = running
      ? `${job.completed + job.failed}/${job.total} ván · ${job.current_title || "Đang chuẩn bị"}${job.failed ? ` · lỗi ${job.failed}` : ""}`
      : "";
    $("#match-eval-progress-bar").max = Math.max(1, Number(job.total) || 1);
    $("#match-eval-progress-bar").value = Math.min(job.total || 0, (job.completed || 0) + (job.failed || 0));
    $("#match-eval-stop").disabled = !running;
    matchState.evaluationRunning = running;
    renderScoreControls();
  }
  async function updateScoredRows(gameIds) {
    const ids = [...new Set(gameIds.map(Number))].filter((id) => !matchState.recentlyScoredIds.has(id));
    if (!ids.length) return;
    const params = new URLSearchParams({ page: "1", page_size: String(Math.max(ids.length, 1)), hygiene: matchState.hygiene });
    for (const id of ids) params.append("game_ids", String(id));
    const result = await api(`/api/admin/matches?${params}`);
    const scoredById = new Map((result.items || []).map((game) => [Number(game.game_id), game]));
    let updated = false;
    for (const id of ids) {
      matchState.recentlyScoredIds.add(id);
      const current = matchState.items.find((game) => Number(game.game_id) === id);
      const scored = scoredById.get(id);
      if (!current || !scored) continue;
      Object.assign(current, {
        has_score: scored.has_score,
        evaluated_at: scored.evaluated_at,
        score_summary: scored.score_summary,
        score_label: scored.score_label,
        justScored: true,
      });
      matchState.selected.delete(id);
      matchState.selectedScoreStatus.delete(id);
      updated = true;
    }
    if (updated && matchState.view === "list") renderMatchRows();
  }
  async function pollScoreJob() {
    clearTimeout(matchState.evaluationPollTimer);
    try {
      const job = await api("/api/admin/evaluator/score-selected/status");
      renderEvaluationProgress(job);
      const newCompleted = (job.completed_game_ids || []).filter((id) => !matchState.recentlyScoredIds.has(Number(id)));
      if (newCompleted.length && matchState.view === "list") await updateScoredRows(newCompleted);
      matchState.lastEvaluationCompleted = job.completed;
      if (matchState.view === "list") renderMatchRows();
      if (job.status === "running") {
        matchState.evaluationPollTimer = setTimeout(pollScoreJob, 700);
      } else if (job.status === "completed" || job.status === "stopped") {
        const failures = (job.errors || []).map((entry) => `${entry.title}: ${entry.message}`).join("\n");
        const summary = `Đã chấm ${job.completed}/${job.total} ván${job.failed ? ` · lỗi ${job.failed}` : ""}${job.status === "stopped" ? " · đã dừng" : ""}.`;
        notify("#match-message", failures ? `${summary}\n${failures}` : summary, Boolean(job.failed));
      }
    } catch (error) {
      showMatchError(error);
      if (matchState.evaluationRunning) matchState.evaluationPollTimer = setTimeout(pollScoreJob, 1500);
    }
  }
  async function startSelectedScoring() {
    const ids = [...matchState.selected];
    if (!ids.length || matchState.evaluationRunning) return;
    if (ids.some((id) => matchState.selectedScoreStatus.get(id) === true)) return;
    const movetimeMs = Number($("#match-eval-movetime").value) || 400;
    try {
      const job = await api("/api/admin/evaluator/score-selected", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ game_ids: ids, movetime_ms: movetimeMs }),
      });
      matchState.lastEvaluationCompleted = 0;
      renderEvaluationProgress(job);
      notify("#match-message", `Đã bắt đầu chấm ${job.total} ván.`);
      await pollScoreJob();
    } catch (error) {
      const detail = error.payload?.detail;
      if (error.status === 409 && detail?.has_score_count) {
        const names = (detail.game_names || []).join("\n");
        showMatchError(new Error(`${detail.message}${names ? `\n${names}` : ""}`));
      } else showMatchError(error);
    }
  }
  async function stopSelectedScoring() {
    $("#match-eval-stop").disabled = true;
    try {
      const job = await api("/api/admin/evaluator/score-selected/stop", { method: "POST" });
      renderEvaluationProgress(job);
      await pollScoreJob();
    } catch (error) {
      showMatchError(error);
      $("#match-eval-stop").disabled = false;
    }
  }
  async function resumeScoreJob() {
    try {
      const job = await api("/api/admin/evaluator/score-selected/status");
      if (job.status !== "running") return;
      matchState.lastEvaluationCompleted = job.completed || 0;
      renderEvaluationProgress(job);
      await pollScoreJob();
    } catch (error) {
      showMatchError(error);
    }
  }
  async function loadMatchGroups() {
    const by = matchState.view;
    const source = encodeURIComponent($("#match-source").value || "all");
    const result = await api(`/api/admin/matches/groups?by=${by}&source_type=${source}&q=${encodeURIComponent($("#match-search").value.trim())}`);
    matchState.groups = result.items || [];
    const mergeable = (by === "event" || by === "player") && $("#match-source").value === "01xq";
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
    renderScoreControls();
    document.querySelectorAll("[data-match-view]").forEach((button) => {
      button.classList.toggle("active", button.dataset.matchView === view);
      button.classList.toggle("quiet", button.dataset.matchView !== view);
    });
    if (view === "list") loadMatchRows().catch(showMatchError);
    else loadMatchGroups().catch(showMatchError);
  }
  function showMatchError(error) {
    notify("#match-message", error.message || String(error), true);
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
    matchState.selectedScoreStatus.clear();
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
    window.AdminRouter.navigate(`/admin/preview/${encodeURIComponent(game.slug)}`);
  }
  function showMatchPromote(gameId) {
    matchState.promoteId = Number(gameId);
    const categories = services.library.nodes().filter((node) => node.type === "category");
    $("#match-promote-category").innerHTML = services.library.options(categories, "", "Chọn danh mục");
    $("#match-promote-book").innerHTML = '<option value="">Chọn sách</option>';
    $("#match-promote-book").disabled = true;
    $("#match-promote-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#match-promote-chapter").disabled = true;
    $("#match-promote-dialog").showModal();
  }
  for (const [selector, eventName] of matchFilters) {
    $(selector).addEventListener(eventName, () => {
      if (selector === "#match-source") {
        matchState.hygiene = "all";
        matchState.selected.clear();
        matchState.selectedScoreStatus.clear();
        matchState.sourceTypesById.clear();
        matchState.selectedGroups.clear();
        renderMatchStrip();
      }
      clearTimeout(matchState.searchTimer);
      matchState.searchTimer = setTimeout(() => {
        matchState.page = 1;
        refreshMatches().catch(showMatchError);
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
      matchState.selectedScoreStatus.clear();
      matchState.sourceTypesById.clear();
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
    $("#match-source").value = "all";
    ["#match-event","#match-player","#match-opponent","#match-year-from","#match-year-to","#match-opening","#match-result","#match-score-status"].forEach((selector) => $(selector).value = "");
    $("#match-exclude-short-draws").checked = false;
    $("#match-player-side").value = "any";
    matchState.hygiene = "all"; matchState.page = 1; matchState.selected.clear(); matchState.selectedScoreStatus.clear();
    matchState.sourceTypesById.clear();
    setMatchView("list"); renderMatchStrip();
    refreshMatches().catch(showMatchError);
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
      matchState.items.forEach((game) => setGameSelected(game, event.target.checked));
    } else if (event.target.matches(".match-game-check")) {
      const id = Number(event.target.value), index = matchState.items.findIndex((game) => Number(game.game_id) === id);
      const game = matchState.items[index];
      if (game) setGameSelected(game, event.target.checked);
      matchState.lastChecked = index;
    } else if (event.target.matches(".match-group-check")) {
      const id = Number(event.target.value);
      if (event.target.checked) matchState.selectedGroups.add(id); else matchState.selectedGroups.delete(id);
      $("#match-merge-entities").hidden = matchState.selectedGroups.size < 2 || !["event","player"].includes(matchState.view) || $("#match-source").value !== "01xq";
    } else if (event.target.id === "match-select-groups") {
      matchState.groups.forEach((group) => event.target.checked ? matchState.selectedGroups.add(Number(group.entity_id)) : matchState.selectedGroups.delete(Number(group.entity_id)));
      $("#match-merge-entities").hidden = matchState.selectedGroups.size < 2 || $("#match-source").value !== "01xq";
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
          setGameSelected(matchState.items[i], select);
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
    matchState.items.forEach((game) => setGameSelected(game, true));
    renderMatchRows();
  });
  $("#match-clear-selection").addEventListener("click", () => { matchState.selected.clear(); matchState.selectedScoreStatus.clear(); renderMatchRows(); });
  $("#matches-refresh").addEventListener("click", () => refreshMatches().catch(showMatchError));
  $("#match-score-selected").addEventListener("click", () => startSelectedScoring().catch(showMatchError));
  $("#match-eval-stop").addEventListener("click", () => stopSelectedScoring().catch(showMatchError));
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
    const books = services.library.nodes().filter((node) => node.type === "book" && Number(node.category_id) === categoryId);
    $("#match-promote-book").innerHTML = services.library.options(books, "", "Chọn sách");
    $("#match-promote-book").disabled = !books.length;
    $("#match-promote-chapter").innerHTML = '<option value="">Chọn chương</option>';
    $("#match-promote-chapter").disabled = true;
  });
  $("#match-promote-book").addEventListener("change", () => {
    const bookId = Number($("#match-promote-book").value);
    const chapters = services.library.nodes().filter((node) => node.type === "chapter" && Number(node.book_id) === bookId);
    $("#match-promote-chapter").innerHTML = services.library.options(chapters, "", "Chọn chương");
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
      await services.library.refresh();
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
  refreshMatches().catch(showMatchError);
  resumeScoreJob();
  return { activate: refreshMatches, refresh: refreshMatches };
}
