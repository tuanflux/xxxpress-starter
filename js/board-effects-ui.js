(() => {
  "use strict";

  const keys = { sound: "chesspress.sound", motion: "chesspress.motion" };
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || false;
  const state = {
    sound: read(keys.sound, true),
    motion: read(keys.motion, !reducedMotion),
    flip: false,
  };
  const labels = {
    sound: ["Tắt âm thanh", "Bật âm thanh"],
    motion: ["Tắt hiệu ứng di chuyển", "Bật hiệu ứng di chuyển"],
    flip: ["Trả bàn cờ về chiều chuẩn", "Lật bàn cờ 180 độ"],
  };
  let mobilePlacement = null;
  const controlOrigins = new WeakMap();
  const stageOrigins = new WeakMap();

  function read(key, fallback) {
    try {
      const value = window.localStorage.getItem(key);
      return value == null ? fallback : value === "true";
    } catch {
      return fallback;
    }
  }

  function save(key, value) {
    if (key === "flip") return;
    try {
      window.localStorage.setItem(keys[key], String(value));
    } catch {}
  }

  function placeControls() {
    const mobile = window.matchMedia?.("(max-width: 900px)").matches || false;
    if (mobile === mobilePlacement) return;
    mobilePlacement = mobile;
    document.querySelectorAll(".board-effect-controls").forEach((group) => {
      const controls = controlOrigins.get(group) || group.closest(".controls");
      const stage = stageOrigins.get(group) || group.closest(".board-cluster")?.querySelector(".board-stage");
      if (!controls || !stage) return;
      controlOrigins.set(group, controls);
      stageOrigins.set(group, stage);
      if (mobile) {
        const toolbar = document.getElementById("boardMobileToolbar") || stage;
        toolbar.append(group);
        group.classList.add("is-mobile-board-tools");
      } else {
        controls.append(group);
        group.classList.remove("is-mobile-board-tools");
      }
    });
  }

  function apply() {
    window.ChessPressSoundManager?.setEnabled(state.sound);
    window.ChessPressBoardAnimator?.setEnabled(state.motion);
    document.querySelectorAll(".board").forEach((board) => board.classList.toggle("is-board-flipped", state.flip));
    document.querySelectorAll("[data-board-effect]").forEach((button) => {
      const key = button.dataset.boardEffect;
      const enabled = state[key];
      const pair = labels[key];
      if (!pair) return;
      button.setAttribute("aria-label", pair[enabled ? 0 : 1]);
      button.title = pair[enabled ? 0 : 1];
      button.setAttribute("aria-pressed", String(enabled));
      button.classList.toggle("is-active", enabled);
    });
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-board-effect]");
    if (!button || !(button.dataset.boardEffect in state)) return;
    const key = button.dataset.boardEffect;
    state[key] = !state[key];
    if (key === "flip") window.ChessPressBoardAnimator?.cancel();
    if (key !== "flip") save(key, state[key]);
    apply();
  });

  placeControls();
  window.addEventListener("resize", placeControls, { passive: true });
  apply();
})();
