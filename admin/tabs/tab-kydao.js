import { $, api, escapeHtml } from "/admin-assets/admin-core.js?v=2";

export function initKydaoTab() {
  let logId = 0;
  let pollTimer = null;
  let playersLoadedFilter = null;
  let lastPlayerStatusRefreshAt = 0;

  function crawlBadge(player) {
    const status = ["completed", "in_progress", "pending"].includes(player.crawl_status)
      ? player.crawl_status
      : "not_crawled";
    const text = status === "completed"
      ? "Đã xong"
      : status === "in_progress"
        ? `Đang dở ${player.crawl_games_processed}/${player.crawl_expected_games ?? "?"}`
        : "Chưa cào";
    const title = status === "in_progress"
      ? "Đang cào dở"
      : status === "completed"
        ? "Đã cào xong"
        : status === "pending"
          ? "Đang chờ cào"
          : "Chưa có checkpoint cào";
    return { status, text, title };
  }

  function updateCrawlBadge(element, player) {
    const badge = crawlBadge(player);
    element.className = `player-crawl-badge ${badge.status}`;
    element.title = badge.title;
    element.textContent = badge.text;
  }

  function appendLog(message, error = false) {
    const container = $("#kydao-console");
    const line = document.createElement("div");
    line.className = `console-line${error ? " error" : ""}`;
    line.textContent = message;
    container.append(line);
    container.scrollTop = container.scrollHeight;
  }

  async function loadPlayers(force = false) {
    const directoryFilter = $("#kydao-directory-filter").value;
    if (!force && playersLoadedFilter === directoryFilter) return;
    const data = await api(`/api/admin/kydao/players?directory_filter=${directoryFilter}`);
    $("#kydao-player-picker").innerHTML = data.items.map((player) => {
      const badge = crawlBadge(player);
      return `
        <label class="player-row" data-search="${escapeHtml([player.name, player.pinyin || "", ...(player.aliases || [])].join(" ").toLocaleLowerCase())}">
          <input type="checkbox" value="${player.id}" ${player.selected_by_default ? "checked" : ""}>
          <span class="player-info"><strong>${escapeHtml(player.name)}</strong><small>${escapeHtml(player.pinyin || "")}${player.country ? ` · ${escapeHtml(player.country)}` : ""}${player.aliases.length ? ` · ${escapeHtml(player.aliases.join(", "))}` : ""}</small></span>
          <b class="player-count">${player.games_count} ván</b>
          <span class="player-crawl-badge ${badge.status}" title="${badge.title}">${badge.text}</span>
        </label>
      `;
    }).join("") || '<div class="empty-state">Không có kỳ thủ Việt Nam hoặc kỳ thủ hạt nhân trong DB.</div>';
    playersLoadedFilter = directoryFilter;
  }

  async function refreshPlayerStatuses() {
    const directoryFilter = $("#kydao-directory-filter").value;
    const data = await api(`/api/admin/kydao/players?directory_filter=${directoryFilter}`);
    const rowsById = new Map(
      [...$("#kydao-player-picker").querySelectorAll(".player-row")].map((row) => [
        row.querySelector('input[type="checkbox"]').value,
        row,
      ]),
    );
    for (const player of data.items) {
      const row = rowsById.get(String(player.id));
      const badge = row?.querySelector(".player-crawl-badge");
      if (badge) updateCrawlBadge(badge, player);
    }
    lastPlayerStatusRefreshAt = Date.now();
  }

  async function pollCheckpoint() {
    const scope = $("#kydao-mode").value === "directory" ? "directory" : "selected";
    const directoryFilter = $("#kydao-directory-filter").value;
    const checkpoint = await api(
      `/api/admin/kydao/checkpoint?scope=${scope}&directory_filter=${directoryFilter}`,
    );
    const active = checkpoint.active_player;
    const playerSummary = active
      ? ` · ${active.player_name}: trang ván ${active.last_game_page + 1}, đã xử lý ${active.games_processed}/${active.expected_games ?? "?"}`
      : "";
    $("#kydao-checkpoint").textContent = `Checkpoint ${directoryFilter}: trang danh bạ ${checkpoint.directory_page}, mục ${checkpoint.directory_index + 1} · kỳ thủ xong ${checkpoint.players.completed}, đang dở ${checkpoint.players.in_progress}, chờ ${checkpoint.players.pending}${playerSummary}${checkpoint.completed ? " · danh bạ đã hoàn tất" : ""}`;
  }

  async function pollSyncNewSummary() {
    const state = await api("/api/admin/kydao/sync-new/status");
    const meta = state.meta || {};
    if (!meta.last_run_at) {
      $("#kydao-sync-summary").textContent = "Chưa có lần đồng bộ";
      return;
    }
    const when = new Date(meta.last_run_at).toLocaleString();
    const status = meta.running ? "Đang chạy" : "Lần gần nhất";
    $("#kydao-sync-summary").textContent = `${status} ${when} · trang ${meta.stopped_page || 0}/${meta.max_pages || 0} · mới ${meta.new_games || 0} · trùng ${meta.duplicates || 0} · lỗi ${meta.errors || 0}${meta.stop_reason ? ` · ${meta.stop_reason}` : ""}`;
  }

  async function pollStatus() {
    try {
      const status = await api(`/api/admin/kydao/status?after=${logId}`);
      await pollCheckpoint();
      await pollSyncNewSummary();
      if (Date.now() - lastPlayerStatusRefreshAt >= 5000) {
        await refreshPlayerStatuses();
      }
      for (const item of status.logs || []) {
        appendLog(item.text, item.text.startsWith("ERROR:"));
        logId = Math.max(logId, item.id);
      }
      const pill = $("#kydao-status");
      pill.textContent = status.running ? `Đang chạy · ${status.mode}` : status.error ? "Có lỗi" : status.finished_at ? "Hoàn tất" : "Sẵn sàng";
      pill.className = `status-pill${status.running ? " running" : status.error ? " error" : status.finished_at ? " done" : ""}`;
      $("#kydao-stop").disabled = !status.running;
      $("#kydao-sync-start").disabled = status.running;
      $("#kydao-running-badge").hidden = !status.running;
      if (status.running) {
        $("#kydao-summary").textContent = `Bắt đầu ${new Date(status.started_at * 1000).toLocaleTimeString()}`;
      } else if (status.stats && Object.keys(status.stats).length) {
        const stats = status.stats;
        $("#kydao-summary").textContent = `Trang ${stats.pages_scanned || 0} · nhập ${stats.imported || 0} · trùng ${stats.skipped_existing || 0} · ngoài lọc ${stats.skipped_filter || 0} · lỗi ${stats.failed || 0}`;
      } else if (status.error) {
        $("#kydao-summary").textContent = status.error;
      }
    } catch (error) {
      $("#kydao-status").textContent = `Lỗi kết nối: ${error.message}`;
    }
    clearTimeout(pollTimer);
    pollTimer = setTimeout(pollStatus, 1800);
  }

  $("#kydao-mode").addEventListener("change", () => {
    $("#kydao-player-options").hidden = $("#kydao-mode").value !== "by-players";
    $("#kydao-rolling-options").hidden = $("#kydao-mode").value !== "directory";
    pollCheckpoint();
  });

  $("#kydao-directory-filter").addEventListener("change", () => {
    playersLoadedFilter = null;
    loadPlayers(true).catch((error) => appendLog(`ERROR: ${error.message}`, true));
    pollCheckpoint();
  });

  for (const button of document.querySelectorAll("[data-max-players]")) {
    button.addEventListener("click", () => {
      $("#kydao-max-players").value = button.dataset.maxPlayers;
    });
  }

  $("#kydao-player-search").addEventListener("input", (event) => {
    const query = event.target.value.trim().toLocaleLowerCase();
    for (const row of $("#kydao-player-picker").querySelectorAll(".player-row")) {
      row.hidden = query && !row.dataset.search.includes(query);
    }
  });

  $("#kydao-start").addEventListener("click", async () => {
    const mode = $("#kydao-mode").value;
    const playerIds = [...$("#kydao-player-picker").querySelectorAll("input:checked")]
      .map((input) => Number(input.value));
    const playerNames = $("#kydao-player-names").value.split(/[，,]/).map((name) => name.trim()).filter(Boolean);
    const payload = {
      mode,
      directory_filter: $("#kydao-directory-filter").value,
      max_pages: Number($("#kydao-player-max-pages").value),
      max_directory_pages: Number($("#kydao-directory-max-pages").value),
      max_players: mode === "directory" ? Number($("#kydao-max-players").value) : 0,
      player_ids: mode === "by-players" ? playerIds : [],
      player_names: mode === "by-players" ? playerNames : [],
      min_delay: Number($("#kydao-min-delay").value),
      reset_checkpoint: $("#kydao-reset-checkpoint").checked,
    };
    if (mode === "by-players" && !playerIds.length && !playerNames.length) {
      appendLog("Chọn kỳ thủ hoặc nhập tên kỳ thủ trước khi chạy.", true);
      return;
    }
    if (payload.reset_checkpoint && !window.confirm("Xóa checkpoint của chế độ và tab danh bạ đang chọn?")) {
      return;
    }
    try {
      await api("/api/admin/kydao/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      logId = 0;
      $("#kydao-reset-checkpoint").checked = false;
      pollStatus();
    } catch (error) {
      appendLog(`ERROR: ${error.message}`, true);
    }
  });

  $("#kydao-sync-start").addEventListener("click", async () => {
    const payload = {
      max_pages: Number($("#kydao-sync-max-pages").value),
      consecutive_known: Number($("#kydao-sync-known-limit").value),
      min_delay: Number($("#kydao-min-delay").value),
    };
    try {
      await api("/api/admin/kydao/sync-new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      logId = 0;
      appendLog(`Bắt đầu đồng bộ ván mới: tối đa ${payload.max_pages} trang, dừng sau ${payload.consecutive_known} ván trùng liên tiếp.`);
      pollStatus();
    } catch (error) {
      appendLog(`ERROR: ${error.message}`, true);
    }
  });

  $("#kydao-stop").addEventListener("click", async () => {
    try {
      const result = await api("/api/admin/kydao/stop", { method: "POST" });
      if (result.stopping) appendLog("Đã gửi yêu cầu dừng; tác vụ hiện tại sẽ kết thúc an toàn.");
    } catch (error) {
      appendLog(`ERROR: ${error.message}`, true);
    }
  });

  $("#kydao-preview").addEventListener("click", async () => {
    const target = $("#kydao-preview-result");
    target.innerHTML = '<div class="empty-state">Đang tải preview chỉ đọc…</div>';
    try {
      const report = await api("/api/admin/kydao/preview", { method: "POST" });
      const preview = report.details[0];
      const sample = preview
        ? `<p>${escapeHtml(preview.players.red || "—")} (#${preview.players.red_player_id ?? "?"}) vs ${escapeHtml(preview.players.black || "—")} (#${preview.players.black_player_id ?? "?"}) · ${preview.decoded_move_count} nước · ${preview.coordinate_length} chữ số tọa độ · offset ${preview.salt_offset}</p><p>Toàn vẹn nước đi: ${preview.coordinate_sequence_valid ? "hợp lệ" : "không hợp lệ"}</p>`
        : "<p>Không có ván chi tiết để xem.</p>";
      target.innerHTML = `<div class="preview-wrap"><strong>Trang ${report.page}: ${report.listing_count} ván</strong>${sample}<div class="table-wrap"><table><thead><tr><th>source_ref</th><th>Đỏ</th><th>Đen</th><th>Giải</th></tr></thead><tbody>${report.listings.map((item) => `<tr><td>${escapeHtml(item.source_ref)}</td><td>${escapeHtml(item.red_player_raw)}</td><td>${escapeHtml(item.black_player_raw)}</td><td>${escapeHtml(item.event_raw)}</td></tr>`).join("")}</tbody></table></div></div>`;
    } catch (error) {
      target.textContent = `Preview lỗi: ${error.message}`;
    }
  });

  $("#kydao-clear-log").addEventListener("click", () => {
    $("#kydao-console").innerHTML = "";
    logId = 0;
  });

  return {
    activate() {
      clearTimeout(pollTimer);
      loadPlayers().catch((error) => appendLog(`ERROR: ${error.message}`, true));
      $("#kydao-player-options").hidden = $("#kydao-mode").value !== "by-players";
      $("#kydao-rolling-options").hidden = $("#kydao-mode").value !== "directory";
      pollStatus();
    },
  };
}
