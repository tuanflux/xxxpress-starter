export const $ = (selector) => document.querySelector(selector);

export const state = {
  taxonomy: [],
  selectedFilter: "all",
  players: [],
  previewReady: false,
  logId: 0,
  pollTimer: null,
  sessionImports: [],
  historyPage: 1,
  historyPages: 1,
  historyItems: [],
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  }[char]));
}

export async function api(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.detail;
    const error = new Error(typeof detail === "string" ? detail : detail?.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export function notify(target, message, isError = false) {
  const element = typeof target === "string" ? $(target) : target;
  if (!element) {
    console.error(message);
    return;
  }
  element.textContent = message;
  element.classList.toggle("error", isError);
}

export function formatDate(value) {
  return value ? new Date(value).toLocaleString() : "—";
}

export function formatPlayerName(player) {
  return player.vi || player.name_vi || player.name || player.zh || "—";
}

export function formatMatchResult(result) {
  return {
    red_win: "1-0 (Đỏ thắng)",
    black_win: "0-1 (Đen thắng)",
    draw: "½-½ (Hòa)",
    unknown: "*",
  }[result] || "*";
}

export function openDialog(dialog) {
  const element = typeof dialog === "string" ? $(dialog) : dialog;
  if (element && !element.open) element.showModal();
}

export function closeDialog(dialog) {
  const element = typeof dialog === "string" ? $(dialog) : dialog;
  if (element?.open) element.close();
}

export function publishAdminEvent(name, detail) {
  window.dispatchEvent(new CustomEvent(`admin:${name}`, { detail }));
}

function wireCommonDialogs() {
  document.addEventListener("click", (event) => {
    const closeButton = event.target.closest("[data-close]");
    if (closeButton) closeDialog(`#${closeButton.dataset.close}`);
    if (event.target instanceof HTMLDialogElement && event.target.open) closeDialog(event.target);
  });
}

export function initializeAdminTabs(modules) {
  wireCommonDialogs();
  const services = {};
  const context = {
    $,
    api,
    escapeHtml,
    formatDate,
    formatMatchResult,
    formatPlayerName,
    notify,
    openDialog,
    closeDialog,
    publishAdminEvent,
    state,
    services,
  };

  for (const module of modules) {
    services[module.name] = module.init(context);
  }

  document.querySelectorAll(".tab").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".tab,.panel").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      $(`#${button.dataset.tab}-panel`)?.classList.add("active");
      Promise.resolve(services[button.dataset.tab]?.activate?.()).catch((error) => {
        notify(`#${button.dataset.tab}-message`, error.message || String(error), true);
      });
    });
  });
}
