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
  const routePaths = {
    books: "/admin/books",
    crawl: "/admin/crawl/01xq",
    library: "/admin/library",
    games: "/admin/games",
    "site-menu": "/admin/site-menu",
    users: "/admin/users",
  };
  let applyRoute = () => {};
  const navigate = (path, { replace = false } = {}) => {
    if (replace) history.replaceState({}, "", path);
    else history.pushState({}, "", path);
    applyRoute();
  };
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
    navigate,
    state,
    services,
  };

  for (const module of modules) {
    services[module.name] = module.init(context);
  }

  function parseRoute() {
    const path = location.pathname.replace(/\/$/, "") || "/";
    if (path === "/admin/books") return { tab: "books", canonical: path };
    if (path === "/admin/crawl" || path === "/admin/crawl/01xq") {
      return { tab: "crawl", source: "01xq", canonical: "/admin/crawl/01xq" };
    }
    if (path === "/admin/crawl/kydao") return { tab: "crawl", source: "kydao", canonical: path };
    if (path === "/admin/library") return { tab: "library", canonical: path };
    if (path === "/admin/games") return { tab: "games", canonical: path };
    if (path === "/admin/site-menu") return { tab: "site-menu", canonical: path };
    if (path === "/admin/users") return { tab: "users", canonical: path };
    const preview = path.match(/^\/admin\/preview\/([a-z0-9]{8})$/);
    if (preview) return { tab: "games", previewSlug: preview[1], canonical: path };
    if (path === "/admin/preview") return { tab: "games", canonical: "/admin/games" };
    return { tab: "books", canonical: "/admin/books" };
  }

  applyRoute = () => {
    const route = parseRoute();
    if (location.pathname !== route.canonical) history.replaceState({}, "", route.canonical);
    document.querySelectorAll(".tabs > [data-tab]").forEach((button) => {
      button.classList.toggle("active", button.dataset.tab === route.tab);
    });
    document.querySelectorAll(".crawl-subtab").forEach((button) => {
      button.classList.toggle("active", button.dataset.crawlSource === (route.source || "01xq"));
    });
    document.querySelector(".crawl-subtabs").hidden = route.tab !== "crawl";
    for (const [id, active] of [
      ["pgn-panel", route.tab === "books"],
      ["crawler-panel", route.tab === "crawl" && route.source === "01xq"],
      ["kydao-panel", route.tab === "crawl" && route.source === "kydao"],
      ["library-panel", route.tab === "library"],
      ["matches-panel", route.tab === "games"],
      ["site-menu-panel", route.tab === "site-menu"],
      ["users-panel", route.tab === "users"],
    ]) {
      $(`#${id}`).classList.toggle("active", active);
    }
    const serviceName = {
      books: "pgn", crawl: route.source === "kydao" ? "kydao" : "crawler",
      library: "library", games: "matches",
      "site-menu": "siteMenu", users: "users",
    }[route.tab];
    Promise.resolve(services[serviceName]?.activate?.()).catch((error) => {
      notify(`#${serviceName}-message`, error.message || String(error), true);
    });
    if (route.previewSlug) {
      window.MatchPreview.openBySlug(route.previewSlug, api).catch((error) => {
        notify("#matches-message", error.message || String(error), true);
      });
    } else {
      window.MatchPreview.close();
    }
  };

  window.AdminRouter = { navigate };
  document.querySelectorAll(".tabs > [data-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const current = parseRoute();
      const path = button.dataset.tab === "crawl" && current.tab === "crawl"
        ? routePaths.crawl.replace("/01xq", current.source === "kydao" ? "/kydao" : "/01xq")
        : routePaths[button.dataset.tab];
      navigate(path);
    });
  });
  document.querySelectorAll(".crawl-subtab").forEach((button) => {
    button.addEventListener("click", () => navigate(`/admin/crawl/${button.dataset.crawlSource}`));
  });
  window.addEventListener("popstate", applyRoute);
  applyRoute();
}
