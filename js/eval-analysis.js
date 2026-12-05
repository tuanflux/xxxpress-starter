(() => {
  "use strict";

  const CHART_W = 360;
  const CHART_H = 168;
  const CHART_PAD_X = 28;
  const CHART_PAD_Y = 16;

  function clampChartScore(value) {
    const score = Number(value);
    if (!Number.isFinite(score)) return 0;
    return Math.max(-400, Math.min(400, score));
  }

  function chartScale(scores) {
    const clampedScores = scores.map(clampChartScore);
    const maxAbs = clampedScores.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    if (maxAbs <= 0) return 20;

    const raw = maxAbs * 1.2;
    if (raw <= 100) return Math.max(20, Math.ceil(raw / 10) * 10);
    if (raw <= 250) return Math.ceil(raw / 25) * 25;
    return Math.min(400, Math.ceil(raw / 50) * 50);
  }

  function chartPoint(index, total, score, scale, height = CHART_H, paddingY = CHART_PAD_Y) {
    const clamped = Math.max(-scale, Math.min(scale, score));
    const x = CHART_PAD_X + (index / Math.max(total, 1)) * (CHART_W - CHART_PAD_X * 2);
    const y = paddingY + (1 - (clamped + scale) / (scale * 2)) * (height - paddingY * 2);
    return { x, y };
  }

  function areaPath(points, zero, keepAbove) {
    if (!points.length) return "";
    const polygon = [...points, { x: points[points.length - 1].x, y: zero }, { x: points[0].x, y: zero }];
    const inside = (point) => keepAbove ? point.y <= zero : point.y >= zero;
    const clipped = [];
    let previous = polygon[polygon.length - 1];
    let previousInside = inside(previous);
    for (const current of polygon) {
      const currentInside = inside(current);
      if (currentInside !== previousInside) {
        const ratio = (zero - previous.y) / (current.y - previous.y);
        clipped.push({ x: previous.x + (current.x - previous.x) * ratio, y: zero });
      }
      if (currentInside) clipped.push(current);
      previous = current;
      previousInside = currentInside;
    }
    if (clipped.length < 3) return "";
    return `M${clipped.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" L")} Z`;
  }

  function renderChart(container, scores, selectedPly) {
    if (!container || !Array.isArray(scores) || !scores.length) return;
    const compact = container.classList.contains("ai-sparkline");
    const height = compact ? 42 : CHART_H;
    const paddingY = compact ? 4 : CHART_PAD_Y;
    const scale = chartScale(scores);
    const series = [0, ...scores.map(clampChartScore)];
    const last = series.length - 1;
    const cursor = Math.max(0, Math.min(last, Number(selectedPly) || 0));
    const points = series.map((score, index) => chartPoint(index, last, score, scale, height, paddingY));
    const line = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const zero = chartPoint(0, last, 0, scale, height, paddingY).y;
    const positiveArea = areaPath(points, zero, true);
    const negativeArea = areaPath(points, zero, false);
    const mark = chartPoint(cursor, last, series[cursor] || 0, scale, height, paddingY);
    if (compact) {
      container.innerHTML = `<svg viewBox="0 0 ${CHART_W} ${height}" preserveAspectRatio="none" data-score-count="${scores.length}" data-scale="${scale}" role="img" aria-label="Đồ thị ưu thế">
        ${positiveArea ? `<path class="eval-area-positive" d="${positiveArea}"/>` : ""}
        ${negativeArea ? `<path class="eval-area-negative" d="${negativeArea}"/>` : ""}
        <line x1="${CHART_PAD_X}" y1="${zero}" x2="${CHART_W - CHART_PAD_X}" y2="${zero}" class="eval-grid-zero"/>
        <polyline class="eval-curve" points="${line}"/>
        <line x1="${mark.x}" y1="2" x2="${mark.x}" y2="${height - 2}" class="eval-cursor"/>
        <circle cx="${mark.x}" cy="${mark.y}" r="3" class="eval-current-point"/>
      </svg>`;
      return;
    }
    const horizontalLevels = [scale, scale / 2, 0, -scale / 2, -scale];
    const verticalSteps = 5;
    const gridLines = horizontalLevels.map((score) => {
      const y = chartPoint(0, last, score, scale).y;
      const isZero = score === 0;
      return `<line x1="${CHART_PAD_X}" y1="${y}" x2="${CHART_W - CHART_PAD_X}" y2="${y}" class="${isZero ? "eval-grid-zero" : "eval-grid-line"}"/>`;
    }).join("");
    const verticalGrid = Array.from({ length: verticalSteps + 1 }, (_, step) => {
      const x = CHART_PAD_X + step / verticalSteps * (CHART_W - CHART_PAD_X * 2);
      return `<line x1="${x}" y1="${CHART_PAD_Y}" x2="${x}" y2="${CHART_H - CHART_PAD_Y}" class="eval-grid-line"/>`;
    }).join("");
    container.innerHTML = `
      <div class="eval-chart-stage">
        <svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" data-score-count="${scores.length}" data-scale="${scale}" role="img">
        ${positiveArea ? `<path class="eval-area-positive" d="${positiveArea}"/>` : ""}
        ${negativeArea ? `<path class="eval-area-negative" d="${negativeArea}"/>` : ""}
        <g aria-hidden="true">${verticalGrid}${gridLines}</g>
        <polyline class="eval-curve" points="${line}"/>
        <line x1="${mark.x}" y1="${CHART_PAD_Y}" x2="${mark.x}" y2="${CHART_H - CHART_PAD_Y}" class="eval-cursor"/>
        <circle cx="${mark.x}" cy="${mark.y}" r="3.5" class="eval-current-point"/>
        </svg>
        <div class="eval-axis-labels" aria-hidden="true">
          <span class="eval-axis-label eval-axis-top">${formatEval(scale)}</span>
          <span class="eval-axis-label eval-axis-middle">0</span>
          <span class="eval-axis-label eval-axis-bottom">${formatEval(-scale)}</span>
        </div>
      </div>`;
  }

  function plyFromChartEvent(container, event, scoreCount) {
    const svg = container?.querySelector("svg");
    if (!svg || !scoreCount) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const x = Math.max(0, Math.min(CHART_W, ((event.clientX - rect.left) / rect.width) * CHART_W));
    const span = CHART_W - CHART_PAD_X * 2;
    const ratio = (x - CHART_PAD_X) / span;
    return Math.max(0, Math.min(scoreCount, Math.round(ratio * scoreCount)));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  function phaseCell(value) {
    if (value === null || value === undefined || value === "") return "—";
    const numeric = Number(value);
    return Number.isFinite(numeric) ? escapeHtml(String(value)) : "—";
  }

  function summarizeScores(redScores) {
    const phases = { o: { r: [], b: [] }, m: { r: [], b: [] }, e: { r: [], b: [] } };
    const clean = [];
    let previous = 0;
    let lastSign = 0;
    let leadChanges = 0;
    for (let index = 0; index < redScores.length; index++) {
      const rawScore = redScores[index];
      if (rawScore === null || rawScore === undefined || rawScore === "") continue;
      const score = Number(rawScore);
      if (!Number.isFinite(score)) continue;
      const bounded = Math.max(-1000, Math.min(1000, score));
      const ply = index + 1;
      const loss = Math.max(0, ply % 2 ? previous - bounded : bounded - previous);
      const accuracy = 10 * Math.exp(-2.5 * Math.min(loss, 1000) / 1000);
      const phase = ply <= 20 ? "o" : ply <= 60 ? "m" : "e";
      const side = ply % 2 ? "r" : "b";
      phases[phase][side].push(accuracy);
      clean.push(bounded);
      previous = bounded;
      const sign = Math.sign(bounded);
      if (sign) {
        if (lastSign && sign !== lastSign) leadChanges++;
        lastSign = sign;
      }
    }
    const average = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
    const score = {};
    const allMoves = { r: [], b: [] };
    for (const [phase, sides] of Object.entries(phases)) {
      for (const [side, values] of Object.entries(sides)) {
        score[`${side}_${phase}`] = average(values).toFixed(1);
        allMoves[side].push(...values);
      }
    }
    for (const [side, values] of Object.entries(allMoves)) score[`${side}_t`] = average(values).toFixed(1);
    const swings = clean.map((value, index) => Math.abs(value - (index ? clean[index - 1] : 0)));
    const mean = average(swings);
    const variance = swings.length > 1
      ? average(swings.map((value) => (value - mean) ** 2))
      : 0;
    return {
      score,
      excitement: Math.min(12, mean / 25 + 10 * leadChanges / Math.max(swings.length, 1)),
      volatility: mean + Math.sqrt(variance),
    };
  }

  function formatEval(score) {
    const value = Math.round(Number(score) || 0);
    return value > 0 ? `+${value}` : String(value);
  }

  function renderScoreTable(container, analysis, excitement, volatility) {
    if (!container) return;
    const nested = analysis?.pikafish?.score && typeof analysis.pikafish.score === "object"
      ? analysis.pikafish.score
      : {};
    const calculated = Array.isArray(analysis?.red_scores) && analysis.red_scores.length
      ? summarizeScores(analysis.red_scores)
      : { score: {}, excitement: null, volatility: null };
    const score = { ...calculated.score, ...nested, ...(analysis?.score || {}) };
    const resolvedExcitement = excitement ?? analysis?.excitement ?? calculated.excitement;
    const resolvedVolatility = volatility ?? analysis?.volatility ?? calculated.volatility;
    const rows = [
      ["Khai cuộc", score.r_o, score.b_o],
      ["Trung cuộc", score.r_m, score.b_m],
      ["Tàn cuộc", score.r_e, score.b_e],
      ["Tổng", score.r_t, score.b_t],
    ];
    container.innerHTML = `
      <colgroup><col class="score-label-column"><col class="score-value-column"><col class="score-value-column"></colgroup>
      <thead><tr><th></th><th class="red">Đỏ</th><th class="black">Đen</th></tr></thead>
      <tbody>
        ${rows.map(([label, red, black]) => `<tr><td>${label}</td><td class="score-value red">${phaseCell(red)}</td><td class="score-value black">${phaseCell(black)}</td></tr>`).join("")}
        <tr><td>Độ kịch tính</td><td colspan="2" class="score-value score-metric-value">${resolvedExcitement != null && Number.isFinite(Number(resolvedExcitement)) ? Number(resolvedExcitement).toFixed(2) : "—"}</td></tr>
        <tr><td>Biến động</td><td colspan="2" class="score-value score-metric-value">${resolvedVolatility != null && Number.isFinite(Number(resolvedVolatility)) ? Number(resolvedVolatility).toFixed(0) : "—"}</td></tr>
      </tbody>`;
  }

  window.XiangqiEvalAnalysis = {
    renderChart,
    plyFromChartEvent,
    renderScoreTable,
    formatEval,
  };
})();
