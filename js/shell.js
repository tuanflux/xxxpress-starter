(() => {
  "use strict";

  const PLACEHOLDERS = {
    "ky-thu": {
      title: "Kỳ thủ",
      body: "Khung sẵn sàng. Hồ sơ kỳ thủ sẽ được lấy từ cơ sở dữ liệu.",
    },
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
    reader: document.getElementById("view-reader"),
    matches: document.getElementById("view-matches"),
    matchList: document.getElementById("matchList"),
    matchSearch: document.getElementById("matchSearch"),
    matchSort: document.getElementById("matchSort"),
    matchPage: document.getElementById("matchPage"),
    matchPrev: document.getElementById("matchPrev"),
    matchNext: document.getElementById("matchNext"),
    chapterList: document.getElementById("chapterList"),
    topicTitle: document.getElementById("topicTitle"),
    navLinks: document.querySelectorAll(".nav-links a"),
    nav: document.querySelector(".site-nav"),
    navToggle: document.getElementById("navToggle"),
    kyPhoMenu: document.getElementById("kyPhoMenu"),
  };

  /** @type {{slug:string,title:string,description:string,chapters:{slug:string,title:string}[]}[]} */
  let books = [];
  let currentBookSlug = "";
  let currentChapterSlug = "";
  let loadToken = 0;
  const matchState = { page: 1, q: "", result: "", sort: "newest", total: 0, limit: 20 };
  let matchTimer = 0;

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function showView(name) {
    const map = {
      placeholder: els.placeholder,
      shelf: els.shelf,
      reader: els.reader,
      matches: els.matches,
    };
    Object.entries(map).forEach(([key, node]) => {
      const on = key === name;
      node.hidden = !on;
      node.classList.toggle("hidden", !on);
    });
  }

  function setActiveNav(section) {
    const key = section === "reader" ? "ky-pho" : section;
    els.navLinks.forEach((a) => {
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
    const parts = raw.split("/").filter(Boolean);
    return {
      section: parts[0] || "ky-pho",
      book: parts[1] || "",
      chapter: parts[2] || "",
    };
  }

  function menuNode(item) {
    const href = item.href || `#/ky-pho/muc/${item.slug}`;
    const children = item.children || [];
    if (!children.length) {
      return `<a href="${href}">${escapeHtml(item.name)}</a>`;
    }
    return `<div class="nav-item has-children">
      <div class="nav-row">
        <a href="${href}">${escapeHtml(item.name)}</a>
        <button type="button" class="nav-expand" aria-label="Mở ${escapeHtml(item.name)}" aria-expanded="false">▸</button>
      </div>
      <div class="nav-sub">${children.map(menuNode).join("")}</div>
    </div>`;
  }

  async function loadMenu() {
    if (!els.kyPhoMenu) return;
    try {
      const res = await fetch("/api/menu/ky-pho");
      if (!res.ok) return;
      const data = await res.json();
      els.kyPhoMenu.innerHTML = (data.items || []).map(menuNode).join("");
    } catch (_err) {
      els.kyPhoMenu.innerHTML = "";
    }
  }

  async function loadCatalog() {
    const res = await fetch("/api/ky-pho");
    if (!res.ok) throw new Error("Cannot load catalog");
    const data = await res.json();
    books = data.books || [];
  }

  function renderShelf(list = books) {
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
        const first = book?.chapters?.[0];
        location.hash = first
          ? `#/ky-pho/${book.slug}/${first.slug}`
          : `#/ky-pho/${book.slug}`;
      });
    });
  }

  function renderChapters(book) {
    els.chapterList.innerHTML = (book.chapters || [])
      .map(
        (ch) => `<button class="chapter-item ${ch.slug === currentChapterSlug ? "active" : ""}" data-slug="${escapeHtml(ch.slug)}" role="listitem">${escapeHtml(ch.title)}</button>`
      )
      .join("");
    els.chapterList.querySelectorAll(".chapter-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        location.hash = `#/ky-pho/${book.slug}/${btn.dataset.slug}`;
      });
    });
  }

  async function fetchAndShowGame(bookSlug, chapterSlug, index) {
    const token = ++loadToken;
    const meta = window.XiangqiViewer?.gameAt(index);
    if (!meta?.id) return;
    const res = await fetch(
      `/api/ky-pho/${encodeURIComponent(bookSlug)}/${encodeURIComponent(chapterSlug)}/games/${meta.id}`
    );
    if (!res.ok || token !== loadToken) return;
    const payload = await res.json();
    const raw = payload?.data?.DhtmlXQ?.[0];
    if (!raw || token !== loadToken) return;
    window.XiangqiViewer?.installGame(index, raw);
  }

  async function openChapter(bookSlug, chapterSlug) {
    if (!books.length) {
      try {
        await loadCatalog();
      } catch (_err) {
        /* Catalog retry happens below if the book is still missing. */
      }
    }
    const book = books.find((b) => b.slug === bookSlug);
    if (!book) {
      location.hash = "#/ky-pho";
      return;
    }
    const chapter = book.chapters.find((c) => c.slug === chapterSlug) || book.chapters[0];
    if (!chapter) {
      location.hash = "#/ky-pho";
      return;
    }

    if (location.hash !== `#/ky-pho/${book.slug}/${chapter.slug}`) {
      history.replaceState(null, "", `#/ky-pho/${book.slug}/${chapter.slug}`);
    }

    currentBookSlug = book.slug;
    currentChapterSlug = chapter.slug;
    els.topicTitle.textContent = book.title;
    renderChapters(book);
    showView("reader");
    setActiveNav("ky-pho");

    const res = await fetch(
      `/api/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`
    );
    if (!res.ok) {
      document.getElementById("gameTitle").textContent = "Không tải được chương";
      return;
    }
    const meta = await res.json();
    window.XiangqiViewer?.setSelectGameHandler((index) => {
      fetchAndShowGame(book.slug, chapter.slug, index);
    });
    window.XiangqiViewer?.setChapterMeta(meta);
    if ((meta.games || []).length) {
      await fetchAndShowGame(book.slug, chapter.slug, 0);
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

  function renderMatchCards(items) {
    if (!items.length) {
      els.matchList.innerHTML = `<p class="muted">Không có ván phù hợp.</p>`;
      return;
    }
    els.matchList.innerHTML = items.map((item) => {
      const opening = item.opening
        ? [item.opening.ecco_code, item.opening.name || item.opening.name_cn].filter(Boolean).join(" ")
        : "";
      const heat = Number(item.excitement) >= 3
        ? `<span class="heat-badge">🔥 ${Number(item.excitement).toFixed(1)}</span>`
        : "";
      const sub = [item.event_name, item.round_name, item.played_date_text].filter(Boolean).join(" · ");
      const open = parseHash().book === item.slug;
      return `<button type="button" class="match-card${open ? " is-open" : ""}" data-slug="${escapeHtml(item.slug)}">
        <div class="match-line">
          <strong class="red">${escapeHtml(item.red_player || "Đỏ")}</strong>
          <span class="result-badge">${RESULT_TEXT[item.result] || "—"}</span>
          <strong class="black">${escapeHtml(item.black_player || "Đen")}</strong>
        </div>
        <p class="match-sub">${escapeHtml(sub || item.title || "")}</p>
        <p class="match-meta"><span>${escapeHtml(opening || "Khai cuộc")}</span><span>${item.moves_count} nước</span>${heat}</p>
      </button>`;
    }).join("");
  }

  async function loadMatches() {
    const token = ++loadToken;
    const params = new URLSearchParams({
      page: String(matchState.page),
      limit: String(matchState.limit),
      sort: matchState.sort,
    });
    if (matchState.q) params.set("q", matchState.q);
    if (matchState.result) params.set("result", matchState.result);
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
    renderMatchCards(data.items || []);
    const pages = Math.max(1, Math.ceil(matchState.total / matchState.limit));
    if (els.matchPage) els.matchPage.textContent = `${data.page || matchState.page} / ${pages}`;
    if (els.matchPrev) els.matchPrev.disabled = matchState.page <= 1;
    if (els.matchNext) els.matchNext.disabled = matchState.page >= pages;
  }

  function showMatchList() {
    window.XiangqiViewer?.resetViewerState();
    showView("matches");
    setActiveNav("van-co");
    if (els.matchSearch && els.matchSearch.value !== matchState.q) els.matchSearch.value = matchState.q;
    loadMatches();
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
    const { section, book, chapter } = parseHash();
    closeDrawer();
    if (!books.length && section === "ky-pho") {
      try {
        await loadCatalog();
      } catch (err) {
        els.bookGrid.innerHTML = `<p class="muted">Không kết nối được API. Chạy FastAPI rồi mở lại trang.<br>${escapeHtml(err)}</p>`;
      }
    }

    if (section === "van-co") {
      if (book) await openMatch(book);
      else showMatchList();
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

    if (book === "muc") {
      await openCategory(chapter);
      return;
    }

    await openChapter(book, chapter);
  }

  els.navToggle?.addEventListener("click", () => {
    const open = !els.nav.classList.contains("is-open");
    els.nav.classList.toggle("is-open", open);
    els.navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    els.navToggle.setAttribute("aria-label", open ? "Đóng menu" : "Mở menu");
  });

  els.nav?.addEventListener("click", (ev) => {
    const expand = ev.target.closest(".nav-expand");
    if (expand) {
      ev.preventDefault();
      ev.stopPropagation();
      const item = expand.closest(".nav-item");
      const open = !item.classList.contains("is-open");
      item.classList.toggle("is-open", open);
      expand.setAttribute("aria-expanded", open ? "true" : "false");
      return;
    }
    if (ev.target.closest("a")) closeDrawer();
  });

  els.matchSearch?.addEventListener("input", () => {
    window.clearTimeout(matchTimer);
    matchTimer = window.setTimeout(() => {
      matchState.q = els.matchSearch.value.trim();
      matchState.page = 1;
      if (parseHash().section === "van-co" && !parseHash().book) loadMatches();
    }, 250);
  });
  els.matchSort?.addEventListener("change", () => {
    matchState.sort = els.matchSort.value || "newest";
    matchState.page = 1;
    loadMatches();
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
    loadMatches();
  });
  els.matchList?.addEventListener("click", (ev) => {
    const card = ev.target.closest(".match-card");
    if (!card) return;
    const slug = card.dataset.slug || "";
    if (!/^[a-z0-9]{8}$/.test(slug)) return;
    location.hash = `#/van-co/${slug}`;
  });
  els.matchPrev?.addEventListener("click", () => {
    if (matchState.page <= 1) return;
    matchState.page -= 1;
    loadMatches();
  });
  els.matchNext?.addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(matchState.total / matchState.limit));
    if (matchState.page >= pages) return;
    matchState.page += 1;
    loadMatches();
  });

  window.addEventListener("hashchange", route);
  loadMenu();
  if (!location.hash) location.hash = "#/ky-pho";
  else route();
})();
