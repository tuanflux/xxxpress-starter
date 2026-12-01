(() => {
  "use strict";

  const CHART_W = 360;
  const CHART_H = 168;
  const CHART_PAD_X = 28;
  const CHART_PAD_Y = 16;

  function chartPoint(index, total, score) {
    const clamped = Math.max(-400, Math.min(400, score));
    const x = CHART_PAD_X + (index / Math.max(total, 1)) * (CHART_W - CHART_PAD_X * 2);
    const y = CHART_PAD_Y + (1 - (clamped + 400) / 800) * (CHART_H - CHART_PAD_Y * 2);
    return { x, y };
  }

  function renderChart(container, scores, selectedPly) {
    if (!container || !Array.isArray(scores) || !scores.length) return;
    const series = [0, ...scores.map((value) => Number(value) || 0)];
    const last = series.length - 1;
    const cursor = Math.max(0, Math.min(last, Number(selectedPly) || 0));
    const points = series.map((score, index) => chartPoint(index, last, score));
    const line = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const zero = chartPoint(0, last, 0).y;
    const mark = chartPoint(cursor, last, series[cursor] || 0);
    const horizontalLevels = [400, 200, 0, -200, -400];
    const verticalSteps = 5;
    const gridLines = horizontalLevels.map((score) => {
      const y = chartPoint(0, last, score).y;
      const isZero = score === 0;
      return `<line x1="${CHART_PAD_X}" y1="${y}" x2="${CHART_W - CHART_PAD_X}" y2="${y}" class="${isZero ? "eval-grid-zero" : "eval-grid-line"}"/>`;
    }).join("");
    const verticalGrid = Array.from({ length: verticalSteps + 1 }, (_, step) => {
      const x = CHART_PAD_X + step / verticalSteps * (CHART_W - CHART_PAD_X * 2);
      return `<line x1="${x}" y1="${CHART_PAD_Y}" x2="${x}" y2="${CHART_H - CHART_PAD_Y}" class="eval-grid-line"/>`;
    }).join("");
    container.innerHTML = `
      <svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" role="img">
        <g aria-hidden="true">${verticalGrid}${gridLines}</g>
        <polyline class="eval-curve" points="${line}"/>
        <line x1="${mark.x}" y1="${CHART_PAD_Y}" x2="${mark.x}" y2="${CHART_H - CHART_PAD_Y}" class="eval-cursor"/>
        <circle cx="${mark.x}" cy="${mark.y}" r="3.5" class="eval-current-point"/>
        <text x="2" y="${CHART_PAD_Y + 4}" class="eval-axis-label">+400</text>
        <text x="8" y="${zero + 3}" class="eval-axis-label">0</text>
        <text x="2" y="${CHART_H - 4}" class="eval-axis-label">-400</text>
      </svg>`;
  }

  function plyFromChartEvent(container, event, scoreCount) {
    const svg = container?.querySelector("svg");
    if (!svg || !scoreCount) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const x = ((event.clientX - rect.left) / rect.width) * CHART_W;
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
    if (value === null || value === undefined || value === "" || Number(value) === 0) return "—";
    return escapeHtml(String(value));
  }

  function formatEval(score) {
    const value = Math.round(Number(score) || 0);
    return value > 0 ? `+${value}` : String(value);
  }

  function renderScoreTable(container, analysis, excitement, volatility) {
    if (!container) return;
    const score = analysis?.score && typeof analysis.score === "object" ? analysis.score : {};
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
        <tr><td>Độ kịch tính</td><td colspan="2" class="score-value score-metric-value">${excitement == null ? "—" : Number(excitement).toFixed(2)}</td></tr>
        <tr><td>Biến động</td><td colspan="2" class="score-value score-metric-value">${volatility == null ? "—" : Number(volatility).toFixed(0)}</td></tr>
      </tbody>`;
  }

  window.XiangqiEvalAnalysis = {
    renderChart,
    plyFromChartEvent,
    renderScoreTable,
    formatEval,
  };
})();
