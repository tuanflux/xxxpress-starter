(() => {
  "use strict";

  const PLACEHOLDERS = {
    "van-co": {
      title: "Ván cờ",
      body: "Khung sẵn sàng. Danh sách ván thực chiến sẽ được lấy từ cơ sở dữ liệu.",
    },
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

  window.addEventListener("hashchange", route);
  loadMenu();
  if (!location.hash) location.hash = "#/ky-pho";
  else route();
})();
