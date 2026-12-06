(() => {
  "use strict";

  const PLACEHOLDERS = {
    "bai-tap": {
      title: "Bài tập",
      body: "Khung sẵn sàng. Ngân hàng bài tập sẽ được lấy từ cơ sở dữ liệu.",
    },
    "tin-tuc": {
      title: "Tin tức",
      body: "Khung sẵn sàng. Tin tức sẽ được lấy từ cơ sở dữ liệu.",
    },
  };

  const els = {
    placeholder: document.getElementById("view-placeholder"),
    placeholderTitle: document.getElementById("placeholderTitle"),
    placeholderBody: document.getElementById("placeholderBody"),
    placeholderBack: document.getElementById("placeholderBack"),
    shelf: document.getElementById("view-shelf"),
    shelfTitle: document.getElementById("shelfTitle"),
    shelfBody: document.getElementById("shelfBody"),
    bookGrid: document.getElementById("bookGrid"),
    bookPage: document.getElementById("bookPage"),
    bookPageBreadcrumb: document.getElementById("bookPageBreadcrumb"),
    bookPageSearch: document.getElementById("bookPageSearch"),
    bookContinue: document.getElementById("bookContinue"),
    bookChapterList: document.getElementById("bookChapterList"),
    bookChapterActions: document.querySelector(".book-chapter-actions"),
    reader: document.getElementById("view-reader"),
    matches: document.getElementById("view-matches"),
    openings: document.getElementById("view-openings"),
    openingTree: document.getElementById("openingTree"),
    openingCodeChips: document.getElementById("openingCodeChips"),
    matchTitle: document.getElementById("matchTitle"),
    events: document.getElementById("view-events"),
    eventListPane: document.getElementById("eventListPane"),
    eventDetailPane: document.getElementById("eventDetailPane"),
    eventList: document.getElementById("eventList"),
    eventSearch: document.getElementById("eventSearch"),
    eventSort: document.getElementById("eventSort"),
    eventPage: document.getElementById("eventPage"),
    eventPrev: document.getElementById("eventPrev"),
    eventNext: document.getElementById("eventNext"),
    eventTitle: document.getElementById("eventTitle"),
    eventStats: document.getElementById("eventStats"),
    eventMatchList: document.getElementById("eventMatchList"),
    eventMatchPage: document.getElementById("eventMatchPage"),
    eventMatchPrev: document.getElementById("eventMatchPrev"),
    eventMatchNext: document.getElementById("eventMatchNext"),
    players: document.getElementById("view-players"),
    playerListPane: document.getElementById("playerListPane"),
    playerDetailPane: document.getElementById("playerDetailPane"),
    playerList: document.getElementById("playerList"),
    playerSearch: document.getElementById("playerSearch"),
    playerPage: document.getElementById("playerPage"),
    playerPrev: document.getElementById("playerPrev"),
    playerNext: document.getElementById("playerNext"),
    playerTitle: document.getElementById("playerTitle"),
    playerPinyin: document.getElementById("playerPinyin"),
    playerNicks: document.getElementById("playerNicks"),
    playerStats: document.getElementById("playerStats"),
    playerMatchList: document.getElementById("playerMatchList"),
    playerMatchPage: document.getElementById("playerMatchPage"),
    playerMatchPrev: document.getElementById("playerMatchPrev"),
    playerMatchNext: document.getElementById("playerMatchNext"),
    matchList: document.getElementById("matchList"),
    matchSearch: document.getElementById("matchSearch"),
    matchSort: document.getElementById("matchSort"),
    matchPage: document.getElementById("matchPage"),
    matchPrev: document.getElementById("matchPrev"),
    matchNext: document.getElementById("matchNext"),
    matchEcco: document.getElementById("matchEcco"),
    matchEccoLabel: document.getElementById("matchEccoLabel"),
    matchEccoClear: document.getElementById("matchEccoClear"),
    matchRound: document.getElementById("matchRound"),
    matchRoundLabel: document.getElementById("matchRoundLabel"),
    matchRoundClear: document.getElementById("matchRoundClear"),
    chapterList: document.getElementById("chapterList"),
    libraryTree: document.getElementById("libraryTree"),
    librarySidebarToggle: document.getElementById("librarySidebarToggle"),
    gameSearch: document.getElementById("gameSearch"),
    readerBreadcrumb: document.getElementById("readerBreadcrumb"),
    libraryDrawerBreadcrumb: document.getElementById("libraryDrawerBreadcrumb"),
    topicTitle: document.getElementById("topicTitle"),
    navLinks: document.querySelector(".nav-links"),
    nav: document.querySelector(".site-nav"),
    navToggle: document.getElementById("navToggle"),
    mainMenu: document.getElementById("navLinks"),
  };

  /** @type {{slug:string,title:string,description:string,chapters:{slug:string,title:string}[]}[]} */
  let books = [];
  let libraryTree = [];
  let libraryTreeLoaded = false;
  const libraryExpanded = new Set();
  const libraryCollapsed = new Set();
  const bookPageExpanded = new Map();
  let renderedBookPageSlug = "";
  let currentBookSlug = "";
  let currentChapterSlug = "";
  let currentGameSlug = "";
  let libraryTreeError = "";
  let loadToken = 0;
  const matchState = {
    page: 1, q: "", result: "", sort: "newest", ecco: "", event: "", round: "", date: "", total: 0, limit: 20,
  };
  const eventState = { page: 1, q: "", sort: "newest", total: 0, limit: 20 };
  const playerState = { page: 1, q: "", sort: "games_count", total: 0, limit: 20 };
  const scopeState = { page: 1, total: 0, limit: 20, slug: "", kind: "" };
  let matchTimer = 0;
  let catalogTimer = 0;
  let returnHash = "#/van-co";
  let openingTree = [];
  let openingTreeLoaded = false;
  const openingState = {
    category: "",
    categorySlug: "",
    subCategory: "",
    subCategorySlug: "",
    code: "",
  };

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function normalizeSearchText(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLocaleLowerCase("vi");
  }

  function showView(name) {
    const map = {
      placeholder: els.placeholder,
      shelf: els.shelf,
      reader: els.reader,
      matches: els.matches,
      openings: els.openings,
      events: els.events,
      players: els.players,
    };
    Object.entries(map).forEach(([key, node]) => {
      const on = key === name;
      node.hidden = !on;
      node.classList.toggle("hidden", !on);
    });
  }

  function setActiveNav(section) {
    const key = section === "reader" ? "ky-pho" : section;
    els.navLinks.querySelectorAll("a[data-nav]").forEach((a) => {
      a.classList.toggle("active", a.dataset.nav === key);
    });
  }

  function closeDrawer() {
    els.nav?.classList.remove("is-open");
    els.navToggle?.setAttribute("aria-expanded", "false");
    els.navToggle?.setAttribute("aria-label", "Mở menu");
  }

  function parseHash() {
    const raw = (location.hash || "#/ky-pho").replace(/^#/, "");
    const [path, query = ""] = raw.split("?", 2);
    const parts = path.split("/").filter(Boolean);
    const filters = new URLSearchParams(query);
    let page = 1;
    const marker = parts.indexOf("trang");
    if (marker >= 0) {
      page = Math.max(1, Number(parts[marker + 1]) || 1);
      parts.splice(marker, 2);
    }
    return {
      section: parts[0] || "ky-pho",
      book: parts[1] || "",
      chapter: parts[2] || "",
      page,
      tail: parts.slice(3),
      event: filters.get("event") || "",
      round: filters.get("round") || "",
      date: filters.get("date") || "",
    };
  }

  function withPage(path, page) {
    return page > 1 ? `${path}/trang/${page}` : path;
  }

  function publicMenuNode(item, depth = 0) {
    const label = String(item.label || "");
    const href = String(item.href || "#");
    const children = Array.isArray(item.children) ? item.children : [];
    const clickable = item.is_clickable !== false;
    const route = menuRoute(href);
    const external = /^https:\/\//i.test(href);
    const linkAttributes = `${route ? ` data-nav="${escapeHtml(route)}"` : ""}${external ? ' target="_blank" rel="noopener noreferrer"' : ""}`;

    if (!children.length) {
      return clickable
        ? `<a href="${escapeHtml(href)}"${linkAttributes}>${escapeHtml(label)}</a>`
        : `<span class="nav-holder-label" aria-disabled="true">${escapeHtml(label)}</span>`;
    }

    const arrow = depth === 0 ? "▾" : "▸";
    const rowLabel = clickable
      ? `<a href="${escapeHtml(href)}"${linkAttributes}><span class="nav-label">${escapeHtml(label)}</span></a>`
      : `<button type="button" class="nav-holder nav-holder-toggle" aria-label="Mở submenu ${escapeHtml(label)}" aria-expanded="false"><span class="nav-label">${escapeHtml(label)}</span><span class="nav-chevron" aria-hidden="true">${arrow}</span></button>`;
    return `<div class="nav-item has-children" data-menu-depth="${depth}">
      <div class="nav-row">${rowLabel}
        ${clickable ? `<button type="button" class="nav-expand" aria-label="Mở submenu ${escapeHtml(label)}" aria-expanded="false"><span class="nav-chevron" aria-hidden="true">${arrow}</span></button>` : ""}
      </div>
      <div class="nav-sub">${children.map((child) => publicMenuNode(child, depth + 1)).join("")}</div>
    </div>`;
  }

  function menuRoute(href) {
    return String(href || "").startsWith("#/") ? href.slice(2).split(/[/?#]/, 1)[0] : "";
  }

  async function loadMainMenu() {
    try {
      const response = await fetch("/api/menu/main");
      if (!response.ok) throw new Error(`Main menu request failed: ${response.status}`);
      const data = await response.json();
      const items = Array.isArray(data.items) ? data.items : [];
      els.mainMenu.innerHTML = items.map((item) => publicMenuNode(item, 0)).join("");
      setActiveNav(parseHash().section);
    } catch (error) {
      console.error("Unable to load public navigation.", error);
      els.mainMenu.replaceChildren();
    }
  }

  async function loadOpeningTree() {
    if (openingTreeLoaded) return true;
    try {
      const res = await fetch("/api/openings/tree");
      if (!res.ok) throw new Error("Cannot load opening tree");
      const data = await res.json();
      openingTree = Array.isArray(data.categories) ? data.categories : [];
      openingTreeLoaded = true;
      return true;
    } catch (error) {
      console.error("Unable to load opening navigation.", error);
      return false;
    }
  }

  function openingUrl(category, subCategory = "", code = "") {
    const parts = ["#/khai-cuoc", category.slug];
    if (subCategory) parts.push(subCategory.slug);
    if (code) parts.push("ecco", code);
    return parts.join("/");
  }

  function openingCount(count) {
    return `<small class="opening-count">${Number(count) || 0}</small>`;
  }

  function renderOpeningTree() {
    if (!els.openingTree) return;
    els.openingTree.innerHTML = openingTree.map((category) => {
      const href = openingUrl(category);
      const children = category.sub_categories.length
        ? `<button type="button" class="opening-tree-toggle" aria-label="Mở nhánh ${escapeHtml(category.name)}" aria-expanded="false">⌄</button>`
        : "";
      const subs = category.sub_categories.map((sub) =>
        `<a class="opening-tree-sub" href="${openingUrl(category, sub)}">
          <span>${escapeHtml(sub.name)}</span>${openingCount(sub.games_count)}
        </a>`
      ).join("");
      return `<article class="opening-tree-card">
        <div class="opening-tree-head">
          <a href="${href}" class="opening-tree-category">
            <strong>${escapeHtml(category.name)}</strong>${openingCount(category.games_count)}
          </a>
          ${children}
        </div>
        ${subs ? `<div class="opening-tree-subs">${subs}</div>` : ""}
      </article>`;
    }).join("");
  }

  async function showOpenings() {
    openingState.category = "";
    openingState.categorySlug = "";
    openingState.subCategory = "";
    openingState.subCategorySlug = "";
    openingState.code = "";
    window.XiangqiViewer?.resetViewerState();
    showView("openings");
    setActiveNav("khai-cuoc");
    if (!await loadOpeningTree()) {
      els.openingTree.innerHTML = `<p class="muted">Không kết nối được API khai cuộc.</p>`;
      return;
    }
    renderOpeningTree();
  }

  function openingCategory(slug) {
    return openingTree.find((item) => item.slug === slug);
  }

  function showOpeningMatches(category, subCategory, code, page) {
    const subCategoryName = subCategory?.name || "";
    const scopeChanged = openingState.category !== category.name
      || openingState.subCategory !== subCategoryName;
    if (scopeChanged) {
      matchState.q = "";
      matchState.result = "";
      if (els.matchSearch) els.matchSearch.value = "";
    }
    openingState.category = category.name;
    openingState.categorySlug = category.slug;
    openingState.subCategory = subCategoryName;
    openingState.subCategorySlug = subCategory?.slug || "";
    openingState.code = code;
    matchState.page = page || 1;
    window.XiangqiViewer?.resetViewerState();
    showView("matches");
    setActiveNav("khai-cuoc");
    loadMatches();
  }

  async function loadCatalog() {
    const res = await fetch("/api/ky-pho");
    if (!res.ok) throw new Error("Cannot load catalog");
    const data = await res.json();
    books = data.books || [];
  }

  function renderShelf(list = books) {
    if (els.bookPage) els.bookPage.hidden = true;
    if (els.bookGrid) els.bookGrid.hidden = false;
    els.shelf?.classList.remove("is-book-detail");
    if (!list.length) {
      els.bookGrid.innerHTML = '<p class="muted">Chưa có bộ kỳ phổ trong thư viện.</p>';
      return;
    }
    els.bookGrid.innerHTML = list
      .map(
        (b) => `<button class="book-card" data-slug="${escapeHtml(b.slug)}">
          <h3>${escapeHtml(b.title)}</h3>
          <p>${escapeHtml(b.description || b.chapterCount + " chương")}</p>
        </button>`
      )
      .join("");
    els.bookGrid.querySelectorAll(".book-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const book = list.find((x) => x.slug === btn.dataset.slug);
        if (book) location.hash = `#/ky-pho/sach/${encodeURIComponent(book.slug)}`;
      });
    });
  }

  function findLibraryPath(categories, bookSlug, chapterSlug = "", gameSlug = "", parents = []) {
    for (const category of categories) {
      const categoryPath = [...parents, category];
      for (const book of category.books || []) {
        if (book.slug === bookSlug) {
          const chapter = book.chapters.find((item) => item.slug === chapterSlug);
          const game = chapter?.games.find((item) => item.slug === gameSlug);
          return { categories: categoryPath, book, chapter, game };
        }
      }
      const nested = findLibraryPath(category.children || [], bookSlug, chapterSlug, gameSlug, categoryPath);
      if (nested) return nested;
    }
    return null;
  }

  async function loadLibraryTree() {
    if (libraryTreeLoaded) return;
    const response = await fetch("/api/ky-pho/tree");
    if (!response.ok) throw new Error(`Không tải được cây thư viện (HTTP ${response.status}).`);
    const payload = await response.json();
    libraryTree = Array.isArray(payload.categories) ? payload.categories : [];
    libraryTreeLoaded = true;
  }

  function libraryNodeMatches(node, query) {
    if (!query || normalizeSearchText(node.title).includes(query)) return true;
    if ((node.books || []).some((book) => libraryNodeMatches(book, query))) return true;
    if ((node.chapters || []).some((chapter) => libraryNodeMatches(chapter, query))) return true;
    if ((node.games || []).some((game, index) => normalizeSearchText(game.title).includes(query) || String(index + 1).includes(query))) return true;
    return (node.children || []).some((child) => libraryNodeMatches(child, query));
  }

  function renderLibraryGame(game, book, chapter, active) {
    const href = `#/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}/games/${encodeURIComponent(game.slug)}`;
    return `<a class="library-game${active ? " is-active" : ""}" role="treeitem" aria-current="${active ? "page" : "false"}" href="${href}" data-library-game="${escapeHtml(game.slug)}">
      <span>${escapeHtml(game.title)}</span><small>${Number(game.total_main_moves) || 0} nước</small>
    </a>`;
  }

  function libraryNodeIsOpen(key, active, query, defaultOpen = false) {
    if (query) return true;
    if (libraryCollapsed.has(key)) return false;
    return libraryExpanded.has(key) || active || defaultOpen;
  }

  function renderLibraryChapter(chapter, book, activePath, query) {
    const chapterMatches = normalizeSearchText(chapter.title).includes(query);
    const matchingGames = chapter.games.map((game, index) => ({ game, index })).filter(({ game, index }) => (
      !query || chapterMatches || normalizeSearchText(game.title).includes(query) || String(index + 1).includes(query)
    ));
    if (query && !chapterMatches && !matchingGames.length) return "";
    const key = `chapter:${chapter.id}`;
    const isActive = currentBookSlug === book.slug && currentChapterSlug === chapter.slug;
    const isDefault = currentBookSlug === book.slug && !currentChapterSlug && book.chapters[0]?.id === chapter.id;
    const open = libraryNodeIsOpen(key, isActive, query, isDefault);
    const chapterHref = `#/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`;
    const games = matchingGames.map(({ game }) => renderLibraryGame(
      game, book, chapter, currentBookSlug === book.slug && currentChapterSlug === chapter.slug && currentGameSlug === game.slug,
    )).join("");
    return `<div class="library-node library-chapter${isActive ? " is-active-path" : ""}${open ? " is-open" : ""}" role="group">
      <div class="library-node-row">
        <button class="library-tree-toggle" type="button" data-tree-toggle="${key}" aria-label="${open ? "Thu gọn" : "Mở"} chương ${escapeHtml(chapter.title)}" aria-expanded="${open}">${chapter.games.length ? (open ? "▾" : "▸") : "·"}</button>
        <a class="library-node-link" role="treeitem" href="${chapterHref}"><span>${escapeHtml(chapter.title)}</span><small>${chapter.games.length}</small></a>
      </div>
      ${open && games ? `<div class="library-node-children">${games}</div>` : ""}
    </div>`;
  }

  function renderLibraryBook(book, activePath, query) {
    if (!libraryNodeMatches(book, query)) return "";
    const key = `book:${book.id}`;
    const isActive = currentBookSlug === book.slug;
    const open = libraryNodeIsOpen(key, isActive, query);
    const href = `#/ky-pho/sach/${encodeURIComponent(book.slug)}`;
    const chapters = book.chapters.map((chapter) => renderLibraryChapter(chapter, book, activePath, query)).join("");
    return `<div class="library-node library-book${isActive ? " is-active-path" : ""}${open ? " is-open" : ""}" role="group">
      <div class="library-node-row">
        <button class="library-tree-toggle" type="button" data-tree-toggle="${key}" aria-label="${open ? "Thu gọn" : "Mở"} sách ${escapeHtml(book.title)}" aria-expanded="${open}">${book.chapters.length ? (open ? "▾" : "▸") : "·"}</button>
        <a class="library-node-link" role="treeitem" href="${href}"><span>${escapeHtml(book.title)}</span><small>${book.game_count || 0}</small></a>
      </div>
      ${open && chapters ? `<div class="library-node-children">${chapters}</div>` : ""}
    </div>`;
  }

  function renderLibraryCategory(category, activePath, query) {
    if (!libraryNodeMatches(category, query)) return "";
    const key = `category:${category.id}`;
    const isActive = activePath.some((item) => item.id === category.id);
    const entries = [
      ...(category.children || []).map((item) => ({ ...item, entryType: "category" })),
      ...(category.books || []).map((item) => ({ ...item, entryType: "book" })),
    ].sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title));
    const open = libraryNodeIsOpen(key, isActive, query);
    const children = entries.map((item) => item.entryType === "category"
      ? renderLibraryCategory(item, activePath, query)
      : renderLibraryBook(item, activePath, query)).join("");
    return `<div class="library-node library-category${isActive ? " is-active-path" : ""}${open ? " is-open" : ""}" role="group">
      <div class="library-node-row">
        <button class="library-tree-toggle" type="button" data-tree-toggle="${key}" aria-label="${open ? "Thu gọn" : "Mở"} danh mục ${escapeHtml(category.title)}" aria-expanded="${open}">${entries.length ? (open ? "▾" : "▸") : "·"}</button>
        <a class="library-node-link" role="treeitem" href="#/ky-pho/muc/${encodeURIComponent(category.slug)}"><span>${escapeHtml(category.title)}</span><small>${category.game_count || 0}</small></a>
      </div>
      ${open && children ? `<div class="library-node-children">${children}</div>` : ""}
    </div>`;
  }

  function renderLibraryBreadcrumb(path) {
    if (!els.readerBreadcrumb && !els.libraryDrawerBreadcrumb) return;
    if (!path?.book || !path.chapter) {
      if (els.readerBreadcrumb) els.readerBreadcrumb.innerHTML = "";
      if (els.libraryDrawerBreadcrumb) els.libraryDrawerBreadcrumb.innerHTML = "";
      return;
    }
    const items = [{
      title: "Tủ sách",
      href: "#/ky-pho",
      kind: "shelf",
    }, ...path.categories.map((category) => ({
      title: category.title,
      href: `#/ky-pho/muc/${encodeURIComponent(category.slug)}`,
      kind: "category",
    }))];
    items.push({
      title: path.book.title,
      href: `#/ky-pho/sach/${encodeURIComponent(path.book.slug)}`,
      kind: "book",
    });
    items.push({
      title: path.chapter.title,
      href: `#/ky-pho/${encodeURIComponent(path.book.slug)}/${encodeURIComponent(path.chapter.slug)}`,
      kind: "chapter",
    });
    const markup = items.map((item, index) =>
      `${index ? `<span class="reader-crumb-separator reader-crumb-separator-${item.kind}" aria-hidden="true">›</span>` : ""}${item.href
        ? `<a class="reader-crumb reader-crumb-${item.kind}" href="${item.href}"${item.mobileHref ? ` data-mobile-href="${item.mobileHref}"` : ""}>${escapeHtml(item.title)}</a>`
        : `<strong class="reader-crumb reader-crumb-${item.kind}" aria-current="page">${escapeHtml(item.title)}</strong>`}`
    ).join("");
    if (els.readerBreadcrumb) els.readerBreadcrumb.innerHTML = markup;
    if (els.libraryDrawerBreadcrumb) els.libraryDrawerBreadcrumb.innerHTML = markup;
  }

  function renderLibraryTree() {
    if (!els.libraryTree) return;
    if (libraryTreeError) {
      els.libraryTree.innerHTML = `<p class="library-tree-empty">${escapeHtml(libraryTreeError)}</p>`;
      return;
    }
    const query = normalizeSearchText(els.gameSearch?.value || "").trim();
    const path = findLibraryPath(libraryTree, currentBookSlug, currentChapterSlug, currentGameSlug);
    const activePath = path?.categories || [];
    const html = libraryTree.map((category) => renderLibraryCategory(category, activePath, query)).join("");
    els.libraryTree.innerHTML = html || `<p class="library-tree-empty">${query ? "Không tìm thấy mục phù hợp." : "Thư viện chưa có bài học."}</p>`;
    renderLibraryBreadcrumb(path);
    const active = els.libraryTree.querySelector(".library-game.is-active");
    active?.scrollIntoView({ block: "nearest" });
  }

  function expandLibraryPath(bookSlug, chapterSlug = "") {
    const path = findLibraryPath(libraryTree, bookSlug, chapterSlug);
    if (!path?.book) return;
    path.categories.forEach((category) => {
      const key = `category:${category.id}`;
      libraryExpanded.add(key);
      libraryCollapsed.delete(key);
    });
    const bookKey = `book:${path.book.id}`;
    libraryExpanded.add(bookKey);
    libraryCollapsed.delete(bookKey);
    if (path.chapter) {
      const chapterKey = `chapter:${path.chapter.id}`;
      libraryExpanded.add(chapterKey);
      libraryCollapsed.delete(chapterKey);
    }
  }

  function getLastBookGame(bookSlug) {
    try {
      const value = localStorage.getItem(`chesspress:last-book-game:${bookSlug}`);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      console.warn("Unable to read the last viewed book game.", error);
      return null;
    }
  }

  function rememberBookGame(bookSlug, chapterSlug, game) {
    if (!bookSlug || !chapterSlug || !game?.slug) return;
    try {
      localStorage.setItem(`chesspress:last-book-game:${bookSlug}`, JSON.stringify({
        chapterSlug,
        gameSlug: game.slug,
        title: game.title || "",
      }));
    } catch (error) {
      console.warn("Unable to save the last viewed book game.", error);
    }
  }

  function bookGameHref(book, chapter, game) {
    return `#/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}/games/${encodeURIComponent(game.slug)}`;
  }

  function renderBookPage(bookSlug) {
    const path = findLibraryPath(libraryTree, bookSlug);
    const book = path?.book;
    if (!book || !els.bookPage) {
      if (els.bookChapterActions) els.bookChapterActions.hidden = true;
      els.shelfBody.textContent = `Không tìm thấy sách kỳ phổ với mã "${bookSlug}".`;
      return;
    }

    if (els.bookChapterActions) els.bookChapterActions.hidden = (book.chapters || []).length < 2;
    const query = normalizeSearchText(els.bookPageSearch?.value || "").trim();
    const lastGame = getLastBookGame(book.slug);
    const games = book.chapters.flatMap((chapter) => (chapter.games || []).map((game) => ({ chapter, game })));
    const continueGame = games.find(({ game }) => game.slug === lastGame?.gameSlug);
    const previousOpen = renderedBookPageSlug === book.slug
      ? new Set(Array.from(els.bookChapterList.querySelectorAll(".book-page-chapter[open]"), (item) => item.dataset.chapterSlug))
      : null;
    const savedOpen = bookPageExpanded.get(book.slug) || previousOpen;
    currentBookSlug = book.slug;
    currentChapterSlug = continueGame?.chapter.slug || "";
    currentGameSlug = continueGame?.game.slug || "";
    els.shelf?.classList.add("is-book-detail");
    els.bookGrid.hidden = true;
    els.bookPage.hidden = false;
    els.shelfTitle.textContent = book.title;
    els.shelfBody.textContent = book.description || `${book.chapters.length} chương`;
    els.bookPageBreadcrumb.innerHTML = [
      `<a class="reader-crumb reader-crumb-shelf" href="#/ky-pho">Tủ sách</a>`,
      ...path.categories.map((category) => `<span class="reader-crumb-separator" aria-hidden="true">›</span><a class="reader-crumb reader-crumb-category" href="#/ky-pho/muc/${encodeURIComponent(category.slug)}">${escapeHtml(category.title)}</a>`),
      `<span class="reader-crumb-separator" aria-hidden="true">›</span><strong class="reader-crumb reader-crumb-book" aria-current="page">${escapeHtml(book.title)}</strong>`,
    ].join("");

    if (continueGame) {
      els.bookContinue.hidden = false;
      els.bookContinue.href = bookGameHref(book, continueGame.chapter, continueGame.game);
      els.bookContinue.textContent = `Học tiếp: ${continueGame.game.title}`;
      els.bookContinue.dataset.bookGame = "true";
    } else {
      els.bookContinue.hidden = true;
      els.bookContinue.removeAttribute("href");
      delete els.bookContinue.dataset.bookGame;
    }

    const defaultChapterSlug = continueGame?.chapter.slug || book.chapters[0]?.slug;
    const chapters = book.chapters.map((chapter) => {
      const chapterGames = chapter.games || [];
      const chapterMatches = !query || normalizeSearchText(chapter.title).includes(query);
      const matchingGames = chapterGames.map((game, index) => ({ game, index })).filter(({ game, index }) => (
        !query || chapterMatches || normalizeSearchText(game.title).includes(query) || String(index + 1).includes(query)
      ));
      if (query && !chapterMatches && !matchingGames.length) return "";
      const expanded = Boolean(query || (savedOpen
        ? savedOpen.has(chapter.slug)
        : chapter.slug === defaultChapterSlug));
      const rows = matchingGames.map(({ game, index }) => `<a class="book-page-game${game.slug === continueGame?.game.slug ? " is-active" : ""}" id="book-game-${escapeHtml(game.slug)}" data-book-game="true" href="${bookGameHref(book, chapter, game)}"><span>${escapeHtml(game.title)}</span><small>Ván ${index + 1}</small></a>`).join("");
      return `<details class="book-page-chapter" data-chapter-slug="${escapeHtml(chapter.slug)}"${expanded ? " open" : ""}><summary><span>${escapeHtml(chapter.title)}</span><small>${chapterGames.length} ván</small></summary><div class="book-page-games">${rows || `<p class="muted">Chương này chưa có ván phù hợp.</p>`}</div></details>`;
    }).join("");
    els.bookChapterList.innerHTML = chapters || `<p class="muted">${query ? "Không tìm thấy chương hoặc ván phù hợp." : "Sách chưa có chương."}</p>`;
    renderedBookPageSlug = book.slug;

    if (continueGame && !query) {
      requestAnimationFrame(() => document.getElementById(`book-game-${continueGame.game.slug}`)?.scrollIntoView({ block: "nearest" }));
    }
  }

  async function openBook(bookSlug) {
    showView("shelf");
    setActiveNav("ky-pho");
    try {
      if (!books.length) await loadCatalog();
      await loadLibraryTree();
      renderBookPage(bookSlug);
    } catch (error) {
      els.bookPage.hidden = false;
      els.bookGrid.hidden = true;
      if (els.bookChapterActions) els.bookChapterActions.hidden = true;
      els.shelf?.classList.add("is-book-detail");
      els.shelfTitle.textContent = "Không tải được mục lục sách";
      els.shelfBody.textContent = error.message || String(error);
    }
  }

  function navigateBookGame(href) {
    const match = /^#\/ky-pho\/([^/?#]+)\/([^/?#]+)\/games\/([^/?#]+)$/.exec(href);
    if (!match) return;
    const bookSlug = decodeURIComponent(match[1]);
    const navigate = () => {
      const current = parseHash();
      const state = history.state && typeof history.state === "object" ? { ...history.state } : {};
      if (current.section === "ky-pho" && current.book === "sach" && current.chapter === bookSlug) {
        history.pushState({ ...state, chessBookNavigation: bookSlug }, "", href);
      } else if (current.section === "ky-pho" && current.book === bookSlug && state.chessBookNavigation === bookSlug) {
        history.replaceState(state, "", href);
      } else if (current.section === "ky-pho" && current.book === bookSlug && current.chapter) {
        history.replaceState(state, "", href);
      } else {
        location.hash = href;
        return;
      }
      route();
    };
    if (els.reader?.classList.contains("is-library-drawer-open") && window.XiangqiViewer?.closeLibraryDrawerForNavigation) {
      window.XiangqiViewer.closeLibraryDrawerForNavigation(navigate);
    } else {
      navigate();
    }
  }

  const bookNavigationDesktopQuery = window.matchMedia("(min-width: 901px)");

  function placeBookGameNavigation() {
    const navigation = document.getElementById("bookGameNavigation");
    const target = document.querySelector(bookNavigationDesktopQuery.matches
      ? ".reader-board-header"
      : "#boardMobileToolbar");
    if (navigation && target && navigation.parentElement !== target) target.append(navigation);
  }

  bookNavigationDesktopQuery.addEventListener("change", placeBookGameNavigation);

  function renderBookGameNavigation(book, gameSlug) {
    const navigation = document.getElementById("bookGameNavigation");
    if (!navigation) return;
    placeBookGameNavigation();
    const games = book.chapters.flatMap((chapter) => (chapter.games || []).map((game) => ({ chapter, game })));
    const index = games.findIndex(({ game }) => game.slug === gameSlug);
    if (index < 0) {
      navigation.hidden = true;
      return;
    }
    const previous = games[index - 1];
    const next = games[index + 1];
    navigation.hidden = false;
    const gameIndex = navigation.querySelector("[data-book-game-index]");
    gameIndex.textContent = `Ván ${index + 1}/${games.length} ▾`;
    gameIndex.setAttribute("aria-label", `Mở mục lục, ván ${index + 1} trên ${games.length}`);
    gameIndex.onclick = () => window.XiangqiViewer?.openLibraryContents();
    const previousButton = navigation.querySelector("[data-book-game-prev]");
    const nextButton = navigation.querySelector("[data-book-game-next]");
    previousButton.disabled = !previous;
    nextButton.disabled = !next;
    previousButton.onclick = () => previous && navigateBookGame(bookGameHref(book, previous.chapter, previous.game));
    nextButton.onclick = () => next && navigateBookGame(bookGameHref(book, next.chapter, next.game));
  }

  async function fetchAndShowGame(bookSlug, chapterSlug, index) {
    const token = ++loadToken;
    const meta = window.XiangqiViewer?.gameAt(index);
    if (!meta?.slug) {
      showReaderError("Không tìm thấy ván cờ trong chương này.");
      return false;
    }
    try {
      const res = await fetch(
        `/api/ky-pho/${encodeURIComponent(bookSlug)}/${encodeURIComponent(chapterSlug)}/games/${encodeURIComponent(meta.slug)}`
      );
      if (!res.ok) throw new Error(`API trả về HTTP ${res.status}`);
      const payload = await res.json();
      const raw = payload?.data?.DhtmlXQ?.[0];
      if (!raw) throw new Error("Dữ liệu nước đi không tồn tại hoặc không đúng định dạng.");
      if (token !== loadToken) return false;
      window.XiangqiViewer?.installGame(index, raw);
      clearReaderError();
      return true;
    } catch (error) {
      if (token === loadToken) {
        showReaderError(`Không tải được ván cờ: ${error.message || error}`);
      }
      return false;
    }
  }

  function showReaderError(message) {
    const alert = document.getElementById("readerError");
    if (!alert) return;
    alert.textContent = message;
    alert.hidden = false;
  }

  function clearReaderError() {
    const alert = document.getElementById("readerError");
    if (!alert) return;
    alert.textContent = "";
    alert.hidden = true;
  }

  async function openChapter(bookSlug, chapterSlug, gameSlug = "") {
    clearReaderError();
    libraryTreeError = "";
    if (!books.length) {
      try {
        await loadCatalog();
      } catch (error) {
        showView("reader");
        showReaderError(`Không tải được danh mục kỳ phổ: ${error.message || error}`);
        return;
      }
    }
    const book = books.find((b) => b.slug === bookSlug);
    if (!book) {
      showView("reader");
      showReaderError(`Không tìm thấy sách kỳ phổ với mã "${bookSlug}".`);
      return;
    }
    const chapter = book.chapters.find((c) => c.slug === chapterSlug);
    if (!chapter) {
      showView("reader");
      showReaderError(`Không tìm thấy chương "${chapterSlug}" trong sách "${book.title}".`);
      return;
    }

    const chapterHash = `#/ky-pho/${book.slug}/${chapter.slug}`;
    const targetHash = gameSlug ? `${chapterHash}/games/${gameSlug}` : chapterHash;
    if (location.hash !== targetHash) {
      history.replaceState(history.state, "", targetHash);
    }

    currentBookSlug = book.slug;
    currentChapterSlug = chapter.slug;
    currentGameSlug = gameSlug;
    els.topicTitle.textContent = book.title;
    showView("reader");
    setActiveNav("ky-pho");
    try {
      await loadLibraryTree();
      renderLibraryTree();
    } catch (error) {
      libraryTreeError = `Không tải được cây thư viện: ${error.message || error}`;
      if (els.libraryTree) els.libraryTree.innerHTML = `<p class="library-tree-empty">${escapeHtml(libraryTreeError)}</p>`;
      showReaderError(libraryTreeError);
    }

    try {
      const res = await fetch(
        `/api/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`
      );
      if (!res.ok) throw new Error(`Không tải được chương (HTTP ${res.status}).`);
      const meta = await res.json();
      window.XiangqiViewer?.setSelectGameHandler((index) => {
        fetchAndShowGame(book.slug, chapter.slug, index);
      });
      window.XiangqiViewer?.setChapterMeta(meta);
      if (!Array.isArray(meta.games) || !meta.games.length) {
        showReaderError("Chương này hiện chưa có ván cờ.");
        return;
      }
      const selectedIndex = gameSlug
        ? meta.games.findIndex((game) => game.slug === gameSlug)
        : 0;
      if (selectedIndex < 0) {
        showReaderError(`Không tìm thấy ván "${gameSlug}" trong chương này.`);
        return;
      }
      currentGameSlug = meta.games[selectedIndex]?.slug || "";
      rememberBookGame(book.slug, chapter.slug, meta.games[selectedIndex]);
      const bookPath = findLibraryPath(libraryTree, book.slug);
      if (bookPath?.book) renderBookGameNavigation(bookPath.book, currentGameSlug);
      renderLibraryTree();
      const gameLoaded = await fetchAndShowGame(book.slug, chapter.slug, selectedIndex);
      if (libraryTreeError && gameLoaded) showReaderError(libraryTreeError);
    } catch (error) {
      showReaderError(error.message || `Không tải được chương "${chapter.title}".`);
    }
  }

  function openPlaceholder(section) {
    const info = PLACEHOLDERS[section];
    if (!info) {
      location.hash = "#/ky-pho";
      return;
    }
    window.XiangqiViewer?.resetViewerState();
    els.placeholderTitle.textContent = info.title;
    els.placeholderBody.textContent = info.body;
    if (els.placeholderBack) els.placeholderBack.hidden = true;
    showView("placeholder");
    setActiveNav(section);
  }

  function showUpdating(name) {
    window.XiangqiViewer?.resetViewerState();
    els.placeholderTitle.textContent = name || "Kỳ phổ";
    els.placeholderBody.textContent = "Chuyên mục đang được cập nhật...";
    if (els.placeholderBack) els.placeholderBack.hidden = false;
    showView("placeholder");
    setActiveNav("ky-pho");
  }

  async function openCategory(slug) {
    let data = null;
    try {
      const res = await fetch(`/api/ky-pho/categories/${encodeURIComponent(slug)}`);
      if (res.ok) data = await res.json();
    } catch (_err) {
      data = null;
    }
    if (!data) {
      showUpdating("Kỳ phổ");
      return;
    }
    const list = data.books || [];
    if (!list.length) {
      showUpdating(data.name);
      return;
    }
    if (els.shelfTitle) els.shelfTitle.textContent = data.name;
    if (els.shelfBody) els.shelfBody.textContent = "Chọn một bộ sách trong chuyên mục này.";
    window.XiangqiViewer?.resetViewerState();
    renderShelf(list);
    showView("shelf");
    setActiveNav("ky-pho");
  }

  function showLibraryShelf() {
    if (els.shelfTitle) els.shelfTitle.textContent = "Kỳ phổ";
    if (els.shelfBody) {
      els.shelfBody.textContent = "Chọn một bộ sách. Mục lục chương được nạp tự động từ thư viện.";
    }
    window.XiangqiViewer?.resetViewerState();
    renderShelf(books);
    showView("shelf");
    setActiveNav("ky-pho");
  }

  const RESULT_TEXT = { red_win: "1 - 0", black_win: "0 - 1", draw: "½ - ½", unknown: "*" };

  function syncMatchChips() {
    document.querySelectorAll(".match-chips .chip").forEach((chip) => {
      const on = chip.dataset.sort
        ? chip.dataset.sort === matchState.sort
        : chip.dataset.result === matchState.result && matchState.result !== "";
      chip.classList.toggle("is-on", on);
    });
    if (els.matchSort) els.matchSort.value = matchState.sort;
  }

  function pickNickname(value) {
    const parts = String(value || "").split(",").map((part) => part.trim()).filter(Boolean);
    if (!parts.length) return "";
    return parts[Math.floor(Math.random() * parts.length)];
  }

  function openingLabel(opening) {
    if (!opening) return "";
    const name = window.matchMedia("(max-width: 900px)").matches
      ? cleanVietnameseLabel(opening.name || "")
      : opening.name || opening.name_cn || "";
    return String(name).replace(/^[A-Z]\d+\s*[·\-–:]\s*/iu, "").trim();
  }

  function cleanVietnameseLabel(value) {
    return String(value || "")
      .replace(/[\u3400-\u9fff]/gu, "")
      .replace(/\s*[（(]\s*[）)]/gu, "")
      .replace(/^\s*(?:[|/·｜]|[-–—])\s*/u, "")
      .replace(/\s*(?:[|/·｜]|[-–—])\s*$/gu, "")
      .replace(/\s{2,}/gu, " ")
      .trim();
  }

  function openingHtml(opening) {
    const label = openingLabel(opening);
    if (!label) return "";
    const code = String(opening.ecco_code || "").toUpperCase();
    if (!/^[A-Z]\d{2}$/.test(code)) return `<span>${escapeHtml(label)}</span>`;
    return `<a class="opening-link" href="#/van-co/khai-cuoc/${code}" onclick="event.stopPropagation()">${escapeHtml(label)}</a>`;
  }

  function entityLink(href, className, title, html) {
    return `<a class="${className} entity-link" href="${href}" title="${escapeHtml(title || "")}" onclick="event.stopPropagation()">${html}</a>`;
  }

  function playerHtml(name, nickname, pinyin, slug) {
    const nick = nickname
      ? `<i class="player-nick">“${escapeHtml(nickname)}”</i>`
      : "";
    const body = `${nick}${escapeHtml(name || "")}`;
    if (/^[a-z0-9]{8}$/.test(slug || "")) {
      return entityLink(`#/ky-thu/${slug}`, "pname", pinyin, body);
    }
    return `<span class="pname" title="${escapeHtml(pinyin || "")}">${body}</span>`;
  }

  function setMatchReturn(hash) {
    returnHash = hash || "#/van-co";
    const back = document.getElementById("matchBack");
    if (!back) return;
    back.href = returnHash;
    if (returnHash.startsWith("#/giai-dau")) back.textContent = "← Giải đấu";
    else if (returnHash.startsWith("#/ky-thu")) back.textContent = "← Kỳ thủ";
    else if (returnHash.startsWith("#/khai-cuoc")) back.textContent = "← Khai cuộc";
    else back.textContent = "← Ván cờ";
  }

  function renderMatchCards(items, container) {
    const host = container || els.matchList;
    if (!items.length) {
      host.innerHTML = `<p class="muted">Không có ván phù hợp.</p>`;
      return;
    }
    const mobile = window.matchMedia("(max-width: 900px)").matches;
    host.innerHTML = items.map((item) => {
      const opening = openingHtml(item.opening);
      const heat = Number(item.excitement) >= 3
        ? `<span class="heat-badge">🔥 ${Number(item.excitement).toFixed(1)}</span>`
        : "";
      const eventName = mobile ? cleanVietnameseLabel(item.event_name) : item.event_name || "";
      const event = !eventName ? "" : /^[a-z0-9]{8}$/.test(item.event_slug || "")
        ? entityLink(`#/giai-dau/${item.event_slug}`, "event-link", "", escapeHtml(eventName))
        : escapeHtml(eventName);
      const sub = [event, escapeHtml(item.round_name || ""), escapeHtml(item.played_date_text || "")]
        .filter(Boolean)
        .join(" · ");
      const open = parseHash().section === "van-co" && parseHash().book === item.slug;
      const red = playerHtml(item.red_player || "Đỏ", pickNickname(item.red_player_nickname), item.red_player_pinyin, item.red_player_slug);
      const black = playerHtml(item.black_player || "Đen", pickNickname(item.black_player_nickname), item.black_player_pinyin, item.black_player_slug);
      return `<article class="match-card${open ? " is-open" : ""}" data-slug="${escapeHtml(item.slug)}" tabindex="0">
        <div class="match-line">
          <strong class="red">${red}</strong>
          <span class="result-badge">${RESULT_TEXT[item.result] || "—"}</span>
          <strong class="black">${black}</strong>
        </div>
        <p class="match-sub">${sub || escapeHtml(item.title || "")}</p>
        <p class="match-meta">${opening || "<span>Khai cuộc</span>"}<span>${item.moves_count} nước</span>${heat}</p>
      </article>`;
    }).join("");
  }

  function renderOpeningCodeChips() {
    const host = els.openingCodeChips;
    if (!host) return;
    if (parseHash().section !== "khai-cuoc" || !openingState.category) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    const category = openingCategory(openingState.categorySlug);
    const subCategory = category?.sub_categories.find(
      (item) => item.slug === openingState.subCategorySlug
    );
    const codes = subCategory
      ? subCategory.ecco_codes
      : category?.sub_categories.length
        ? category.sub_categories.flatMap((item) => item.ecco_codes)
        : category?.ecco_codes || [];
    const popular = [...codes]
      .sort((a, b) => b.games_count - a.games_count || a.ecco_code.localeCompare(b.ecco_code))
      .slice(0, 12);
    if (openingState.code && !popular.some((item) => item.ecco_code === openingState.code)) {
      const selected = codes.find((item) => item.ecco_code === openingState.code);
      if (selected) popular.push(selected);
    }
    host.hidden = !popular.length;
    host.innerHTML = popular.length
      ? [
          `<span class="opening-chip-label">Mã ECCO</span>`,
          `<button type="button" class="chip${openingState.code ? "" : " is-on"}" data-opening-code="">Tất cả</button>`,
          ...popular.map((item) =>
            `<button type="button" class="chip${openingState.code === item.ecco_code ? " is-on" : ""}" data-opening-code="${escapeHtml(item.ecco_code)}">${escapeHtml(item.ecco_code)}${openingCount(item.games_count)}</button>`
          ),
        ].join("")
      : "";
  }

  async function loadMatches() {
    const token = ++loadToken;
    const openingMode = parseHash().section === "khai-cuoc" && Boolean(openingState.category);
    const params = new URLSearchParams({
      page: String(matchState.page),
      limit: String(matchState.limit),
      sort: matchState.sort,
    });
    if (matchState.q) params.set("q", matchState.q);
    if (matchState.result) params.set("result", matchState.result);
    if (/^[a-z0-9]{8}$/.test(matchState.event)) params.set("event", matchState.event);
    if (matchState.round) params.set("round", matchState.round);
    else if (matchState.date) params.set("date", matchState.date);
    if (openingMode) {
      params.set("opening_category", openingState.category);
      if (openingState.subCategory) params.set("opening_sub_category", openingState.subCategory);
      if (openingState.code) params.set("ecco", openingState.code);
    } else if (matchState.ecco) {
      params.set("ecco", matchState.ecco);
    }
    syncMatchChips();
    let data = { items: [], total: 0, page: 1, limit: matchState.limit };
    try {
      const res = await fetch(`/api/matches?${params}`);
      if (res.ok) data = await res.json();
    } catch (_err) {
      if (token !== loadToken) return;
      els.matchList.innerHTML = `<p class="muted">Không kết nối được API.</p>`;
      return;
    }
    if (token !== loadToken) return;
    matchState.total = Number(data.total) || 0;
    matchState.limit = Number(data.limit) || matchState.limit;
    if (els.matchTitle) {
      if (openingMode) {
        const path = [openingState.category, openingState.subCategory].filter(Boolean).join(" → ");
        els.matchTitle.textContent = `Khai cuộc: ${path} · ${matchState.total} ván`;
      } else {
        els.matchTitle.textContent = "Ván cờ";
      }
    }
    renderOpeningCodeChips();
    renderMatchCards(data.items || []);
    const pages = Math.max(1, Math.ceil(matchState.total / matchState.limit));
    if (els.matchPage) els.matchPage.textContent = `${data.page || matchState.page} / ${pages}`;
    if (els.matchPrev) els.matchPrev.disabled = matchState.page <= 1;
    if (els.matchNext) els.matchNext.disabled = matchState.page >= pages;
    if (els.matchEcco) {
      const sample = (data.items || []).find((item) => item.opening && item.opening.ecco_code === matchState.ecco);
      els.matchEcco.hidden = openingMode || !matchState.ecco;
      if (els.matchEccoLabel) {
        const label = openingLabel(sample && sample.opening) || matchState.ecco;
        els.matchEccoLabel.textContent = matchState.ecco ? `Đang lọc khai cuộc: ${label}` : "";
      }
    }
    if (els.matchRound) {
      els.matchRound.hidden = !matchState.event || (!matchState.round && !matchState.date);
      if (els.matchRoundLabel) {
        els.matchRoundLabel.textContent = matchState.round
          ? `Đang lọc các ván cùng vòng: ${matchState.round}`
          : `Đang lọc các ván cùng ngày: ${matchState.date}`;
      }
    }
  }

  function showMatchList() {
    window.XiangqiViewer?.resetViewerState();
    showView("matches");
    setActiveNav("van-co");
    if (els.matchSearch && els.matchSearch.value !== matchState.q) els.matchSearch.value = matchState.q;
    loadMatches();
  }

  function pagerText(page, total, limit) {
    const pages = Math.max(1, Math.ceil((total || 0) / (limit || 20)));
    return { pages, label: `${page} / ${pages}` };
  }

  function renderCatalogPager(label, prev, next, page, total, limit) {
    const info = pagerText(page, total, limit);
    if (label) label.textContent = info.label;
    if (prev) prev.disabled = page <= 1;
    if (next) next.disabled = page >= info.pages;
  }

  async function loadEvents() {
    const token = ++loadToken;
    const params = new URLSearchParams({
      page: String(eventState.page),
      limit: String(eventState.limit),
      sort: eventState.sort,
    });
    if (eventState.q) params.set("q", eventState.q);
    let data = { items: [], total: 0, page: 1 };
    try {
      const res = await fetch(`/api/events?${params}`);
      if (res.ok) data = await res.json();
    } catch (_err) {
      if (token !== loadToken) return;
      els.eventList.innerHTML = `<p class="muted">Không kết nối được API.</p>`;
      return;
    }
    if (token !== loadToken) return;
    eventState.total = Number(data.total) || 0;
    els.eventList.innerHTML = (data.items || []).length
      ? data.items.map((item) => `<a class="catalog-card" href="#/giai-dau/${escapeHtml(item.slug)}">
          <strong>${escapeHtml(item.name || "")}</strong>
          <small>${escapeHtml(item.latest_date || "Chưa có ngày")}</small>
          <span>${item.games_count} ván</span>
        </a>`).join("")
      : `<p class="muted">Không có giải đấu phù hợp.</p>`;
    renderCatalogPager(els.eventPage, els.eventPrev, els.eventNext, data.page || eventState.page, eventState.total, eventState.limit);
  }

  async function loadScopedMatches() {
    const token = ++loadToken;
    const params = new URLSearchParams({
      page: String(scopeState.page),
      limit: String(scopeState.limit),
      sort: "newest",
    });
    params.set(scopeState.kind, scopeState.slug);
    const host = scopeState.kind === "event" ? els.eventMatchList : els.playerMatchList;
    const pageLabel = scopeState.kind === "event" ? els.eventMatchPage : els.playerMatchPage;
    const prev = scopeState.kind === "event" ? els.eventMatchPrev : els.playerMatchPrev;
    const next = scopeState.kind === "event" ? els.eventMatchNext : els.playerMatchNext;
    let data = { items: [], total: 0, page: 1 };
    try {
      const res = await fetch(`/api/matches?${params}`);
      if (!res.ok) throw new Error("missing");
      data = await res.json();
    } catch (_err) {
      if (token !== loadToken) return;
      host.innerHTML = `<p class="muted">Không kết nối được API.</p>`;
      return;
    }
    if (token !== loadToken) return;
    scopeState.total = Number(data.total) || 0;
    renderMatchCards(data.items || [], host);
    renderCatalogPager(pageLabel, prev, next, data.page || scopeState.page, scopeState.total, scopeState.limit);
  }

  async function openEvent(slug, page) {
    if (!/^[a-z0-9]{8}$/.test(slug)) {
      openPlaceholder("giai-dau");
      return;
    }
    showView("events");
    setActiveNav("giai-dau");
    els.eventListPane.hidden = true;
    els.eventDetailPane.hidden = false;
    scopeState.slug = slug;
    scopeState.kind = "event";
    scopeState.page = page || 1;
    const res = await fetch(`/api/events/${slug}`);
    if (!res.ok) {
      els.eventTitle.textContent = "Không tìm thấy giải đấu";
      els.eventStats.textContent = "";
      els.eventMatchList.innerHTML = "";
      return;
    }
    const event = await res.json();
    els.eventTitle.textContent = event.name || "Giải đấu";
    const dates = [event.first_date, event.latest_date].filter(Boolean);
    const span = dates[0] && dates[1] && dates[0] !== dates[1] ? `${dates[0]} – ${dates[1]}` : (dates[0] || "");
    els.eventStats.textContent = [span, `${event.games_count} ván`].filter(Boolean).join(" · ");
    await loadScopedMatches();
  }

  function showEvents(page) {
    eventState.page = page || 1;
    showView("events");
    setActiveNav("giai-dau");
    els.eventListPane.hidden = false;
    els.eventDetailPane.hidden = true;
    if (els.eventSearch && els.eventSearch.value !== eventState.q) els.eventSearch.value = eventState.q;
    if (els.eventSort) els.eventSort.value = eventState.sort;
    loadEvents();
  }

  async function loadPlayers() {
    const token = ++loadToken;
    const params = new URLSearchParams({
      page: String(playerState.page),
      limit: String(playerState.limit),
      sort: playerState.sort,
    });
    if (playerState.q) params.set("q", playerState.q);
    let data = { items: [], total: 0, page: 1 };
    try {
      const res = await fetch(`/api/players?${params}`);
      if (res.ok) data = await res.json();
    } catch (_err) {
      if (token !== loadToken) return;
      els.playerList.innerHTML = `<p class="muted">Không kết nối được API.</p>`;
      return;
    }
    if (token !== loadToken) return;
    playerState.total = Number(data.total) || 0;
    els.playerList.innerHTML = (data.items || []).length
      ? data.items.map((item) => {
          const nick = pickNickname(item.nickname);
          return `<a class="catalog-card" href="#/ky-thu/${escapeHtml(item.slug)}">
            <strong>${nick ? `<i class="player-nick">“${escapeHtml(nick)}”</i> ` : ""}${escapeHtml(item.name || "")}</strong>
            <small>${escapeHtml(item.pinyin || "")}</small>
            <span>${item.wins} thắng · ${item.draws} hòa · ${item.losses} bại · ${item.games_count} ván</span>
          </a>`;
        }).join("")
      : `<p class="muted">Không có kỳ thủ phù hợp.</p>`;
    renderCatalogPager(els.playerPage, els.playerPrev, els.playerNext, data.page || playerState.page, playerState.total, playerState.limit);
  }

  async function openPlayer(slug, page) {
    if (!/^[a-z0-9]{8}$/.test(slug)) {
      openPlaceholder("ky-thu");
      return;
    }
    showView("players");
    setActiveNav("ky-thu");
    els.playerListPane.hidden = true;
    els.playerDetailPane.hidden = false;
    scopeState.slug = slug;
    scopeState.kind = "player";
    scopeState.page = page || 1;
    const res = await fetch(`/api/players/${slug}`);
    if (!res.ok) {
      els.playerTitle.textContent = "Không tìm thấy kỳ thủ";
      els.playerPinyin.textContent = "";
      els.playerNicks.textContent = "";
      els.playerStats.textContent = "";
      els.playerMatchList.innerHTML = "";
      return;
    }
    const player = await res.json();
    els.playerTitle.textContent = player.name || "Kỳ thủ";
    els.playerPinyin.textContent = player.pinyin || "";
    const nicks = String(player.nickname || "").split(",").map((part) => part.trim()).filter(Boolean);
    els.playerNicks.innerHTML = nicks.map((nick) => `<i>“${escapeHtml(nick)}”</i>`).join(" ");
    els.playerStats.textContent = `${player.wins} thắng · ${player.draws} hòa · ${player.losses} bại · ${player.games_count} ván`;
    await loadScopedMatches();
  }

  function showPlayers(page) {
    playerState.page = page || 1;
    showView("players");
    setActiveNav("ky-thu");
    els.playerListPane.hidden = false;
    els.playerDetailPane.hidden = true;
    if (els.playerSearch && els.playerSearch.value !== playerState.q) els.playerSearch.value = playerState.q;
    loadPlayers();
  }

  async function openMatch(key) {
    const token = ++loadToken;
    setActiveNav("van-co");
    showView("reader");
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(key)}`);
      if (!res.ok) throw new Error("missing");
      const payload = await res.json();
      if (token !== loadToken) return;
      const raw = payload?.data?.DhtmlXQ?.[0];
      if (!raw) throw new Error("empty");
      window.XiangqiViewer?.installMatch({ raw, match: payload.game });
    } catch (_err) {
      if (token !== loadToken) return;
      showMatchList();
    }
  }

  async function route() {
    const { section, book, chapter, page, tail, event, round, date } = parseHash();
    closeDrawer();
    if (section === "van-co" && !/^[a-z0-9]{8}$/.test(book)) {
      matchState.event = event;
      matchState.round = round;
      matchState.date = date;
    }
    if (section !== "khai-cuoc") {
      openingState.category = "";
      openingState.categorySlug = "";
      openingState.subCategory = "";
      openingState.subCategorySlug = "";
      openingState.code = "";
    }
    if (!books.length && section === "ky-pho") {
      try {
        await loadCatalog();
      } catch (err) {
        els.bookGrid.innerHTML = `<p class="muted">Không kết nối được API. Chạy FastAPI rồi mở lại trang.<br>${escapeHtml(err)}</p>`;
      }
    }

    if (section === "van-co") {
      if (book === "khai-cuoc" && /^[A-Za-z]\d{2}$/.test(chapter)) {
        matchState.ecco = chapter.toUpperCase();
        matchState.page = page;
        returnHash = "#/van-co";
        showMatchList();
        return;
      }
      if (book && /^[a-z0-9]{8}$/.test(book)) {
        setMatchReturn(returnHash);
        await openMatch(book);
      } else {
        matchState.ecco = "";
        matchState.page = page;
        returnHash = "#/van-co";
        setMatchReturn(returnHash);
        showMatchList();
      }
      return;
    }

    if (section === "giai-dau") {
      if (/^[a-z0-9]{8}$/.test(book)) await openEvent(book, page);
      else showEvents(page);
      return;
    }

    if (section === "ky-thu") {
      if (/^[a-z0-9]{8}$/.test(book)) await openPlayer(book, page);
      else showPlayers(page);
      return;
    }

    if (section === "khai-cuoc") {
      if (!await loadOpeningTree()) {
        await showOpenings();
        return;
      }
      if (!book) {
        openingState.category = "";
        await showOpenings();
        return;
      }
      const category = openingCategory(book);
      if (!category) {
        await showOpenings();
        return;
      }
      const subCategory = category.sub_categories.find((item) => item.slug === chapter) || null;
      const tail = parseHash().tail;
      const code = chapter === "ecco"
        ? tail[0] || ""
        : tail[0] === "ecco" ? tail[1] || "" : "";
      showOpeningMatches(category, subCategory, code, page);
      return;
    }

    if (section !== "ky-pho") {
      openPlaceholder(section);
      return;
    }

    if (!book) {
      showLibraryShelf();
      return;
    }

    if (book === "sach") {
      await openBook(chapter);
      return;
    }

    if (book === "muc") {
      await openCategory(chapter);
      return;
    }

    await openChapter(book, chapter, tail[0] === "games" ? tail[1] : "");
  }

  els.navToggle?.addEventListener("click", () => {
    const open = !els.nav.classList.contains("is-open");
    els.nav.classList.toggle("is-open", open);
    els.navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    els.navToggle.setAttribute("aria-label", open ? "Đóng menu" : "Mở menu");
  });

  els.libraryTree?.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-tree-toggle]");
    if (toggle) {
      const key = toggle.dataset.treeToggle;
      if (toggle.getAttribute("aria-expanded") === "true") {
        libraryExpanded.delete(key);
        libraryCollapsed.add(key);
      } else {
        libraryExpanded.add(key);
        libraryCollapsed.delete(key);
      }
      renderLibraryTree();
      return;
    }
    const gameLink = event.target.closest("a[data-library-game]");
    if (!gameLink) return;
    event.preventDefault();
    navigateBookGame(gameLink.getAttribute("href"));
  });
  els.bookPage?.addEventListener("click", (event) => {
    const action = event.target.closest("[data-book-chapters-action]")?.dataset.bookChaptersAction;
    if (action) {
      const chapters = Array.from(els.bookChapterList.querySelectorAll(".book-page-chapter"));
      const open = action === "open";
      chapters.forEach((chapter) => { chapter.open = open; });
      bookPageExpanded.set(renderedBookPageSlug, new Set(
        chapters.filter((chapter) => chapter.open).map((chapter) => chapter.dataset.chapterSlug),
      ));
      return;
    }
    const link = event.target.closest("a[data-book-game]");
    if (!link) return;
    event.preventDefault();
    navigateBookGame(link.getAttribute("href"));
  });
  els.bookChapterList?.addEventListener("toggle", () => {
    if (!renderedBookPageSlug) return;
    bookPageExpanded.set(renderedBookPageSlug, new Set(
      Array.from(els.bookChapterList.querySelectorAll(".book-page-chapter[open]"), (chapter) => chapter.dataset.chapterSlug),
    ));
  }, true);
  els.bookPageSearch?.addEventListener("input", () => renderBookPage(parseHash().chapter));
  els.gameSearch?.addEventListener("input", renderLibraryTree);
  [els.readerBreadcrumb, els.libraryDrawerBreadcrumb].forEach((breadcrumb) => breadcrumb?.addEventListener("click", (event) => {
    const chapter = event.target.closest(".reader-crumb-chapter");
    const book = event.target.closest(".reader-crumb-book");
    if ((!chapter && !book) || !els.reader?.classList.contains("is-book-viewer")) return;
    event.preventDefault();
    expandLibraryPath(currentBookSlug, chapter ? currentChapterSlug : "");
    renderLibraryTree();
    window.XiangqiViewer?.openLibraryContents();
  }));
  els.librarySidebarToggle?.addEventListener("click", () => {
    if (els.reader?.classList.contains("is-book-viewer")) return;
    const sidebar = els.librarySidebarToggle.closest(".sidebar");
    const collapsed = sidebar.classList.toggle("tree-collapsed");
    els.librarySidebarToggle.textContent = collapsed ? "Mở cây thư viện" : "Đóng cây thư viện";
    els.librarySidebarToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  });

  const closeNavigationDropdowns = (dismissOpenItems = false) => {
    const openItems = Array.from(els.nav?.querySelectorAll(".nav-item.is-open") || []);
    openItems.forEach((item) => {
      item.classList.remove("is-open");
      if (dismissOpenItems) item.classList.add("nav-dropdown-dismissed");
    });
    els.nav?.querySelectorAll(".nav-expand, .nav-holder-toggle").forEach((toggle) => {
      toggle.setAttribute("aria-expanded", "false");
    });
  };
  els.nav?.addEventListener("click", (ev) => {
    const expand = ev.target.closest(".nav-expand, .nav-holder-toggle");
    if (expand) {
      ev.preventDefault();
      ev.stopPropagation();
      const item = expand.closest(".nav-item");
      const open = item.classList.contains("nav-dropdown-dismissed")
        || !item.classList.contains("is-open");
      item.classList.toggle("is-open", open);
      item.classList.toggle("nav-dropdown-dismissed", !open);
      item.querySelectorAll(":scope > .nav-row .nav-expand, :scope > .nav-row .nav-holder-toggle").forEach((toggle) => {
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
      if (!open) {
        item.querySelectorAll(".nav-item.is-open").forEach((child) => child.classList.remove("is-open"));
        item.querySelectorAll(".nav-sub .nav-expand, .nav-sub .nav-holder-toggle").forEach((toggle) => {
          toggle.setAttribute("aria-expanded", "false");
        });
      }
      return;
    }
    const link = ev.target.closest("a");
    if (link) {
      if (link.closest(".nav-item")) {
        closeNavigationDropdowns(true);
        document.activeElement?.blur();
      }
      closeDrawer();
    }
  });
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || target.closest(".nav-toggle") || target.closest(".nav-item.is-open")) return;
    closeNavigationDropdowns();
  });
  els.nav?.addEventListener("pointerout", (ev) => {
    const dropdown = ev.target.closest(".nav-item.nav-dropdown-dismissed");
    if (dropdown && !dropdown.contains(ev.relatedTarget)) {
      dropdown.classList.remove("nav-dropdown-dismissed");
    }
  });
  els.nav?.addEventListener("pointerover", (ev) => {
    if (!window.matchMedia("(min-width: 961px)").matches) return;
    const item = ev.target.closest(".nav-sub .nav-item.has-children");
    if (!item || item.contains(ev.relatedTarget)) return;
    item.classList.remove("opens-left");
    const panel = item.querySelector(":scope > .nav-sub");
    const itemRect = item.getBoundingClientRect();
    const panelWidth = panel?.getBoundingClientRect().width || 260;
    item.classList.toggle("opens-left", itemRect.right + panelWidth > window.innerWidth - 12);
  });

  els.matchSearch?.addEventListener("input", () => {
    window.clearTimeout(matchTimer);
    matchTimer = window.setTimeout(() => {
      matchState.q = els.matchSearch.value.trim();
      matchState.page = 1;
      syncMatchHash();
    }, 250);
  });
  els.matchSort?.addEventListener("change", () => {
    matchState.sort = els.matchSort.value || "newest";
    matchState.page = 1;
    syncMatchHash();
  });
  els.openingTree?.addEventListener("click", (ev) => {
    const toggle = ev.target.closest(".opening-tree-toggle");
    if (!toggle) return;
    const card = toggle.closest(".opening-tree-card");
    const open = card.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  });
  els.openingCodeChips?.addEventListener("click", (ev) => {
    const chip = ev.target.closest("[data-opening-code]");
    if (!chip || !openingState.category) return;
    openingState.code = chip.dataset.openingCode || "";
    matchState.page = 1;
    syncOpeningHash();
  });
  document.querySelector(".match-chips")?.addEventListener("click", (ev) => {
    const chip = ev.target.closest(".chip");
    if (!chip) return;
    if (chip.dataset.sort) {
      matchState.sort = chip.dataset.sort;
    } else if (chip.dataset.result) {
      matchState.result = matchState.result === chip.dataset.result ? "" : chip.dataset.result;
    }
    matchState.page = 1;
    syncMatchHash();
  });
  document.addEventListener("click", (ev) => {
    const card = ev.target.closest(".match-card");
    if (!card || ev.target.closest("a")) return;
    const slug = card.dataset.slug || "";
    if (!/^[a-z0-9]{8}$/.test(slug)) return;
    const here = parseHash();
    if (here.section === "van-co" && here.book === "khai-cuoc") returnHash = location.hash;
    else if (here.section === "khai-cuoc" && here.book) returnHash = location.hash;
    else if ((here.section === "giai-dau" || here.section === "ky-thu") && here.book) returnHash = location.hash;
    else returnHash = "#/van-co";
    location.hash = `#/van-co/${slug}`;
  });
  els.eventSearch?.addEventListener("input", () => {
    window.clearTimeout(catalogTimer);
    catalogTimer = window.setTimeout(() => {
      eventState.q = els.eventSearch.value.trim();
      eventState.page = 1;
      if (parseHash().section === "giai-dau" && !parseHash().book) loadEvents();
    }, 250);
  });
  els.eventSort?.addEventListener("change", () => {
    eventState.sort = els.eventSort.value || "newest";
    eventState.page = 1;
    loadEvents();
  });
  els.eventPrev?.addEventListener("click", () => {
    if (eventState.page <= 1) return;
    location.hash = withPage("#/giai-dau", eventState.page - 1);
  });
  els.eventNext?.addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(eventState.total / eventState.limit));
    if (eventState.page >= pages) return;
    location.hash = withPage("#/giai-dau", eventState.page + 1);
  });
  function stepScope(delta) {
    const pages = Math.max(1, Math.ceil(scopeState.total / scopeState.limit));
    const next = scopeState.page + delta;
    if (next < 1 || next > pages) return;
    const base = scopeState.kind === "event"
      ? `#/giai-dau/${scopeState.slug}`
      : `#/ky-thu/${scopeState.slug}`;
    location.hash = withPage(base, next);
  }
  els.eventMatchPrev?.addEventListener("click", () => stepScope(-1));
  els.eventMatchNext?.addEventListener("click", () => stepScope(1));
  els.playerSearch?.addEventListener("input", () => {
    window.clearTimeout(catalogTimer);
    catalogTimer = window.setTimeout(() => {
      playerState.q = els.playerSearch.value.trim();
      playerState.page = 1;
      if (parseHash().section === "ky-thu" && !parseHash().book) loadPlayers();
    }, 250);
  });
  els.playerPrev?.addEventListener("click", () => {
    if (playerState.page <= 1) return;
    location.hash = withPage("#/ky-thu", playerState.page - 1);
  });
  els.playerNext?.addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(playerState.total / playerState.limit));
    if (playerState.page >= pages) return;
    location.hash = withPage("#/ky-thu", playerState.page + 1);
  });
  els.playerMatchPrev?.addEventListener("click", () => stepScope(-1));
  els.playerMatchNext?.addEventListener("click", () => stepScope(1));
  els.matchEccoClear?.addEventListener("click", () => {
    matchState.ecco = "";
    matchState.page = 1;
    location.hash = "#/van-co";
  });
  els.matchRoundClear?.addEventListener("click", () => {
    matchState.event = "";
    matchState.round = "";
    matchState.date = "";
    matchState.page = 1;
    syncMatchHash();
  });
  function openingRouteBase() {
    const parts = ["#/khai-cuoc", openingState.categorySlug];
    if (openingState.subCategorySlug) parts.push(openingState.subCategorySlug);
    if (openingState.code) parts.push("ecco", openingState.code);
    return parts.join("/");
  }
  function syncOpeningHash() {
    const target = withPage(openingRouteBase(), matchState.page);
    if (location.hash === target) loadMatches();
    else location.hash = target;
  }
  function syncMatchHash() {
    const here = parseHash();
    if (here.section === "khai-cuoc" && openingState.category) {
      syncOpeningHash();
      return;
    }
    if (here.section !== "van-co" || /^[a-z0-9]{8}$/.test(here.book)) return;
    const target = matchListHash(matchState.page);
    if (location.hash === target) loadMatches();
    else location.hash = target;
  }
  function matchListHash(page) {
    const base = matchState.ecco ? `#/van-co/khai-cuoc/${matchState.ecco}` : "#/van-co";
    const path = withPage(base, page);
    if (!/^[a-z0-9]{8}$/.test(matchState.event) || (!matchState.round && !matchState.date)) return path;
    const filters = new URLSearchParams({ event: matchState.event });
    if (matchState.round) filters.set("round", matchState.round);
    else filters.set("date", matchState.date);
    return `${path}?${filters.toString()}`;
  }
  function openMatchPage(page) {
    if (openingState.category && parseHash().section === "khai-cuoc") {
      location.hash = withPage(openingRouteBase(), page);
      return;
    }
    location.hash = matchListHash(page);
  }
  els.matchPrev?.addEventListener("click", () => {
    if (matchState.page <= 1) return;
    openMatchPage(matchState.page - 1);
  });
  els.matchNext?.addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(matchState.total / matchState.limit));
    if (matchState.page >= pages) return;
    openMatchPage(matchState.page + 1);
  });

  window.addEventListener("hashchange", route);
  loadMainMenu();
  loadOpeningTree();
  if (!location.hash) location.hash = "#/ky-pho";
  else route();
})();
