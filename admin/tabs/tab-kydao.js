import { $, api, escapeHtml } from "../admin-core.js";

export function initKydaoTab() {
  let logId = 0;
  let pollTimer = null;
  let playersLoaded = false;

  function appendLog(message, error = false) {
    const container = $("#kydao-console");
    const line = document.createElement("div");
    line.className = `console-line${error ? " error" : ""}`;
    line.textContent = message;
    container.append(line);
    container.scrollTop = container.scrollHeight;
  }

  async function loadPlayers() {
    if (playersLoaded) return;
    const data = await api("/api/admin/kydao/players");
    $("#kydao-player-picker").innerHTML = data.items.map((player) => `
      <label class="player-row" data-search="${escapeHtml([player.name, player.pinyin || "", ...(player.aliases || [])].join(" ").toLocaleLowerCase())}">
        <input type="checkbox" value="${player.id}" ${player.selected_by_default ? "checked" : ""}>
        <span><strong>${escapeHtml(player.name)}</strong><small>${escapeHtml(player.pinyin || "")}${player.country ? ` · ${escapeHtml(player.country)}` : ""}${player.aliases.length ? ` · ${escapeHtml(player.aliases.join(", "))}` : ""}</small></span>
        <b class="player-count">${player.games_count} ván</b>
      </label>
    `).join("") || '<div class="empty-state">Không có kỳ thủ Việt Nam hoặc kỳ thủ hạt nhân trong DB.</div>';
    playersLoaded = true;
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

  async function pollStatus() {
    try {
      const status = await api(`/api/admin/kydao/status?after=${logId}`);
      await pollCheckpoint();
      for (const item of status.logs || []) {
        appendLog(item.text, item.text.startsWith("ERROR:"));
        logId = Math.max(logId, item.id);
      }
      const pill = $("#kydao-status");
      pill.textContent = status.running ? `Đang chạy · ${status.mode}` : status.error ? "Có lỗi" : status.finished_at ? "Hoàn tất" : "Sẵn sàng";
      pill.className = `status-pill${status.running ? " running" : status.error ? " error" : status.finished_at ? " done" : ""}`;
      $("#kydao-stop").disabled = !status.running;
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
    pollCheckpoint();
  });

  $("#kydao-directory-filter").addEventListener("change", pollCheckpoint);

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
      $("#kydao-reset-checkpoint").checked = false;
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
      pollStatus();
    },
  };
}
