(() => {
  "use strict";

  const renderer = window.XiangqiBoardRenderer;
  const $ = (selector) => document.querySelector(selector);
  const drawer = $("#match-preview-drawer");
  let game = null;
  let current = null;
  let brokenPly = 0;

  function close() {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    game = null;
    current = null;
  }

  function renderAt(ply) {
    if (!current) return;
    const position = renderer.positionAt(current.DhtmlXQ_binit, current.DhtmlXQ_movelist, ply);
    renderer.render($("#match-preview-board"), position.board, position.last);
    $("#match-preview-ply").textContent = `${position.ply} / ${position.moves.length}`;
    $("#match-preview-notation").textContent = position.ply
      ? `Nước ${position.ply}: ${position.lastNotation || "—"}`
      : "Vị trí ban đầu";
  }

  async function open(selectedGame, api) {
    game = selectedGame;
    brokenPly = 0;
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    $("#match-preview-title").textContent = game.title || "Xem nhanh";
    $("#match-preview-meta").textContent = `${game.red_name || "Chưa rõ"} vs ${game.black_name || "Chưa rõ"} · ${game.event_name || "Chưa rõ giải"} · ${game.played_year || "Chưa rõ năm"} · ${game.opening_name || "Chưa rõ khai cuộc"} · 01xq ${game.source_game_id || "—"}`;
    const issues = Array.isArray(game.hygiene_issues) ? game.hygiene_issues : [];
    $("#match-preview-issues").textContent = issues.map((issue) =>
      `${issue.code}${issue.ply ? ` · ply ${issue.ply}` : ""}: ${issue.detail || ""}`
    ).join("\n") || "Chưa ghi nhận lỗi vệ sinh.";
    $("#match-preview-issues").classList.toggle("has-errors", issues.length > 0);
    const invalid = issues.find((issue) => issue.code === "invalid_moves" && Number(issue.ply) > 0);
    brokenPly = Number(invalid?.ply) || 0;
    const jump = $("#match-preview-error-jump");
    jump.hidden = !brokenPly;
    jump.textContent = brokenPly ? `Lỗi tại ply ${brokenPly} · Nhảy tới` : "";
    $("#match-preview-ply").textContent = "Đang tải…";
    try {
      const detail = await api(`/api/matches/${encodeURIComponent(game.slug)}`);
      current = detail.data?.DhtmlXQ?.[0] || null;
      if (!current) throw new Error("Không tìm thấy dữ liệu bàn cờ cho ván này.");
      renderAt(0);
      $("#match-preview-trash").dataset.gameId = String(game.game_id);
      $("#match-preview-promote").dataset.gameId = String(game.game_id);
    } catch (error) {
      close();
      throw error;
    }
  }

  function moveBy(step) {
    if (!current) return;
    const count = renderer.parseMoves(current.DhtmlXQ_movelist).length;
    const index = Number($("#match-preview-ply").textContent.split("/")[0]) || 0;
    renderAt(Math.max(0, Math.min(count, index + step)));
  }

  $("#match-drawer-close").addEventListener("click", close);
  document.querySelectorAll("[data-preview-step]").forEach((button) => {
    button.addEventListener("click", () => {
      const step = Number(button.dataset.previewStep);
      if (step === 999) renderAt(renderer.parseMoves(current?.DhtmlXQ_movelist).length);
      else if (step === -999) renderAt(0);
      else moveBy(step);
    });
  });
  $("#match-preview-error-jump").addEventListener("click", () => renderAt(Math.max(0, brokenPly - 1)));
  document.addEventListener("keydown", (event) => {
    if (!drawer.classList.contains("open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.target.matches("input, textarea, select, [contenteditable='true']")) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); moveBy(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); moveBy(1); }
    else if (event.key === "Home") { event.preventDefault(); renderAt(0); }
    else if (event.key === "End") {
      event.preventDefault();
      renderAt(renderer.parseMoves(current?.DhtmlXQ_movelist).length);
    }
  });

  window.MatchPreview = {
    open,
    close,
    setActions({ onTrash, onPromote, onError }) {
      $("#match-preview-trash").addEventListener("click", async () => {
        if (!game) return;
        try {
          await onTrash(game.game_id);
          close();
        } catch (error) {
          onError(error);
        }
      });
      $("#match-preview-promote").addEventListener("click", () => {
        if (game) onPromote(game.game_id);
      });
    },
  };
})();
