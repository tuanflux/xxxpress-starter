import "/js/eval-analysis.js?v=7";

(() => {
  "use strict";

  const renderer = window.XiangqiBoardRenderer;
  const analysisRenderer = window.XiangqiEvalAnalysis;
  const $ = (selector) => document.querySelector(selector);
  const drawer = $("#match-preview-drawer");
  const backdrop = $("#match-preview-backdrop");
  let game = null;
  let current = null;
  let analysis = null;
  let brokenPly = 0;
  let requestId = 0;

  function close() {
    requestId += 1;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
    game = null;
    current = null;
    analysis = null;
  }

  function renderAnalysisAt(ply) {
    const scored = Array.isArray(analysis?.red_scores) && analysis.red_scores.length > 0;
    $("#match-preview-unscored").hidden = scored;
    $("#match-preview-scored").hidden = !scored;
    $("#match-preview-chart-panel").hidden = !scored;
    if (!scored) return;
    analysisRenderer.renderChart($("#match-preview-chart"), analysis.red_scores, ply);
    analysisRenderer.renderScoreTable(
      $("#match-preview-score"), analysis, game?.excitement, game?.volatility,
    );
    const score = ply ? Number(analysis.red_scores[ply - 1]) || 0 : 0;
    $("#match-preview-hover").textContent = `Nước ${ply} · ${analysisRenderer.formatEval(score)}`;
  }

  function renderAt(ply) {
    if (!current) return;
    const position = renderer.positionAt(current.DhtmlXQ_binit, current.DhtmlXQ_movelist, ply);
    renderer.render($("#match-preview-board"), position.board, position.last);
    $("#match-preview-ply").textContent = `${position.ply} / ${position.moves.length}`;
    renderAnalysisAt(position.ply);
  }

  function displayValue(value, fallback = "—") {
    if (value === null || value === undefined) return fallback;
    const text = String(value).trim();
    return text || fallback;
  }

  function displayName(value) {
    return displayValue(value, "")
      .replace(/\(\s*[\u3400-\u9fff][^)]*\)/gu, "")
      .replace(/\(\s*\)/g, "")
      .replace(/([\u3400-\u9fff]{2,})(?:\s*\1)+/gu, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function displayOpeningName(value) {
    return displayValue(value, "")
      .replace(/\s*[（(][^）)]*[\u3400-\u9fff][^）)]*[）)]/gu, "")
      .replace(/\s*(?:[|/·｜]|[-–—])\s*[\u3400-\u9fff].*$/u, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function renderMetadata(selectedGame) {
    const red = displayName(selectedGame.red_player || selectedGame.red_name);
    const black = displayName(selectedGame.black_player || selectedGame.black_name);
    const titleParts = [red, black].filter(Boolean);
    $("#match-preview-title").textContent = titleParts.length ? titleParts.join(" vs ") : "Ván đấu";
    $("#match-preview-players").textContent = [red, black].filter(Boolean).join(" vs ") || "—";

    const event = displayValue(selectedGame.event_name, "");
    const round = displayValue(selectedGame.round_name, "");
    $("#match-preview-event").textContent = [event, round].filter(Boolean).join(" · ") || "—";
    const date = displayValue(selectedGame.played_date_text, "");
    const year = displayValue(selectedGame.played_year, "");
    $("#match-preview-date").textContent = [date, year && year !== date.slice(0, 4) ? year : ""].filter(Boolean).join(" · ") || "—";
    const opening = selectedGame.opening && typeof selectedGame.opening === "object" ? selectedGame.opening : {};
    const openingParts = [opening.name, selectedGame.opening_name]
      .map(displayOpeningName).filter(Boolean);
    $("#match-preview-opening").textContent = [...new Set(openingParts)].join(" · ") || "—";

    const resultLabels = { red_win: "Đỏ thắng", black_win: "Đen thắng", draw: "Hòa", unknown: "Chưa rõ" };
    const result = resultLabels[selectedGame.result] || displayValue(selectedGame.result, "Chưa rõ");
    $("#match-preview-result").textContent = `${result} · ${Number(selectedGame.moves_count) || 0} bán nước`;
    $("#match-preview-meta").scrollTop = 0;
  }

  async function open(selectedGame, api) {
    const currentRequestId = ++requestId;
    game = selectedGame;
    current = null;
    analysis = null;
    brokenPly = 0;
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    $("#match-preview-scored").hidden = true;
    $("#match-preview-chart-panel").hidden = true;
    $("#match-preview-unscored").hidden = false;
    $("#match-preview-unscored").textContent = "Đang tải dữ liệu…";
    renderMetadata(game);
    const isNorthCaiGame = selectedGame.source_type === "01xq";
    $("#match-preview-trash").hidden = !isNorthCaiGame || !Number.isInteger(Number(selectedGame.game_id));
    $("#match-preview-promote").hidden = !isNorthCaiGame || !Number.isInteger(Number(selectedGame.game_id));
    const issues = Array.isArray(game.hygiene_issues) ? game.hygiene_issues : [];
    const issueBanner = $("#match-preview-issues");
    issueBanner.textContent = issues.map((issue) =>
      `${issue.code}${issue.ply ? ` · ply ${issue.ply}` : ""}: ${issue.detail || ""}`
    ).join("\n");
    issueBanner.hidden = issues.length === 0;
    issueBanner.classList.toggle("has-errors", issues.length > 0);
    const invalid = issues.find((issue) => issue.code === "invalid_moves" && Number(issue.ply) > 0);
    brokenPly = Number(invalid?.ply) || 0;
    const jump = $("#match-preview-error-jump");
    jump.hidden = !brokenPly;
    jump.textContent = brokenPly ? `Lỗi tại ply ${brokenPly} · Nhảy tới` : "";
    $("#match-preview-ply").textContent = "Đang tải…";
    try {
      const detail = await api(`/api/matches/${encodeURIComponent(game.slug)}`);
      if (currentRequestId !== requestId) return;
      current = detail.data?.DhtmlXQ?.[0] || null;
      if (!current) throw new Error("Không tìm thấy dữ liệu bàn cờ cho ván này.");
      game = { ...game, ...(detail.game || {}) };
      renderMetadata(game);
      analysis = game.ai_analysis || null;
      renderAt(0);
      $("#match-preview-trash").dataset.gameId = String(game.game_id);
      $("#match-preview-promote").dataset.gameId = String(game.game_id);
    } catch (error) {
      close();
      throw error;
    }
  }

  function openBySlug(slug, api) {
    return open({ slug }, api);
  }

  function moveBy(step) {
    if (!current) return;
    const count = renderer.parseMoves(current.DhtmlXQ_movelist).length;
    const index = Number($("#match-preview-ply").textContent.split("/")[0]) || 0;
    renderAt(Math.max(0, Math.min(count, index + step)));
  }

  function closeFromUi() {
    close();
    if (location.pathname.startsWith("/admin/preview/")) {
      window.AdminRouter?.navigate("/admin/games");
    }
  }
  $("#match-drawer-close").addEventListener("click", closeFromUi);
  backdrop.addEventListener("click", closeFromUi);
  document.querySelectorAll("[data-preview-step]").forEach((button) => {
    button.addEventListener("click", () => {
      const step = Number(button.dataset.previewStep);
      if (step === 999) renderAt(renderer.parseMoves(current?.DhtmlXQ_movelist).length);
      else if (step === -999) renderAt(0);
      else moveBy(step);
    });
  });
  $("#match-preview-error-jump").addEventListener("click", () => renderAt(Math.max(0, brokenPly - 1)));
  $("#match-preview-chart").addEventListener("pointerdown", (event) => {
    if (!analysis?.red_scores?.length) return;
    const ply = analysisRenderer.plyFromChartEvent(
      $("#match-preview-chart"), event, analysis.red_scores.length,
    );
    if (ply === null) return;
    event.preventDefault();
    renderAt(ply);
  });
  $("#match-preview-chart").addEventListener("pointermove", (event) => {
    if (!analysis?.red_scores?.length) return;
    const ply = analysisRenderer.plyFromChartEvent(
      $("#match-preview-chart"), event, analysis.red_scores.length,
    );
    if (ply === null) return;
    const score = ply ? Number(analysis.red_scores[ply - 1]) || 0 : 0;
    $("#match-preview-hover").textContent = `Nước ${ply} · ${analysisRenderer.formatEval(score)}`;
  });
  document.addEventListener("keydown", (event) => {
    if (!drawer.classList.contains("open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeFromUi();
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
    openBySlug,
    close,
    setActions({ onTrash, onPromote, onError }) {
      $("#match-preview-trash").addEventListener("click", async () => {
        if (!game) return;
        try {
          await onTrash(game.game_id);
          closeFromUi();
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
