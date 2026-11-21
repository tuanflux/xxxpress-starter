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
    shelf: document.getElementById("view-shelf"),
    bookGrid: document.getElementById("bookGrid"),
    reader: document.getElementById("view-reader"),
    chapterList: document.getElementById("chapterList"),
    topicTitle: document.getElementById("topicTitle"),
    navLinks: document.querySelectorAll(".nav-links a"),
  };

  /** @type {{slug:string,title:string,description:string,chapters:{slug:string,title:string}[]}[]} */
  let books = [];
  let currentBookSlug = "";
  let currentChapterSlug = "";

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

  function parseHash() {
    const raw = (location.hash || "#/ky-pho").replace(/^#/, "");
    const parts = raw.split("/").filter(Boolean);
    return {
      section: parts[0] || "ky-pho",
      book: parts[1] || "",
      chapter: parts[2] || "",
    };
  }

  async function loadCatalog() {
    const res = await fetch("/api/ky-pho");
    if (!res.ok) throw new Error("Cannot load catalog");
    const data = await res.json();
    books = data.books || [];
  }

  function renderShelf() {
    if (!books.length) {
      els.bookGrid.innerHTML = '<p class="muted">Chưa có bộ kỳ phổ trong thư viện.</p>';
      return;
    }
    els.bookGrid.innerHTML = books
      .map(
        (b) => `<button class="book-card" data-slug="${b.slug}">
          <h3>${b.title}</h3>
          <p>${b.description || b.chapterCount + " chương"}</p>
        </button>`
      )
      .join("");
    els.bookGrid.querySelectorAll(".book-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const book = books.find((x) => x.slug === btn.dataset.slug);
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
        (ch) => `<button class="chapter-item ${ch.slug === currentChapterSlug ? "active" : ""}" data-slug="${ch.slug}" role="listitem">${ch.title}</button>`
      )
      .join("");
    els.chapterList.querySelectorAll(".chapter-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        location.hash = `#/ky-pho/${book.slug}/${btn.dataset.slug}`;
      });
    });
  }

  async function openChapter(bookSlug, chapterSlug) {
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

    window.XiangqiViewer?.resetViewerState();

    const res = await fetch(`/api/ky-pho/${encodeURIComponent(book.slug)}/${encodeURIComponent(chapter.slug)}`);
    if (!res.ok) {
      document.getElementById("gameTitle").textContent = "Không tải được chương";
      return;
    }
    window.XiangqiViewer?.setDataset(await res.json());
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
    showView("placeholder");
    setActiveNav(section);
  }

  async function route() {
    const { section, book, chapter } = parseHash();
    if (!books.length) {
      try {
        await loadCatalog();
      } catch (err) {
        els.bookGrid.innerHTML = `<p class="muted">Không kết nối được API. Chạy FastAPI rồi mở lại trang.<br>${err}</p>`;
      }
    }

    if (section !== "ky-pho") {
      openPlaceholder(section);
      return;
    }

    if (!book) {
      window.XiangqiViewer?.resetViewerState();
      renderShelf();
      showView("shelf");
      setActiveNav("ky-pho");
      return;
    }

    await openChapter(book, chapter);
  }

  window.addEventListener("hashchange", route);
  if (!location.hash) location.hash = "#/ky-pho";
  else route();
})();
