import { $, api, escapeHtml, formatPlayerName, state } from "/admin-assets/admin-core.js?v=2";

export function initCrawlerTab() {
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
    $("#players-list").innerHTML = visible.map((player) => `<label class="player-row"><input type="checkbox" value="${escapeHtml(player.zh)}"><span><strong>${escapeHtml(formatPlayerName(player))} <small>${escapeHtml(player.zh)}</small></strong><small>${escapeHtml(player.pinyin || "")}${player.nickname ? ` · ${escapeHtml(player.nickname)}` : ""}${player.exhausted ? " · Đã hết trang" : player.crawl_page ? ` · trang ${player.crawl_page}` : ""}</small></span><b class="player-count">${player.games_count} ván</b></label>`).join("") || '<div class="empty-state">Không có kỳ thủ phù hợp.</div>';
  }
  $("#player-search").addEventListener("input", renderPlayers);
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => { state.selectedFilter = button.dataset.filter; renderPlayers(); }));
  $("#start-sync").addEventListener("click", async () => {
    try { await api("/api/admin/crawler/sync-new", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ limit: Number($("#sync-limit").value), lookback: Number($("#sync-lookback").value), filter_whitelist: $("#filter-whitelist").checked, both_players: $("#both-players").checked, min_draw_ply: Number($("#crawler-min-draw-ply").value) || 0 }) }); pollStatus(); }
    catch (error) { appendLog(`ERROR: ${error.message}`); }
  });
  $("#start-players").addEventListener("click", async () => {
    const selected = [...$("#players-list").querySelectorAll("input:checked")].map((input) => input.value);
    const manual = $("#manual-player").value.split(/[，,]/).map((name) => name.trim()).filter(Boolean);
    const players = [...new Set([...selected, ...manual])];
    if (!players.length) return appendLog("Select at least one player or enter a new name.");
    try { await api("/api/admin/crawler/by-players", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ players, max_pages: Number($("#max-pages").value), limit: Number($("#player-limit").value), save_manual_players: $("#save-manual").checked, min_draw_ply: Number($("#crawler-min-draw-ply").value) || 0 }) }); pollStatus(); }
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
      else if (status.stats && Object.keys(status.stats).length) $("#crawler-summary").textContent = `Đã tải ${status.stats.saved || 0} · skip trùng ${status.stats.skipped_existing || 0} · ngoài lọc ${status.stats.skipped_filter || 0} · hòa sớm ${status.stats.skipped_short_draws || 0}`;
      if (status.error) $("#crawler-summary").textContent = status.error;
    } catch (error) { $("#crawler-status").textContent = `Lỗi kết nối: ${error.message}`; }
    clearTimeout(state.pollTimer); state.pollTimer = setTimeout(pollStatus, 1800);
  }
  return {
    activate() {
      loadPlayers().catch((error) => appendLog(`ERROR: ${error.message}`));
      pollStatus();
    },
  };
}
