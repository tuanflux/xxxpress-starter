function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  }[char]));
}

export function uciToCoord(move) {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(move || "")) return null;
  const files = "abcdefghi";
  return `${files.indexOf(move[0])}${9 - Number(move[1])}${files.indexOf(move[2])}${9 - Number(move[3])}`;
}

function scoreLabel(line) {
  if (line.mate !== null && line.mate !== undefined) {
    return line.mate > 0 ? `Đỏ sát M${line.mate}` : `Đen sát M${Math.abs(line.mate)}`;
  }
  if (line.score_cp === null || line.score_cp === undefined) return "Chưa có điểm";
  const pawns = line.score_cp / 100;
  return `${pawns >= 0 ? "+" : ""}${pawns.toFixed(2)}`;
}

export function createEnginePanel({ getFen, onTryMove, board }) {
  const statusElement = document.querySelector("#engine-status");
  const scoreElement = document.querySelector("#engine-score");
  const meterElement = document.querySelector("#evaluation-bar");
  const linesElement = document.querySelector("#engine-lines");
  const messageElement = document.querySelector("#engine-message");
  const analyzeButton = document.querySelector("#engine-analyze");
  let controller = null;
  let requestVersion = 0;
  let analyzing = false;
  let lastStatus = { engine_status: "unconfigured", message: "Đang kiểm tra Pikafish..." };

  function cancelAnalysis() {
    requestVersion += 1;
    controller?.abort();
    controller = null;
    analyzeButton.disabled = false;
    if (analyzing) {
      analyzing = false;
      showStatus(lastStatus);
      scoreElement.textContent = "—";
      linesElement.innerHTML = `<li>${escapeHtml(lastStatus.message || "Phân tích đã hủy.")}</li>`;
      board.markAnalysisMove(null);
    }
  }

  function showStatus(result) {
    const text = {
      ready: "Sẵn sàng",
      unconfigured: "Chưa cấu hình",
      error: "Lỗi engine",
    }[result.engine_status] || result.engine_status || "Lỗi engine";
    statusElement.textContent = text;
    statusElement.classList.toggle("ready", result.engine_status === "ready");
    statusElement.classList.toggle("error", result.engine_status === "error");
    messageElement.textContent = result.message || result.engine_name || "";
  }

  async function refreshStatus() {
    try {
      const response = await fetch("/api/admin/editor/engine/status");
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
      lastStatus = result;
      if (!analyzing) showStatus(result);
      if (!analyzing && result.engine_status !== "ready") {
        linesElement.innerHTML = `<li>${escapeHtml(result.message || "Engine chưa sẵn sàng.")}</li>`;
      }
    } catch (error) {
      lastStatus = { engine_status: "error", message: `Không thể kiểm tra engine: ${error.message}` };
      if (!analyzing) {
        showStatus(lastStatus);
        linesElement.innerHTML = "<li>Không thể kết nối tới dịch vụ Pikafish.</li>";
      }
    }
  }

  function renderResult(result) {
    analyzing = false;
    lastStatus = result;
    showStatus(result);
    if (result.engine_status !== "ready") {
      scoreElement.textContent = result.message || "Engine không sẵn sàng.";
      linesElement.innerHTML = "<li>Chưa có biến gợi ý.</li>";
      board.markAnalysisMove(null);
      return;
    }
    const topLine = result.pv_lines?.[0] || result;
    scoreElement.textContent = scoreLabel(topLine);
    const score = topLine.mate
      ? Math.sign(topLine.mate) * 1000
      : Number(topLine.score_cp || 0);
    const redShare = 1 / (1 + Math.exp(-Math.max(-1200, Math.min(1200, score)) / 350));
    meterElement.style.width = `${Math.max(4, Math.min(96, redShare * 100))}%`;
    linesElement.innerHTML = result.pv_lines?.length
      ? result.pv_lines.map((line) => {
        const moves = (line.moves_sgk || []).join(" ");
        return `<li class="engine-line">
          <span class="engine-line-score">${escapeHtml(scoreLabel(line))}</span>
          <button type="button" data-engine-move="${escapeHtml(line.moves_uci?.[0] || "")}">
            ${escapeHtml(moves || "Không có biến")} · Thử nước này
          </button>
        </li>`;
      }).join("")
      : "<li>Engine chưa trả về biến gợi ý.</li>";
    const coord = uciToCoord(result.best_move_uci);
    board.markAnalysisMove(coord);
  }

  analyzeButton.addEventListener("click", async () => {
    cancelAnalysis();
    const version = requestVersion;
    controller = new AbortController();
    analyzing = true;
    analyzeButton.disabled = true;
    statusElement.textContent = "Đang phân tích…";
    messageElement.textContent = "Pikafish đang đánh giá thế cờ hiện tại.";
    scoreElement.textContent = "…";
    linesElement.innerHTML = "<li>Đang tìm biến tốt nhất…</li>";
    board.markAnalysisMove(null);
    try {
      const response = await fetch("/api/admin/editor/engine/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fen: getFen(),
          movetime_ms: Number(document.querySelector("#engine-limit").value),
        }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
      if (version === requestVersion) renderResult(result);
    } catch (error) {
      if (error.name !== "AbortError" && version === requestVersion) {
        analyzing = false;
        lastStatus = { engine_status: "error", message: error.message };
        showStatus(lastStatus);
        scoreElement.textContent = "Phân tích thất bại.";
        linesElement.innerHTML = `<li>${escapeHtml(error.message)}</li>`;
      }
    } finally {
      if (version === requestVersion) {
        analyzing = false;
        analyzeButton.disabled = false;
        controller = null;
      }
    }
  });

  linesElement.addEventListener("click", (event) => {
    const button = event.target.closest("[data-engine-move]");
    if (!button) return;
    const coord = uciToCoord(button.dataset.engineMove);
    if (coord) {
      cancelAnalysis();
      board.markAnalysisMove(null);
      onTryMove(coord);
    }
  });

  refreshStatus();
  return { cancelAnalysis, refreshStatus };
}
