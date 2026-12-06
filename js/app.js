(() => {
  "use strict";

  const PIECE_CHAR = {
    车: "車", 車: "車",
    马: "馬", 馬: "馬",
    相: "相", 象: "象",
    仕: "仕", 士: "士",
    帅: "帥", 帥: "帥", 将: "將", 將: "將",
    炮: "炮",
    兵: "兵", 卒: "卒",
  };

  const PIECE_LETTER = {
    車: "X", 馬: "M", 炮: "P", 相: "T", 象: "T",
    仕: "S", 士: "S", 帥: "Tg", 將: "Tg", 兵: "C", 卒: "C",
  };

  const MOVE_KEY = /^DhtmlXQ_move_(\d+)_(\d+)_(\d+)$/;
  const COMMENT_KEY = /^DhtmlXQ_comment(\d+)(?:_(\d+))?$/;

  const els = {
    topicTitle: document.getElementById("topicTitle"),
    gameList: document.getElementById("gameList"),
    gameSearch: document.getElementById("gameSearch"),
    fileInput: document.getElementById("fileInput"),
    board: document.getElementById("board"),
    gameTitle: document.getElementById("gameTitle"),
    gameMeta: document.getElementById("gameMeta"),
    moveCounter: document.getElementById("moveCounter"),
    commentBox: document.getElementById("commentBox"),
    commentPanel: document.getElementById("commentPanel"),
    commentPopup: document.getElementById("commentPopup"),
    variationPopup: document.getElementById("variationPopup"),
    pathBar: document.getElementById("pathBar"),
    moveList: document.getElementById("moveList"),
    btnVariation: document.getElementById("btnVariation"),
    btnComment: document.getElementById("btnComment"),
    boardTools: document.querySelector(".view-reader .board-tools"),
    btnStart: document.getElementById("btnStart"),
    btnPrev: document.getElementById("btnPrev"),
    btnNext: document.getElementById("btnNext"),
    btnEnd: document.getElementById("btnEnd"),
    matchBack: document.getElementById("matchBack"),
    reader: document.getElementById("view-reader"),
    libraryDrawerTrigger: document.getElementById("libraryDrawerTrigger"),
    librarySidebarToggle: document.getElementById("librarySidebarToggle"),
    librarySidebar: document.querySelector(".view-reader .sidebar"),
    matchViewerHeader: document.getElementById("matchViewerHeader"),
    matchBreadcrumb: document.getElementById("matchBreadcrumb"),
    matchHeading: document.getElementById("matchHeading"),
    matchSubmeta: document.getElementById("matchSubmeta"),
    matchInfo: document.getElementById("matchInfo"),
    analysisTitle: document.getElementById("analysisTitle"),
    mobileTools: document.getElementById("matchMobileTools"),
    mobileTabs: document.querySelectorAll(".mobile-view-tabs [data-view-tab]"),
    moveStrip: document.getElementById("bookMoveStrip"),
    bookCommentSlot: document.getElementById("bookMobileCommentSlot"),
    pcbOverlay: document.getElementById("bookPcbOverlay"),
    pcbClose: document.getElementById("bookPcbClose"),
    pcbFullscreen: document.getElementById("bookPcbFullscreen"),
    pcbZoomOut: document.getElementById("bookPcbZoomOut"),
    pcbZoomIn: document.getElementById("bookPcbZoomIn"),
    pcbZoomLevel: document.getElementById("bookPcbZoomLevel"),
    pcbFit: document.getElementById("bookPcbFit"),
    pcbCenter: document.getElementById("bookPcbCenter"),
    pcbExport: document.getElementById("bookPcbExport"),
    pcbScroll: document.getElementById("bookPcbScroll"),
    pcbCanvas: document.getElementById("bookPcbCanvas"),
    controls: document.querySelector(".view-reader .controls"),
    moveVariationBar: document.getElementById("moveVariationBar"),
    desktopCommentSlot: document.getElementById("desktopCommentSlot"),
    commentIndicator: document.getElementById("commentIndicator"),
    evalBar: document.getElementById("evalBar"),
    evalRed: document.getElementById("evalRed"),
    evalLabel: document.getElementById("evalLabel"),
    btnGraph: document.getElementById("btnGraph"),
    bookPlyProgress: document.getElementById("bookPlyProgress"),
    bookPlyRange: document.getElementById("bookPlyRange"),
    bookPlyLabel: document.getElementById("bookPlyLabel"),
    aiSheet: document.getElementById("aiSheet"),
    aiChart: document.getElementById("aiChart"),
    aiSparkline: document.getElementById("aiSparkline"),
    sparklineScore: document.getElementById("sparklineScore"),
    analysisEmpty: document.getElementById("analysisEmpty"),
    aiHover: document.getElementById("aiHover"),
    aiScore: document.getElementById("aiScore"),
  };
  const pcbOverlayHome = els.pcbOverlay?.parentElement;

  /** @type {object[]} */
  let games = [];
  let gameIndex = 0;
  /** @type {ReturnType<typeof compileGame> | null} */
  let compiled = null;
  let lastRendered = null;
  /** @type {{ branchId: number, ply: number }[]} */
  let stack = [];
  let branchId = 0;
  let ply = 0;
  /** @type {{id:number, parent:number, step:number, moves:object[], movelist:string}[]} */
  let forkMenu = [];
  /** Open the variation popup after the next render (history badge click). */
  let reopenVariation = false;
  /** Loads one game from the API when the sidebar item has no move list yet. */
  let selectGameHandler = null;
  /** Practical-game metadata. Null while a ky-pho book is open. */
  let matchContext = null;
  let bookContext = null;
  let aiSheetOpen = false;
  let hasGameComments = false;
  let hasGameVariations = false;
  let isBookViewer = false;
  let bookTabInitialized = false;
  let bookMoveStripOpen = false;
  let pendingOverlayAction = null;
  let overlayBackPending = false;
  let overlayReturnTab = "variation";

  const largeScreenQuery = window.matchMedia("(min-width: 901px)");
  const boardCluster = document.querySelector(".view-reader .board-cluster");
  const boardMain = document.querySelector(".view-reader .main");
  const boardHeader = document.querySelector(".view-reader .reader-board-header");
  let columnResizeObserver = null;
  function syncViewerColumnMetrics() {
    if (!boardCluster || !boardMain || !els.reader) return;
    const clusterRect = boardCluster.getBoundingClientRect();
    const mainRect = boardMain.getBoundingClientRect();
    if (!clusterRect.height || !mainRect.height) return;
    const desktopBookLayout = isBookViewer && largeScreenQuery.matches;
    const controlsRect = desktopBookLayout ? els.controls?.getBoundingClientRect() : null;
    const columnBottom = controlsRect?.height ? controlsRect.bottom : clusterRect.bottom;
    const columnRect = desktopBookLayout
      ? document.querySelector(".view-reader .match-analysis-column")?.getBoundingClientRect()
      : null;
    const height = desktopBookLayout
      ? Math.max(0, columnBottom - (columnRect?.height ? columnRect.top : clusterRect.top))
      : Math.round(clusterRect.height);
    const offset = clusterRect.top - mainRect.top;
    els.reader.style.setProperty("--viewer-column-height", `${height}px`);
    els.reader.style.setProperty(
      "--viewer-column-offset",
      `${desktopBookLayout ? offset : Math.max(0, Math.round(offset))}px`,
    );
  }

  function syncBookMobileCommentPlacement() {
    if (!els.commentPanel || !els.matchInfo || !els.bookCommentSlot) return;
    if (isBookViewer && !largeScreenQuery.matches) {
      els.bookCommentSlot.append(els.commentPanel, els.pcbOverlay);
      return;
    }
    els.matchInfo.parentElement?.insertBefore(els.commentPanel, els.matchInfo);
    pcbOverlayHome?.append(els.pcbOverlay);
  }
  if (boardCluster && window.ResizeObserver) {
    columnResizeObserver = new window.ResizeObserver(syncViewerColumnMetrics);
    columnResizeObserver.observe(boardCluster);
    if (boardHeader) columnResizeObserver.observe(boardHeader);
  }
  if (boardHeader && window.MutationObserver) {
    const boardHeaderObserver = new window.MutationObserver(() => {
      requestAnimationFrame(() => requestAnimationFrame(syncViewerColumnMetrics));
    });
    boardHeaderObserver.observe(boardHeader, { childList: true, characterData: true, subtree: true });
  }

  const FORK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="6" cy="5" r="2.2" fill="currentColor"/><circle cx="6" cy="19" r="2.2" fill="currentColor"/><circle cx="18" cy="12" r="2.2" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 7.2v9.6M6 8c5.2 0 5.2 2.2 12 4"/></svg>`;

  function parseMovelist(str) {
    return window.XiangqiBoardRenderer.parseMoves(str);
  }

  function parseBinit(binit) {
    return window.XiangqiBoardRenderer.parseBinit(binit);
  }

  function applyMove(board, move) {
    return window.XiangqiBoardRenderer.applyMove(board, move);
  }

  function extractGames(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload?.data?.DhtmlXQ) {
      return { title: payload.data.title, games: payload.data.DhtmlXQ };
    }
    if (payload?.DhtmlXQ) {
      return { title: payload.title, games: payload.DhtmlXQ };
    }
    if (payload?.DhtmlXQ_movelist || payload?.DhtmlXQ_binit) {
      return { title: payload.DhtmlXQ_title, games: [payload] };
    }
    return { title: "Xiangqi", games: [] };
  }

  function compileGame(raw) {
    const branches = { 0: parseMovelist(raw.DhtmlXQ_movelist) };
    /** @type {Record<string, {id:number, parent:number, step:number, moves:object[], movelist:string}[]>} */
    const forks = {};

    for (const [key, value] of Object.entries(raw)) {
      const m = key.match(MOVE_KEY);
      if (!m) continue;
      const parent = Number(m[1]);
      const step = Number(m[2]);
      const id = Number(m[3]);
      branches[id] = parseMovelist(value);
      const bucket = `${parent}:${step}`;
      if (!forks[bucket]) forks[bucket] = [];
      forks[bucket].push({
        id,
        parent,
        step,
        moves: branches[id],
        movelist: String(value || ""),
      });
    }

    const allForks = Object.values(forks).flat();
    const branchForks = new Map(allForks.map((fork) => [fork.id, fork]));
    for (const fork of allForks.sort((a, b) => {
      const depth = (id) => {
        let count = 0;
        while (id !== 0 && branchForks.has(id)) {
          id = branchForks.get(id).parent;
          count += 1;
        }
        return count;
      };
      return depth(a.id) - depth(b.id);
    })) {
      const parentMoves = branches[fork.parent] || [];

      const ancestry = [];
      let parentId = fork.parent;
      while (parentId !== 0 && branchForks.has(parentId)) {
        const parentFork = branchForks.get(parentId);
        ancestry.unshift(parentFork);
        parentId = parentFork.parent;
      }
      const board = parseBinit(raw.DhtmlXQ_binit);
      for (const ancestor of ancestry) {
        const ancestorMoves = branches[ancestor.parent] || [];
        for (let index = 0; index < ancestor.step - 1 && index < ancestorMoves.length; index += 1) {
          applyMove(board, ancestorMoves[index]);
        }
      }
      for (let index = 0; index < fork.step - 1 && index < parentMoves.length; index += 1) {
        applyMove(board, parentMoves[index]);
      }
      const moves = branches[fork.id] || [];
      const parentPrefix = new Set(parentMoves.slice(0, fork.step - 1).map((move) => move.raw));
      const replayedMoves = [];
      for (const candidate of moves) {
        const source = board[candidate.fromY]?.[candidate.fromX];
        if (!source && parentPrefix.has(candidate.raw)) continue;
        replayedMoves.push(candidate);
        applyMove(board, candidate);
      }
      moves.splice(0, moves.length, ...replayedMoves);
      fork.movelist = moves.map((move) => move.raw).join("");
    }

    const comments = {};
    for (const [key, value] of Object.entries(raw)) {
      const m = key.match(COMMENT_KEY);
      if (!m) continue;
      comments[key] = String(value || "");
    }

    return { raw, branches, forks, comments };
  }

  function formatComment(text) {
    return String(text || "")
      .replace(/\|\|/g, "\n")
      .replace(/<br\s*\/?>/gi, "\n");
  }

  function lookupComment(localPly, totalPly) {
    const c = compiled.comments;
    const keys = [];
    if (totalPly === 0) keys.push("DhtmlXQ_comment0");
    if (branchId === 0) keys.push(`DhtmlXQ_comment${totalPly}`);
    keys.push(
      `DhtmlXQ_comment${branchId}_${localPly}`,
      `DhtmlXQ_comment${localPly}_${branchId}`,
      `DhtmlXQ_comment${branchId}_${totalPly}`,
      `DhtmlXQ_comment${totalPly}_${branchId}`
    );
    for (const k of keys) {
      if (c[k]) return formatComment(c[k]);
    }
    return "";
  }

  function currentMoves() {
    return compiled.branches[branchId] || [];
  }

  function prefixPly() {
    return stack.reduce((sum, node) => sum + node.ply, 0);
  }

  function totalPly() {
    return prefixPly() + ply;
  }

  function replayBoard() {
    const board = parseBinit(compiled.raw.DhtmlXQ_binit);
    const last = { from: null, to: null };
    let lastMove = null;
    const replay = (move) => {
      const valid = window.XiangqiBoardRenderer.canApplyMove(board, move);
      const piece = valid ? board[move.fromY][move.fromX] : null;
      applyMove(board, move);
      lastMove = valid ? { move, color: piece.color } : null;
    };

    for (const node of stack) {
      const moves = compiled.branches[node.branchId] || [];
      for (let i = 0; i < node.ply; i++) {
        replay(moves[i]);
      }
    }

    const moves = currentMoves();
    for (let i = 0; i < ply; i++) {
      replay(moves[i]);
    }

    if (lastMove) {
      last.from = { x: lastMove.move.fromX, y: lastMove.move.fromY };
      last.to = { x: lastMove.move.toX, y: lastMove.move.toY };
      last.color = lastMove.color;
    }
    return { board, last };
  }

  function parseMoveCoords(xyxy) {
    const s = String(xyxy || "");
    if (s.length < 4) return null;
    return {
      fromX: Number(s[0]),
      fromY: Number(s[1]),
      toX: Number(s[2]),
      toY: Number(s[3]),
    };
  }

  function pieceChar(piece) {
    return PIECE_CHAR[piece?.name] || piece?.name || "?";
  }

  /**
   * File number 1–9 from the side to move.
   * Red counts right to left (x=8 is file 1). Black counts from its own right (x=0 is file 1).
   */
  function fileOf(color, x) {
    return color === "black" ? x + 1 : 9 - x;
  }

  function isForward(color, fromY, toY) {
    return color === "red" ? toY < fromY : toY > fromY;
  }

  function collectTwins(board, piece, fromX, fromY) {
    const twins = [];
    const name = pieceChar(piece);
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const cell = board[y][x];
        if (!cell || x === fromX && y === fromY) continue;
        if (cell.color === piece.color && pieceChar(cell) === name) {
          twins.push({ x, y });
        }
      }
    }
    return twins;
  }

  /**
   * DhtmlXQ coordinates to standard notation.
   * Advance `.` · Retreat `/` · Sideways `-`
   * Examples: 車8/2, 炮8-4, 馬2.3
   *
   * @param {{fromX:number,fromY:number,toX:number,toY:number}} move
   * @param {(object|null)[][]} board position BEFORE this move is played
   */
  function toXiangqiNotation(move, board) {
    const piece = board[move.fromY]?.[move.fromX];
    if (!piece) return "";

    const color = piece.color;
    const name = pieceChar(piece);
    const fromFile = fileOf(color, move.fromX);
    const toFile = fileOf(color, move.toX);
    const sameRank = move.fromY === move.toY;
    const sameFile = move.fromX === move.toX;

    let action;
    if (sameRank) action = "-";
    else action = isForward(color, move.fromY, move.toY) ? "." : "/";

    const dest = sameRank || !sameFile
      ? toFile
      : Math.abs(move.toY - move.fromY);

    const twins = collectTwins(board, piece, move.fromX, move.fromY);
    const fileTwins = twins.filter((t) => t.x === move.fromX);
    let token = `${name}${fromFile}`;
    if (fileTwins.length) {
      const other = fileTwins[0];
      const isFront = color === "red" ? move.fromY < other.y : move.fromY > other.y;
      token = `${isFront ? "前" : "後"}${name}`;
    }

    return `${token}${action}${dest}`;
  }

  /** Chinese piece names to short Latin form (X8/2, M2.3, P8-4). Coordinates stay the same. */
  function toLatinNotation(text) {
    return String(text || "").replace(/[車馬炮相象仕士帥將兵卒]/g, (ch) => PIECE_LETTER[ch] || ch);
  }

  function boardBeforeFork(fork) {
    const board = parseBinit(compiled.raw.DhtmlXQ_binit);
    const limit = Math.max(0, fork.step - 1);

    for (const node of stack) {
      const moves = compiled.branches[node.branchId] || [];
      const n = node.branchId === fork.parent ? limit : node.ply;
      for (let i = 0; i < n && i < moves.length; i++) applyMove(board, moves[i]);
      if (node.branchId === fork.parent) return board;
    }

    if (branchId === fork.parent) {
      const moves = compiled.branches[fork.parent] || [];
      for (let i = 0; i < limit && i < moves.length; i++) applyMove(board, moves[i]);
    }
    return board;
  }

  function variationNotation(fork) {
    const raw = String(fork.movelist || "").replace(/\s+/g, "").slice(0, 4);
    const move = fork.moves?.[0] || parseMoveCoords(raw);
    if (!move) return "";
    return toLatinNotation(toXiangqiNotation(move, boardBeforeFork(fork)));
  }

  /** Main-line move at the fork (first choice in the variation popup). */
  function defaultBranchNotation(fork) {
    if (!fork) return "";
    const moves = compiled.branches[fork.parent] || [];
    const move = moves[fork.step - 1];
    if (!move) return "";
    return toLatinNotation(toXiangqiNotation(move, boardBeforeFork(fork)));
  }

  function forksAt(id, atPly) {
    return compiled.forks[`${id}:${atPly}`] || [];
  }

  function hasCommentAt(id, localPly, linePly) {
    const keys = [];
    if (linePly === 0) keys.push("DhtmlXQ_comment0");
    if (id === 0) keys.push(`DhtmlXQ_comment${linePly}`);
    keys.push(
      `DhtmlXQ_comment${id}_${localPly}`,
      `DhtmlXQ_comment${localPly}_${id}`,
      `DhtmlXQ_comment${id}_${linePly}`,
      `DhtmlXQ_comment${linePly}_${id}`,
    );
    return keys.some((key) => Boolean(compiled.comments[key]));
  }

  function goStart(userInitiated = false) {
    if (userInitiated && (ply > 0 || stack.length)) window.ChessPressSoundManager?.play("begin");
    stack = [];
    branchId = 0;
    ply = 0;
    render();
  }

  function goEnd() {
    ply = currentMoves().length;
    render();
  }

  function goNext() {
    const moves = currentMoves();
    if (ply < moves.length) {
      ply += 1;
      render();
    }
  }

  function goPrev() {
    if (ply > 0) {
      ply -= 1;
      render();
      return;
    }
    if (stack.length) {
      const parent = stack.pop();
      branchId = parent.branchId;
      ply = parent.restorePly ?? parent.ply;
      render();
    }
  }

  function jumpTo(targetPly, options = {}) {
    ply = Math.max(0, Math.min(currentMoves().length, targetPly));
    render(options);
  }

  function enterVariation(fork) {
    if (stack.length) {
      const top = stack[stack.length - 1];
      if (top.branchId === fork.parent) stack.pop();
    }
    const parentPly = Math.max(0, fork.step - 1);
    stack.push({
      branchId: fork.parent,
      ply: parentPly,
      restorePly: fork.step,
    });
    branchId = fork.id;
    ply = currentMoves().length ? 1 : 0;
    render();
  }

  function restoreDefaultBranch() {
    if (!stack.length) {
      render();
      return;
    }
    const parent = stack[stack.length - 1];
    const step = parent.restorePly ?? parent.ply + 1;
    const list = forksAt(parent.branchId, step);
    if (!list.some((f) => f.id === branchId)) {
      render();
      return;
    }
    stack.pop();
    branchId = parent.branchId;
    ply = step;
    render();
  }

  function backToNode(index) {
    if (index < 0) {
      goStart();
      return;
    }
    const node = stack[index];
    stack = stack.slice(0, index);
    branchId = node.branchId;
    ply = node.ply;
    render();
  }

  function renderBoard(board, last) {
    window.XiangqiBoardRenderer.render(els.board, board, last);
  }

  function renderPath() {
    const parts = ['<button type="button" data-path="-1">Chính</button>'];
    stack.forEach((node, i) => {
      parts.push('<span class="crumb">›</span>');
      parts.push(`<button type="button" data-path="${i}">Nhánh ${node.branchId || 0}</button>`);
    });
    if (branchId !== 0) {
      parts.push('<span class="crumb">›</span>');
      parts.push(`<button type="button" class="current">Nhánh ${branchId}</button>`);
    }
    els.pathBar.innerHTML = parts.join("");
    els.pathBar.querySelectorAll("button[data-path]").forEach((btn) => {
      btn.addEventListener("click", () => backToNode(Number(btn.dataset.path)));
    });
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[ch]));
  }

  function hideVariationPopup() {
    if (els.variationPopup) els.variationPopup.hidden = true;
    els.variationPopup?.classList.remove("is-mobile-inline");
    els.mobileTools?.classList.remove("has-variation-menu");
    els.btnVariation?.setAttribute("aria-expanded", "false");
  }

  /**
   * Pin the variation menu to an anchor with viewport coordinates.
   * position:fixed keeps it outside the move list's overflow clipping.
   */
  function showVariationPopup(anchor) {
    const popup = els.variationPopup;
    if (!popup || !forkMenu.length) return;
    const origin = anchor || els.btnVariation;
    if (!origin) return;
    if ((matchContext || isBookViewer) && !largeScreenQuery.matches && els.mobileTools) {
      els.mobileTools.append(popup);
      popup.classList.add("is-mobile-inline");
      els.mobileTools.classList.add("has-variation-menu");
      popup.style.left = "";
      popup.style.top = "";
      popup.hidden = false;
      els.btnVariation?.setAttribute("aria-expanded", "true");
      return;
    }
    if (popup.parentElement !== document.body) {
      document.body.append(popup);
      popup.classList.remove("is-mobile-inline");
      popup.style.left = "";
      popup.style.top = "";
    }
    const rect = origin.getBoundingClientRect();
    popup.style.left = `${Math.round(rect.left)}px`;
    popup.style.top = `${Math.round(rect.bottom + 6)}px`;
    popup.hidden = false;
    els.btnVariation?.setAttribute("aria-expanded", "true");
    const margin = 8;
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      const above = rect.top - height - 6;
      top = above >= margin ? above : window.innerHeight - height - margin;
    }
    if (left + width > window.innerWidth - margin) left = window.innerWidth - width - margin;
    left = Math.max(margin, left);
    top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
  }

  /** Jump to the fork ply if needed, then open the same variation menu. */
  function seekFork(bid, localPly, stackIndex) {
    if (branchId === bid && ply === localPly) {
      const badge = els.moveList?.querySelector(
        `.fork-badge[data-branch="${bid}"][data-ply="${localPly}"]`
      );
      showVariationPopup(badge || els.btnVariation);
      return;
    }
    reopenVariation = true;
    if (stackIndex < 0) {
      jumpTo(localPly);
      return;
    }
    const node = stack[stackIndex];
    if (!node || node.branchId !== bid) {
      reopenVariation = false;
      return;
    }
    stack = stack.slice(0, stackIndex);
    branchId = bid;
    const moves = compiled.branches[bid] || [];
    ply = Math.max(0, Math.min(moves.length, localPly));
    render();
  }

  function closePopups() {
    hideVariationPopup();
    if (els.commentPopup) {
      els.commentPopup.hidden = true;
    }
    els.btnVariation?.setAttribute("aria-expanded", "false");
    els.btnComment?.setAttribute("aria-expanded", "false");
  }

  function setToolState(button, active) {
    if (!button) return;
    button.classList.toggle("is-active", active);
    button.disabled = !active;
    button.setAttribute("aria-disabled", active ? "false" : "true");
    if (!active) button.setAttribute("aria-expanded", "false");
  }

  /** Show the variation control only when the current ply itself has forks. */
  function renderVariations() {
    const list = forksAt(branchId, ply);
    const variationLabel = els.btnVariation?.querySelector("span");
    if (!list.length) {
      forkMenu = [];
      if (variationLabel) variationLabel.textContent = "Rẽ nhánh";
      if (els.variationPopup) {
        els.variationPopup.hidden = true;
        els.variationPopup.innerHTML = "";
      }
      setToolState(els.btnVariation, false);
      return;
    }
    forkMenu = list;
    if (variationLabel) variationLabel.textContent = `Rẽ nhánh (${list.length})`;
    const defaultLabel = defaultBranchNotation(list[0]) || variationNotation(list[0]);
    els.variationPopup.innerHTML = [
      `<button type="button" data-var="default" aria-current="true">${escapeHtml(defaultLabel)}</button>`,
      ...list.map((fork, i) => {
        const text = variationNotation(fork) || `Nhánh ${fork.id}`;
        return `<button type="button" data-var="${i}">${escapeHtml(text)}</button>`;
      }),
    ].join("");
    setToolState(els.btnVariation, true);
  }

  function collectFullLine() {
    const board = parseBinit(compiled.raw.DhtmlXQ_binit);
    const full = [];
    stack.forEach((node, stackIndex) => {
      const moves = compiled.branches[node.branchId] || [];
      for (let i = 0; i < node.ply; i++) {
        const local = i + 1;
        full.push({
          move: moves[i],
          bid: node.branchId,
          jumpable: false,
          local,
          stackIndex,
          hasFork: forksAt(node.branchId, local).length > 0,
          hasComment: hasCommentAt(node.branchId, local, full.length + 1),
          notation: window.XiangqiBoardRenderer.canApplyMove(board, moves[i])
            ? toXiangqiNotation(moves[i], board)
            : "Nước không hợp lệ",
          color: board[moves[i].fromY]?.[moves[i].fromX]?.color || (full.length % 2 ? "black" : "red"),
        });
        applyMove(board, moves[i]);
      }
    });
    currentMoves().forEach((move, i) => {
      const local = i + 1;
      full.push({
        move,
        bid: branchId,
        jumpable: true,
        local,
        stackIndex: -1,
        hasFork: forksAt(branchId, local).length > 0,
        hasComment: hasCommentAt(branchId, local, full.length + 1),
        notation: window.XiangqiBoardRenderer.canApplyMove(board, move)
          ? toXiangqiNotation(move, board)
          : "Nước không hợp lệ",
        color: board[move.fromY]?.[move.fromX]?.color || (full.length % 2 ? "black" : "red"),
      });
      applyMove(board, move);
    });
    return full;
  }

  function renderMoveList() {
    const full = collectFullLine();
    const tacticalMoves = window.ChessPressMoveTacticalClassifier?.classifyMoves(activeAnalysis()) || [];
    const rows = [];

    for (let i = 0; i < full.length; i += 2) {
      const turn = i / 2 + 1;
      const left = full[i];
      const right = full[i + 1];
      const leftBtn = moveButton(left, i, tacticalMoves);
      const rightBtn = right ? moveButton(right, i + 1, tacticalMoves) : `<span class="mv"></span>`;
      rows.push(`<div class="ply-row"><span class="n">${turn}.</span>${leftBtn}${rightBtn}</div>`);
    }

    const header = matchContext
      ? '<div class="move-head mobile-only-move-head"><span>STT</span><span>Đỏ</span><span>Đen</span></div>'
      : "";
    els.moveList.innerHTML = `${header}${full.length
      ? rows.join("")
      : `<p class="mv" style="padding:8px;color:var(--muted)">Chưa có nước đi</p>`}`;

    requestAnimationFrame(revealCurrentMove);
  }

  function renderBookMoveStrip() {
    const strip = els.moveStrip;
    const counter = els.moveCounter;
    if (!strip || !counter) return;
    const mobileBook = isBookViewer && !largeScreenQuery.matches;
    els.reader?.classList.toggle("is-book-move-strip-open", mobileBook && bookMoveStripOpen);
    if (!mobileBook) {
      strip.hidden = true;
      counter.removeAttribute("role");
      counter.removeAttribute("tabindex");
      counter.removeAttribute("aria-expanded");
      counter.removeAttribute("aria-controls");
      counter.classList.remove("is-move-strip-toggle");
      return;
    }
    counter.setAttribute("role", "button");
    counter.setAttribute("tabindex", "0");
    counter.setAttribute("aria-label", "Bật hoặc tắt thanh trượt và danh sách nước đi");
    counter.setAttribute("aria-controls", "bookPlyProgress bookMoveStrip");
    counter.setAttribute("aria-expanded", String(bookMoveStripOpen));
    counter.classList.add("is-move-strip-toggle");
    strip.hidden = !bookMoveStripOpen;
    if (!bookMoveStripOpen || !compiled) return;

    const board = boardBeforeBranchMove(branchId, 1);
    strip.innerHTML = currentMoves().map((move, index) => {
      const movePly = index + 1;
      const color = board[move.fromY]?.[move.fromX]?.color || (movePly % 2 ? "red" : "black");
      const notation = pcbMoveNotation(move, board, "·");
      applyMove(board, move);
      const turn = Math.ceil(movePly / 2);
      const label = `${color === "red" ? "Đỏ" : "Đen"} · ${turn}${movePly % 2 ? "." : "…"} ${notation}`;
      return `<button type="button" class="book-move-chip is-${color}${ply === movePly ? " is-current" : ""}" data-book-ply="${movePly}" aria-label="${escapeHtml(label)}"${ply === movePly ? ' aria-current="step"' : ""}><span>${turn}${movePly % 2 ? "." : "…"}</span><strong>${escapeHtml(notation)}</strong></button>`;
    }).join("");
  }

  function centerMobileBookMove() {
    const strip = els.moveStrip;
    if (!isBookViewer || largeScreenQuery.matches || !bookMoveStripOpen || !strip || strip.clientWidth === 0) return;
    const count = currentMoves().length;
    if (!count) return;
    const targetPly = Math.max(1, Math.min(count, ply));
    const chip = strip.querySelector(`[data-book-ply="${targetPly}"]`);
    if (!chip) return;
    const stripRect = strip.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const left = strip.scrollLeft + chipRect.left - stripRect.left + chipRect.width / 2 - strip.clientWidth / 2;
    strip.scrollTo({
      left: Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, left)),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }

  function toggleBookMoveStrip(force) {
    if (!isBookViewer || largeScreenQuery.matches) return;
    bookMoveStripOpen = typeof force === "boolean" ? force : !bookMoveStripOpen;
    renderBookMoveStrip();
    requestAnimationFrame(centerMobileBookMove);
  }

  /**
   * Center the active move inside the move sheet without scrolling the document.
   */
  function revealCurrentMove() {
    const scroller = els.moveList;
    if (!scroller || scroller.clientHeight === 0) return;
    const mobile = window.matchMedia("(max-width: 900px)").matches;
    const current = scroller.querySelector(".mv.current");
    if (!current) {
      if (mobile && ply === 0 && scroller.scrollTop !== 0) {
        scroller.scrollTo({ top: 0, behavior: "auto" });
      }
      return;
    }
    const activeRow = current.closest(".ply-row") || current;
    const scrollerRect = scroller.getBoundingClientRect();
    const activeRect = activeRow.getBoundingClientRect();
    const activeTop = activeRect.top - scrollerRect.top + scroller.scrollTop;
    const activeBottom = activeTop + activeRect.height;
    const head = scroller.querySelector(".move-head");
    const headHeight = head ? head.getBoundingClientRect().height : 0;
    const visibleTop = scroller.scrollTop + headHeight;
    const visibleBottom = scroller.scrollTop + scroller.clientHeight;
    const activeCenter = activeTop + activeRect.height / 2;
    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const targetTop = mobile
      ? ply >= currentMoves().length
        ? maxScrollTop
        : Math.max(0, Math.min(maxScrollTop, activeCenter - scroller.clientHeight / 2))
      : activeTop < visibleTop
        ? Math.max(0, activeTop - headHeight)
        : activeBottom > visibleBottom
          ? activeBottom - scroller.clientHeight
          : scroller.scrollTop;
    if (targetTop !== scroller.scrollTop) {
      scroller.scrollTo({
        top: targetTop,
        behavior: !mobile || ply >= currentMoves().length || window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    }
  }

  function forkBadge(entry) {
    return `<span class="fork-badge" role="button" tabindex="-1" aria-label="Rẽ nhánh" data-branch="${entry.bid}" data-ply="${entry.local}" data-stack="${entry.stackIndex}">${FORK_ICON}</span>`;
  }

  function moveButton(entry, idx, tacticalMoves) {
    const current = idx + 1 === totalPly();
    const cls = [
      "mv",
      entry.color,
      current ? "current" : "",
      entry.bid ? "branch" : "",
      entry.jumpable ? "" : "is-locked",
    ].filter(Boolean).join(" ");
    const plyAttr = entry.jumpable ? ` data-ply="${entry.local}"` : "";
    const locked = entry.jumpable ? "" : ` aria-disabled="true"`;
    const badge = entry.hasFork ? forkBadge(entry) : "";
    const commentMark = entry.hasComment
      ? `<span class="comment-mark" title="Có bình chú" aria-label="Có bình chú">•</span>`
      : "";
    const mark = entry.bid === 0 ? moveMark(entry.local) : null;
    const markHtml = mark
      ? `<span class="mv-mark ${mark.kind}" title="${escapeHtml(mark.title)}">${mark.glyph}</span>`
      : "";
    const tactical = entry.bid === 0 ? tacticalMoves[entry.local - 1] : null;
    const tacticalHtml = tactical
      ? `<span class="mv-tactical-mark ${tactical.kind}" title="${escapeHtml(tactical.title)}" aria-label="${escapeHtml(tactical.title)}">${tactical.glyph}</span>`
      : "";
    return `<button type="button" class="${cls}"${plyAttr}${locked}><span class="mv-text">${escapeHtml(entry.notation)}</span>${markHtml}${tacticalHtml}${commentMark}${badge}</button>`;
  }

  function activeAnalysis() {
    if (!matchContext || matchContext.game_type !== "thuc_chien") return null;
    const ai = matchContext.ai_analysis;
    if (!ai || !Array.isArray(ai.red_scores) || !ai.red_scores.length) return null;
    return ai;
  }

  function scoreAtPly(scores, movePly) {
    if (!movePly) return 0;
    const value = scores[movePly - 1];
    return Number.isFinite(Number(value)) ? Number(value) : 0;
  }

  function formatEval(score) {
    return window.XiangqiEvalAnalysis.formatEval(score);
  }

  function redPercent(score) {
    return 50 + 45 * Math.tanh((Number(score) || 0) / 250);
  }

  /** Report move numbers are 1-based. The third bucket is the sharper mark. */
  function moveMark(moveNo) {
    const report = activeAnalysis()?.report;
    if (!report || !moveNo) return null;
    const rank = { gain: 1, lost: 2, mis: 3 };
    const glyph = {
      gain: ["!", "!", "!!"],
      lost: ["?", "?", "??"],
      mis: ["?", "??", "??"],
    };
    const title = { gain: "Nước hay", lost: "Nước sai", mis: "Bỏ lỡ" };
    let best = null;
    for (const side of ["r", "b"]) {
      const node = report[side];
      if (!node) continue;
      for (const kind of ["gain", "lost", "mis"]) {
        const buckets = node[kind];
        if (!Array.isArray(buckets)) continue;
        buckets.forEach((bucket, level) => {
          if (!Array.isArray(bucket) || !bucket.some((value) => Number(value) === moveNo)) return;
          const next = {
            kind,
            glyph: glyph[kind][Math.min(level, 2)],
            title: title[kind],
            rank: rank[kind] * 10 + level,
          };
          if (!best || next.rank > best.rank) best = next;
        });
      }
    }
    return best;
  }

  function renderScoreTable(ai) {
    window.XiangqiEvalAnalysis.renderScoreTable(
      els.aiScore, ai, matchContext?.excitement, matchContext?.volatility,
    );
  }

  function renderChart(ai) {
    window.XiangqiEvalAnalysis.renderChart(els.aiChart, ai.red_scores, totalPly());
  }

  function plyFromChartEvent(ev, container = els.aiChart) {
    const ai = activeAnalysis();
    return ai
      ? window.XiangqiEvalAnalysis.plyFromChartEvent(container, ev, ai.red_scores.length)
      : null;
  }

  function showChartScore(movePly) {
    const ai = activeAnalysis();
    if (!els.aiHover || !ai) return;
    const score = scoreAtPly(ai.red_scores, movePly);
    els.aiHover.textContent = `Nước ${movePly} · ${formatEval(score)}`;
  }

  function renderEval() {
    const ai = activeAnalysis();
    const show = Boolean(ai);
    const mobile = !largeScreenQuery.matches;
    document.body.classList.toggle("is-match", Boolean(matchContext));
    document.body.classList.toggle("has-ai", show);
    els.reader?.classList.toggle("has-ai", show);
    if (els.matchBack) els.matchBack.hidden = !matchContext;
    if (els.evalBar) els.evalBar.hidden = !show;
    if (els.aiSparkline) els.aiSparkline.hidden = !show || largeScreenQuery.matches;
    if (els.sparklineScore) els.sparklineScore.hidden = !show || largeScreenQuery.matches;
    if (els.analysisTitle) els.analysisTitle.textContent = show ? "Phân tích AI" : "Chú giải";
    if (els.analysisEmpty) {
      els.analysisEmpty.hidden = Boolean(show) || largeScreenQuery.matches || !(matchContext || isBookViewer)
        || els.reader?.dataset.viewTab !== "analysis";
    }
    if (!show) {
      aiSheetOpen = false;
      if (els.aiSheet) els.aiSheet.hidden = true;
      if (els.aiSparkline) els.aiSparkline.innerHTML = "";
      if (els.sparklineScore) els.sparklineScore.textContent = "";
      els.btnGraph?.setAttribute("aria-expanded", "false");
      return;
    }
    const score = scoreAtPly(ai.red_scores, totalPly());
    if (els.sparklineScore) els.sparklineScore.textContent = formatEval(score);
    if (els.evalRed) els.evalRed.style.width = `${redPercent(score)}%`;
    if (els.evalLabel) els.evalLabel.textContent = formatEval(score);
    if (els.aiSheet) els.aiSheet.hidden = mobile && !aiSheetOpen;
    els.btnGraph?.setAttribute("aria-expanded", mobile && aiSheetOpen ? "true" : "false");
    if (!mobile || aiSheetOpen) {
      renderChart(ai);
      renderScoreTable(ai);
      showChartScore(totalPly());
    }
    if (els.aiSparkline) {
      window.XiangqiEvalAnalysis.renderChart(els.aiSparkline, ai.red_scores, totalPly());
    }
  }

  function renderBookPlyProgress(total) {
    if (!els.bookPlyProgress || !els.bookPlyRange || !els.bookPlyLabel) return;
    els.bookPlyProgress.hidden = Boolean(matchContext) || !compiled;
    els.bookPlyRange.max = String(total);
    els.bookPlyRange.value = String(Math.min(ply, total));
    els.bookPlyRange.disabled = total === 0;
    els.bookPlyRange.setAttribute("aria-valuetext", `${ply} / ${total} nước`);
    els.bookPlyRange.style.setProperty(
      "--ply-progress",
      `${total ? (ply / total) * 100 : 0}%`
    );
    els.bookPlyLabel.textContent = `${ply} / ${total}`;
  }

  function toggleAiSheet(force) {
    if (!activeAnalysis()) return;
    aiSheetOpen = typeof force === "boolean" ? force : !aiSheetOpen;
    if (aiSheetOpen) setMobileTab("analysis");
    renderEval();
  }

  function configureMobileTabs() {
    const definitions = isBookViewer
      ? [["variation", "Biến trận"], ["comments", "Bình chú"], ["contents", "Mục lục"], ["moves", "Kỳ phổ"]]
      : [["comments", "Bình chú"], ["analysis", "Phân tích"], ["moves", "Kỳ phổ"], ["info", "Thông tin"]];
    els.reader?.classList.toggle("is-book-viewer", isBookViewer);
    els.mobileTabs.forEach((button, index) => {
      const [key, label] = definitions[index] || definitions[0];
      button.dataset.viewTab = key;
      button.textContent = label;
      button.setAttribute("aria-label", label);
      button.disabled = false;
      button.setAttribute("aria-selected", "false");
      button.removeAttribute("aria-disabled");
      button.classList.remove("has-attention");
      button.classList.remove("is-selected");
    });
    syncBookMobileCommentPlacement();
  }

  function defaultMobileTab() {
    return isBookViewer ? "variation" : "info";
  }

  function setMobileTab(tab, { trackHistory = false } = {}) {
    if (isBookViewer && !largeScreenQuery.matches) {
      if (tab === "variation" || tab === "comments") {
        if (tab === "comments" && compiled && !lookupComment(ply, totalPly())) return;
        if (trackHistory && currentReaderOverlay()) {
          closeReaderOverlay(currentReaderOverlay(), () => setMobileTab(tab));
          return;
        }
        setReaderOverlay(null);
        els.reader?.setAttribute("data-view-tab", tab);
        setBookPcbOpen(tab === "variation");
        setLibraryDrawerOpen(false);
        if (compiled) {
          syncMobileTabAvailability(Boolean(lookupComment(ply, totalPly())), forksAt(branchId, ply).length);
        }
        els.mobileTabs.forEach((button) => {
          const selected = button.dataset.viewTab === tab;
          button.classList.toggle("is-selected", selected);
          button.setAttribute("aria-selected", String(selected));
        });
        return;
      }
      if (tab === "contents") {
        const open = !els.reader?.classList.contains("is-library-drawer-open");
        if (!open && trackHistory && currentReaderOverlay() === "library-drawer") {
          closeReaderOverlay("library-drawer", () => setMobileTab("variation"));
          return;
        }
        if (open) setReaderOverlay("library-drawer", trackHistory);
        else setReaderOverlay(null);
        const nextTab = open ? "contents" : "variation";
        els.reader?.setAttribute("data-view-tab", nextTab);
        setBookPcbOpen(!open);
        setLibraryDrawerOpen(open);
        els.mobileTabs.forEach((button) => {
          const selected = button.dataset.viewTab === nextTab;
          button.classList.toggle("is-selected", selected);
          button.setAttribute("aria-selected", String(selected));
        });
        return;
      }
      if (tab === "comments") {
        els.reader?.setAttribute("data-view-tab", "comments");
        setBookPcbOpen(false);
        setLibraryDrawerOpen(false);
      }
    }
    const target = Array.from(els.mobileTabs).find((button) => button.dataset.viewTab === tab);
    if (target?.disabled && !isBookViewer) return;
    els.reader?.setAttribute("data-view-tab", tab);
    if (els.matchInfo) els.matchInfo.hidden = tab !== "info";
    els.mobileTabs.forEach((button) => {
      const selected = button.dataset.viewTab === tab;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
    });
    aiSheetOpen = tab === "analysis" && Boolean(activeAnalysis());
    if (tab === "contents") setLibraryDrawerOpen(true);
    else if (els.reader?.classList.contains("is-library-drawer-open")) setLibraryDrawerOpen(false);
    renderEval();
    if (tab === "moves") requestAnimationFrame(revealCurrentMove);
  }

  function syncMobileTabAvailability(hasComment, forkCount) {
    const selectedTab = els.reader?.dataset.viewTab;
    const commentTab = Array.from(els.mobileTabs).find((button) => button.dataset.viewTab === "comments");
    const variationTab = Array.from(els.mobileTabs).find((button) => button.dataset.viewTab === "variation");
    const pcbOpen = isBookViewer && !largeScreenQuery.matches && Boolean(els.pcbOverlay && !els.pcbOverlay.hidden);
    if (commentTab) {
      commentTab.disabled = !hasComment;
      commentTab.setAttribute("aria-disabled", String(commentTab.disabled));
      commentTab.classList.toggle("has-attention", hasComment && selectedTab !== "comments");
    }
    if (variationTab) {
      variationTab.textContent = isBookViewer ? "Biến trận" : (forkCount ? `Rẽ nhánh (${forkCount})` : "Rẽ nhánh");
      variationTab.disabled = !isBookViewer && forkCount === 0 && !pcbOpen;
      variationTab.setAttribute("aria-disabled", String(variationTab.disabled));
      variationTab.classList.toggle("has-attention", forkCount > 0 && selectedTab !== "variation");
    }
    if (isBookViewer) return;
    if (largeScreenQuery.matches) return;
    if (selectedTab === "comments" && !hasComment || selectedTab === "variation" && forkCount === 0) {
      setMobileTab(defaultMobileTab());
    }
  }

  function goToMainPly(target) {
    if (branchId !== 0 || stack.length) {
      stack = [];
      branchId = 0;
    }
    jumpTo(target);
  }

  function renderComment() {
    const text = lookupComment(ply, totalPly());
    const hasText = Boolean(text);
    els.commentPanel.classList.toggle("is-empty", !hasText);
    els.commentBox.textContent = text || "Không có chú giải cho nước này.";
    if (els.commentPopup) els.commentPopup.textContent = text;
    if ((matchContext || isBookViewer && !largeScreenQuery.matches) && els.btnComment) {
      const canShowComment = largeScreenQuery.matches ? hasGameComments : hasText;
      els.btnComment.disabled = !canShowComment;
      els.btnComment.setAttribute("aria-disabled", String(!canShowComment));
      if (!canShowComment) els.btnComment.setAttribute("aria-expanded", "false");
      els.btnComment.classList.toggle("is-active", hasText);
    } else {
      setToolState(els.btnComment, hasText);
    }
    els.btnComment?.classList.toggle("has-comment", hasText);
    if (els.commentIndicator) els.commentIndicator.hidden = !hasText;
  }

  function renderMatchHeader() {
    if (!matchContext || !els.matchViewerHeader) return;
    const red = matchContext.red_player || "Đỏ";
    const black = matchContext.black_player || "Đen";
    const resultText = { red_win: "1 - 0", black_win: "0 - 1", draw: "½ - ½" }[matchContext.result] || "*";
    const eventName = window.matchMedia("(max-width: 900px)").matches
      ? cleanVietnameseLabel(matchContext.event_name)
      : matchContext.event_name || "";
    const eventHtml = !eventName ? "" : /^[a-z0-9]{8}$/.test(matchContext.event_slug || "")
      ? `<a href="#/giai-dau/${matchContext.event_slug}">${escapeHtml(eventName)}</a>`
      : escapeHtml(eventName);
    const opening = matchContext.opening;
    const openingName = publicOpeningName(opening)
      .replace(/\s*[（(][^）)]*[\u3400-\u9fff][^）)]*[）)]/gu, "")
      .replace(/[\u3400-\u9fff]/gu, "")
      .replace(/\s*(?:[|/·｜]|[-–—])\s*$/u, "")
      .trim();
    const openingLabel = openingName;
    const openingCode = String(opening?.ecco_code || "").toUpperCase();
    const openingHtml = openingLabel && /^[A-Z]\d{2}$/.test(openingCode)
      ? `<a class="opening-link" href="#/van-co/khai-cuoc/${openingCode}">${escapeHtml(openingLabel)}</a>`
      : escapeHtml(openingLabel);
    const roundName = String(matchContext.round_name || "").trim();
    const roundLabel = roundName.match(/^Vòng\s*\d+/iu)?.[0] || "";
    const roundPrefix = roundLabel || roundName
      .replace(/\s*[-–—]\s*(?=Bàn\b|Ván\b).*$/u, "")
      .trim();
    const matchDate = String(matchContext.played_date_text || "").trim();
    const eventSlug = matchContext.event_slug || "";
    let roundHtml = roundName ? escapeHtml(roundName) : "";
    if (/^[a-z0-9]{8}$/.test(eventSlug) && (roundPrefix || matchDate)) {
      const filters = new URLSearchParams({ event: eventSlug });
      if (roundPrefix) filters.set("round", roundPrefix);
      else filters.set("date", matchDate);
      const linkText = escapeHtml(roundLabel || roundName || matchDate);
      const roundRemainder = roundLabel ? escapeHtml(roundName.slice(roundLabel.length)) : "";
      roundHtml = `<a class="match-round-link" href="#/van-co?${filters.toString()}" title="${roundPrefix ? "Xem các ván cùng vòng" : "Xem các ván cùng giải và ngày thi đấu"}">${linkText}</a>${roundRemainder}`;
    }
    const roundAndDate = [roundHtml, matchDate ? escapeHtml(matchDate) : ""]
      .filter(Boolean)
      .join(" · ");
    const metadataRows = [
      eventHtml ? `<span class="match-meta-row">${eventHtml}</span>` : "",
      roundAndDate ? `<span class="match-meta-row">${roundAndDate}</span>` : "",
      openingLabel ? `<span class="match-meta-row">${openingHtml}</span>` : "",
    ].filter(Boolean);
    els.matchViewerHeader.hidden = false;
    els.matchBreadcrumb.innerHTML = `<a href="#/van-co">Ván cờ</a><span aria-hidden="true">›</span><strong aria-current="page">${eventHtml || "Ván đấu"}</strong>`;
    els.matchHeading.innerHTML = `${playerHtml(red, matchContext.redNick, matchContext.red_player_pinyin, matchContext.red_player_slug)} <span class="result-badge">${escapeHtml(resultText)}</span> ${playerHtml(black, matchContext.blackNick, matchContext.black_player_pinyin, matchContext.black_player_slug)}`;
    els.matchSubmeta.innerHTML = metadataRows.join("");
    if (els.matchInfo) {
      els.matchInfo.innerHTML = `<h3>Thông tin ván cờ</h3><div class="match-info-players"><span>${escapeHtml(red)}</span><strong>${escapeHtml(resultText)}</strong><span>${escapeHtml(black)}</span></div><div class="match-info-meta">${els.matchSubmeta.innerHTML || "<span>Chưa có thông tin bổ sung.</span>"}</div>`;
    }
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

  function publicOpeningName(opening) {
    const name = opening?.name || opening?.name_cn || "";
    if (window.matchMedia("(min-width: 901px)").matches) return name;
    return cleanVietnameseLabel(name)
      .replace(/^[A-Z]\d{2}\s*[·\-–:]\s*/iu, "")
      .trim();
  }

  function renderBookInfo() {
    if (!els.matchInfo || !isBookViewer) return;
    const chapterTitle = bookContext?.chapterTitle || "Chưa rõ chương";
    const bookTitle = bookContext?.bookTitle || "Chưa rõ sách";
    const gameTitle = compiled?.raw?.DhtmlXQ_title || `Ván ${gameIndex + 1}`;
    els.matchInfo.innerHTML = `<h3>Thông tin kỳ phổ</h3><dl><div><dt>Sách</dt><dd>${escapeHtml(bookTitle)}</dd></div><div><dt>Chương</dt><dd>${escapeHtml(chapterTitle)}</dd></div><div><dt>Ván</dt><dd>${escapeHtml(gameTitle)}</dd></div></dl>`;
  }

  function renderVariationBar() {
    const bar = els.moveVariationBar;
    if (!bar) return;
    const forks = forksAt(branchId, ply);
    bar.hidden = !forks.length;
    if (!forks.length) {
      bar.innerHTML = "";
      return;
    }
    bar.innerHTML = [
      `<button type="button" data-branch-choice="default" class="${branchId === 0 ? "is-current" : ""}">Chính</button>`,
      ...forks.map((fork, index) =>
        `<button type="button" data-branch-choice="${index}" class="${fork.id === branchId ? "is-current" : ""}">Biến ${index + 1}</button>`
      ),
    ].join("");
  }

  function forkForBranch(id) {
    return Object.values(compiled?.forks || {}).flat().find((fork) => fork.id === id) || null;
  }

  function branchAncestry(id) {
    const path = [];
    let current = id;
    while (current !== 0) {
      const fork = forkForBranch(current);
      if (!fork) break;
      path.unshift(fork);
      current = fork.parent;
    }
    return path;
  }

  function branchOriginPly(id) {
    return branchAncestry(id).reduce((sum, fork) => sum + fork.step - 1, 0);
  }

  function boardBeforeBranchMove(id, localPly) {
    const board = parseBinit(compiled.raw.DhtmlXQ_binit);
    const ancestry = branchAncestry(id);
    for (const fork of ancestry) {
      const parentMoves = compiled.branches[fork.parent] || [];
      for (let i = 0; i < fork.step - 1 && i < parentMoves.length; i++) {
        applyMove(board, parentMoves[i]);
      }
    }
    const moves = compiled.branches[id] || [];
    for (let i = 0; i < localPly - 1 && i < moves.length; i++) {
      applyMove(board, moves[i]);
    }
    return board;
  }

  function firstForkAfter(id, localPly) {
    return Object.values(compiled.forks)
      .flat()
      .filter((fork) => fork.parent === id && fork.step > localPly)
      .sort((a, b) => a.step - b.step)[0] || null;
  }

  function pcbMoveNotation(move, board, fallback) {
    if (!move) return fallback;
    const notation = String(toXiangqiNotation(move, board) || "").trim();
    if (!notation || notation === String(move.raw || "").trim()
      || /^(?:\d{4})+(?:\s+\d{4})*$/u.test(notation)
      || /^(?:\?+|undefined|null)$/iu.test(notation)) {
      return fallback;
    }
    return notation;
  }

  function pcbChoiceWidth(notation) {
    const mobile = !largeScreenQuery.matches;
    const fontSize = mobile ? 12.5 : 18;
    const family = getComputedStyle(document.body).fontFamily;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return Math.max(mobile ? 44 : 56, (mobile ? 12 : 16) + [...String(notation)].length * fontSize);
    context.font = `700 ${fontSize}px ${family}`;
    const contentWidth = context.measureText(String(notation)).width;
    const chromeWidth = mobile ? 12 : 16;
    return Math.max(mobile ? 44 : 56, Math.ceil(chromeWidth + contentWidth));
  }

  function branchTerminalOutcome(id, lastPly) {
    const totalPly = branchOriginPly(id) + lastPly;
    const commentKeys = [
      `DhtmlXQ_comment${id}_${lastPly}`,
      `DhtmlXQ_comment${lastPly}_${id}`,
      `DhtmlXQ_comment${id}_${totalPly}`,
      `DhtmlXQ_comment${totalPly}_${id}`,
      ...(id === 0 ? [`DhtmlXQ_comment${totalPly}`] : []),
    ];
    const normalizeResult = (value) => {
      const text = String(value || "").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
      if (/^(?:draw|½\s*[-–]\s*½|1\s*\/\s*2\s*[-–]\s*1\s*\/\s*2|和棋|和局|平局)$/u.test(text)) return "draw";
      if (/^(?:red_win|red wins?|1\s*[-:]\s*0|红(?:方)?(?:胜|胜利|获胜|赢))$/u.test(text)) return "red";
      if (/^(?:black_win|black wins?|0\s*[-:]\s*1|黑(?:方)?(?:胜|胜利|获胜|赢))$/u.test(text)) return "black";
      return null;
    };
    const commentOutcome = (value) => {
      const text = String(value || "").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
      const signals = new Set();
      if (/和棋|和局|平局|握手言和|draw|1\s*\/\s*2\s*[-–]\s*1\s*\/\s*2|½\s*[-–]\s*½/u.test(text)) signals.add("draw");
      if (/红(?:方)?(?:胜|胜利|获胜|赢)|red(?:\s+side)?\s+(?:wins?|won)|\b1\s*[-:]\s*0\b|黑(?:方)?(?:负|败)|black(?:\s+side)?\s+(?:loses?|lost)/u.test(text)) signals.add("red");
      if (/黑(?:方)?(?:胜|胜利|获胜|赢)|black(?:\s+side)?\s+(?:wins?|won)|\b0\s*[-:]\s*1\b|红(?:方)?(?:负|败)|red(?:\s+side)?\s+(?:loses?|lost)/u.test(text)) signals.add("black");
      return signals.size === 1 ? [...signals][0] : null;
    };
    const resultSignals = Object.entries(compiled.raw)
      .filter(([key]) => /(?:^|_)(?:result|winner|outcome)(?:_|$)/iu.test(key))
      .map(([, value]) => normalizeResult(value))
      .filter(Boolean);
    const commentSignals = commentKeys
      .map((key) => commentOutcome(compiled.raw[key]))
      .filter(Boolean);
    const outcomes = new Set([...resultSignals, ...commentSignals]);
    if (outcomes.size !== 1) return { kind: "neutral" };
    const winner = [...outcomes][0];
    if (winner === "draw") return { kind: "draw" };
    const firstMove = compiled.branches[0]?.[0];
    const firstBoard = parseBinit(compiled.raw.DhtmlXQ_binit);
    const startingColor = firstMove
      ? firstBoard[firstMove.fromY]?.[firstMove.fromX]?.color || "red"
      : "red";
    return winner === startingColor
      ? { kind: "win" }
      : { kind: "loss" };
  }

  function buildPcbNode(id, afterPly, ancestors = new Set()) {
    const firstFork = firstForkAfter(id, afterPly);
    if (!firstFork) return null;
    const key = `${firstFork.parent}:${firstFork.step}`;
    if (ancestors.has(key)) return null;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(key);
    const globalPly = branchOriginPly(id) + firstFork.step;
    const mainMove = compiled.branches[id]?.[firstFork.step - 1];
    const mainBoard = boardBeforeBranchMove(id, firstFork.step);
    const choices = [
      {
        branch: id,
        continuation: id,
        ply: firstFork.step,
        notation: pcbMoveNotation(mainMove, mainBoard, "–"),
        globalPly,
      },
      ...forksAt(id, firstFork.step).map((fork) => {
        const move = compiled.branches[fork.id]?.[0];
        const board = boardBeforeBranchMove(fork.id, 1);
        return {
          branch: fork.id,
          continuation: fork.id,
          ply: 1,
          notation: pcbMoveNotation(move, board, "–"),
          globalPly,
        };
      }),
    ];
    const node = { key, branch: id, step: firstFork.step, globalPly, choices, depth: 0 };
    choices.forEach((choice) => {
      choice.child = buildPcbNode(choice.continuation, choice.ply, nextAncestors);
    });
    return node;
  }

  function assignPcbLanes() {
    const forkGroups = new Map();
    Object.values(compiled?.forks || {}).flat().forEach((fork) => {
      const key = `${fork.parent}:${fork.step}`;
      const group = forkGroups.get(key) || [];
      group.push(fork);
      forkGroups.set(key, group);
    });
    const lanes = new Map([[0, 0]]);
    const groupsByBranch = new Map();
    for (const [key, forks] of forkGroups) {
      const parent = forks[0].parent;
      const groups = groupsByBranch.get(parent) || [];
      groups.push({ key, step: forks[0].step, forks });
      groupsByBranch.set(parent, groups);
    }

    const spanCache = new Map();
    const branchSpan = (branch, ancestry = new Set()) => {
      if (spanCache.has(branch)) return spanCache.get(branch);
      if (ancestry.has(branch)) return 0;
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(branch);
      const span = (groupsByBranch.get(branch) || []).reduce((total, group) =>
        total + group.forks.reduce((groupSpan, fork) => groupSpan + 1 + branchSpan(fork.id, nextAncestry), 0), 0);
      spanCache.set(branch, span);
      return span;
    };

    const allocate = (branch, lane, ancestry = new Set()) => {
      if (ancestry.has(branch)) return;
      lanes.set(branch, lane);
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(branch);
      let cursor = lane;
      const groups = [...(groupsByBranch.get(branch) || [])].sort((a, b) => b.step - a.step || b.key.localeCompare(a.key));
      groups.forEach((group) => {
        group.forks.sort((a, b) => a.id - b.id).forEach((fork) => {
          const branchLane = cursor + 1;
          allocate(fork.id, branchLane, nextAncestry);
          cursor += 1 + branchSpan(fork.id);
        });
      });
    };
    allocate(0, 0);
    return lanes;
  }

  function activePcbChoices() {
    const active = new Map();
    const forks = Object.values(compiled?.forks || {}).flat();
    stack.forEach((node, index) => {
      const endStep = node.restorePly ?? node.ply;
      forks.filter((fork) => fork.parent === node.branchId && fork.step <= endStep)
        .forEach((fork) => active.set(`${fork.parent}:${fork.step}`, fork.parent));
      if (node.restorePly == null) return;
      const nextBranch = stack[index + 1]?.branchId ?? branchId;
      if (forksAt(node.branchId, node.restorePly).some((fork) => fork.id === nextBranch)) {
        active.set(`${node.branchId}:${node.restorePly}`, nextBranch);
      }
    });
    forks.filter((fork) => fork.parent === branchId && fork.step <= ply)
      .forEach((fork) => active.set(`${fork.parent}:${fork.step}`, fork.parent));
    return active;
  }

  const bookPcbTree = window.BookPcbTree?.create({
    canvas: els.pcbCanvas,
    scroll: els.pcbScroll,
    zoomOut: els.pcbZoomOut,
    zoomIn: els.pcbZoomIn,
    zoomLevel: els.pcbZoomLevel,
    exportButton: els.pcbExport,
    getExportMetadata: () => ({
      title: games[gameIndex]?.DhtmlXQ_title || compiled?.raw?.DhtmlXQ_title || "Ván cờ",
      slug: games[gameIndex]?.slug || "",
    }),
    onStart: () => goStart(),
    onJump: (targetBranch, targetPly) => jumpToPcbChoice(targetBranch, targetPly),
  });

  function renderBookPcbTree() {
    if (!els.pcbCanvas || !compiled || !bookPcbTree) return;
    bookPcbTree.render({
      root: buildPcbNode(0, 0),
      branches: compiled.branches,
      lanes: assignPcbLanes(),
      active: activePcbChoices(),
      branchId,
      ply,
      currentGlobalPly: branchOriginPly(branchId) + ply,
      mainlineLength: compiled.branches[0]?.length || 0,
      branchOriginPly,
      terminalOutcome: (id) => branchTerminalOutcome(id, compiled.branches[id]?.length || 0),
      choiceWidth: pcbChoiceWidth,
      expectedMoveCount: Object.values(compiled.branches).reduce((count, moves) => count + moves.length, 0),
      notationForMove: (branch, localPly) => pcbMoveNotation(
        compiled.branches[branch]?.[localPly - 1],
        boardBeforeBranchMove(branch, localPly),
        "–",
      ),
      desktop: largeScreenQuery.matches,
    });
  }

  function setBookPcbOpen(open) {
    if (!els.pcbOverlay || !isBookViewer) return;
    els.pcbOverlay.hidden = !open;
    els.pcbOverlay.setAttribute("aria-modal", String(Boolean(open && els.reader?.classList.contains("is-pcb-fullscreen"))));
    els.reader?.classList.toggle("is-book-pcb-open", open);
    if (open) renderBookPcbTree();
    else if (compiled) {
      syncMobileTabAvailability(Boolean(lookupComment(ply, totalPly())), forksAt(branchId, ply).length);
    }
    const drawerOpen = els.reader?.classList.contains("is-library-drawer-open");
    els.mobileTabs.forEach((button) => {
      const selected = button.dataset.viewTab === "variation" ? open
        : button.dataset.viewTab === "contents" && drawerOpen;
      button.classList.toggle("is-selected", Boolean(selected));
      button.setAttribute("aria-selected", String(Boolean(selected)));
    });
  }

  function currentReaderOverlay() {
    return history.state?.chessOverlay || "";
  }

  function setBookPcbFullscreen(open) {
    els.reader?.classList.toggle("is-pcb-fullscreen", open);
    els.pcbFullscreen?.setAttribute("aria-pressed", String(open));
    els.pcbFullscreen?.setAttribute("aria-label", open ? "Thoát sơ đồ toàn màn hình" : "Mở sơ đồ toàn màn hình");
    els.pcbFullscreen?.setAttribute("title", open ? "Thoát sơ đồ toàn màn hình" : "Mở sơ đồ toàn màn hình");
    els.pcbOverlay?.setAttribute("aria-modal", String(Boolean(open)));
  }

  function applyReaderOverlay(type) {
    const diagramOpen = type === "diagram-fullscreen";
    const drawerOpen = type === "library-drawer";
    setBookPcbFullscreen(diagramOpen);
    setBookPcbOpen(diagramOpen || !type && overlayReturnTab === "variation");
    setLibraryDrawerOpen(drawerOpen);
    if (isBookViewer && !largeScreenQuery.matches) {
      const tab = drawerOpen ? "contents" : diagramOpen ? "variation" : overlayReturnTab;
      els.reader?.setAttribute("data-view-tab", tab);
      els.mobileTabs.forEach((button) => {
        const selected = button.dataset.viewTab === tab;
        button.classList.toggle("is-selected", selected);
        button.setAttribute("aria-selected", String(selected));
      });
    }
  }

  function setReaderOverlay(type, trackHistory = false) {
    const current = currentReaderOverlay();
    if (trackHistory && type && current !== type) {
      if (!current) overlayReturnTab = els.reader?.dataset.viewTab || defaultMobileTab();
      const state = history.state && typeof history.state === "object" ? { ...history.state } : {};
      const nextState = { ...state, chessOverlay: type, chessOverlayReturnTab: overlayReturnTab };
      if (current) history.replaceState(nextState, "", location.href);
      else history.pushState(nextState, "", location.href);
    }
    applyReaderOverlay(type);
  }

  function closeReaderOverlay(type, afterClose) {
    const isCurrent = currentReaderOverlay() === type;
    if (isCurrent && overlayBackPending) return;
    const finishClose = () => afterClose?.();
    applyReaderOverlay(null);
    if (!isCurrent) {
      finishClose();
      return;
    }
    pendingOverlayAction = finishClose;
    overlayBackPending = true;
    history.back();
  }

  window.addEventListener("popstate", () => {
    const next = currentReaderOverlay();
    overlayReturnTab = history.state?.chessOverlayReturnTab || overlayReturnTab;
    applyReaderOverlay(next || null);
    overlayBackPending = false;
    const action = pendingOverlayAction;
    pendingOverlayAction = null;
    action?.();
  });

  function jumpToPcbChoice(targetBranch, targetPly) {
    const path = branchAncestry(targetBranch);
    stack = path.map((fork) => ({
      branchId: fork.parent,
      ply: fork.step - 1,
      restorePly: fork.step,
    }));
    branchId = targetBranch;
    ply = Math.max(0, Math.min((compiled.branches[targetBranch] || []).length, targetPly));
    render();
  }

  function render(options = {}) {
    const reopen = reopenVariation;
    reopenVariation = false;
    closePopups();
    if (!compiled) return;
    const { board, last } = replayBoard();
    window.ChessPressBoardAnimator?.cancel();
    const previous = lastRendered;
    const before = previous && window.ChessPressBoardAnimator
      ? window.ChessPressBoardAnimator.snapshot(els.board, previous.board)
      : null;
    renderBoard(board, last);
    const currentPly = totalPly();
    const delta = previous ? currentPly - previous.totalPly : 0;
    const sameGame = previous
      && previous.raw === compiled.raw
      && previous.gameIndex === gameIndex;
    if (sameGame && Math.abs(delta) === 1 && before && !options.snap) {
      const moves = currentMoves();
      const atKnownEnd = delta > 0 && matchContext
        && matchContext.result && matchContext.result !== "unknown"
        && branchId === 0 && ply === moves.length;
      window.ChessPressBoardAnimator?.animate(before, board, {
        boardId: "board",
        direction: delta < 0 ? "backward" : "forward",
        end: Boolean(atKnownEnd),
      });
      if (delta > 0 && previous.branchId === 0 && branchId === 0) {
        const tactical = window.ChessPressMoveTacticalClassifier?.classifyMove(activeAnalysis(), currentPly);
        if (tactical?.kind === "excellent") {
          window.ChessPressBoardAnimator?.animateTacticalTrail(els.board, last);
        }
      }
    }
    lastRendered = { board, raw: compiled.raw, gameIndex, totalPly: currentPly, branchId };
    els.gameTitle.textContent = compiled.raw.DhtmlXQ_title || `Ván ${gameIndex + 1}`;
    const n = currentMoves().length;
    els.moveCounter.textContent = `${ply} / ${n}`;
    renderBookPlyProgress(n);
    els.gameMeta.textContent = branchId === 0
      ? ""
      : `Nhánh ${branchId} · nước ${ply}/${n} · tổng ${totalPly()}`;
    els.btnPrev.disabled = ply === 0 && stack.length === 0;
    els.btnStart.disabled = ply === 0 && stack.length === 0;
    els.btnNext.disabled = ply >= n;
    els.btnEnd.disabled = ply >= n;
    if (matchContext) {
      const red = matchContext.red_player || "Đỏ";
      const black = matchContext.black_player || "Đen";
      const resultText = { red_win: "1 - 0", black_win: "0 - 1", draw: "½ - ½" }[matchContext.result] || "";
      const opening = matchContext.opening;
      const openingName = publicOpeningName(opening);
      const openingCode = String(opening?.ecco_code || "").toUpperCase();
      const openingHtml = openingName && /^[A-Z]\d{2}$/.test(openingCode)
        ? `<a class="opening-link" href="#/van-co/khai-cuoc/${openingCode}">${escapeHtml(openingName)}</a>`
        : escapeHtml(openingName);
      els.gameTitle.innerHTML = `${playerHtml(red, matchContext.redNick, matchContext.red_player_pinyin, matchContext.red_player_slug)} <span class="result-badge">${escapeHtml(resultText)}</span> ${playerHtml(black, matchContext.blackNick, matchContext.black_player_pinyin, matchContext.black_player_slug)}`;
      const eventName = window.matchMedia("(max-width: 900px)").matches
        ? cleanVietnameseLabel(matchContext.event_name)
        : matchContext.event_name || "";
      const eventHtml = !eventName ? "" : /^[a-z0-9]{8}$/.test(matchContext.event_slug || "")
        ? `<a class="entity-link" href="#/giai-dau/${matchContext.event_slug}">${escapeHtml(eventName)}</a>`
        : escapeHtml(eventName);
      els.gameMeta.innerHTML = [eventHtml, escapeHtml(matchContext.round_name || ""), escapeHtml(matchContext.played_date_text || ""), openingHtml]
        .filter(Boolean)
        .join(" · ");
      renderMatchHeader();
    } else {
      renderBookInfo();
    }
    renderPath();
    renderVariations();
    renderVariationBar();
    renderMoveList();
    renderBookMoveStrip();
    renderComment();
    syncMobileTabAvailability(Boolean(lookupComment(ply, totalPly())), forksAt(branchId, ply).length);
    els.mobileTabs.forEach((button) => {
      const selected = button.dataset.viewTab === els.reader?.dataset.viewTab;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-selected", selected ? "true" : "false");
    });
    if (els.mobileTools) {
      els.mobileTools.hidden = !((matchContext || isBookViewer) && (hasGameVariations || hasGameComments));
    }
    if (matchContext) {
      els.btnVariation?.classList.toggle("has-branches", forksAt(branchId, ply).length > 0);
      if (largeScreenQuery.matches) {
        els.reader?.classList.toggle("show-comment-split", hasGameComments && (!activeAnalysis() || els.reader.dataset.commentsOpen === "true"));
      }
    }
    renderEval();
    if (isBookViewer) {
      if (largeScreenQuery.matches) {
        els.pcbOverlay.hidden = false;
        els.reader?.classList.add("is-book-pcb-open");
      }
      if (largeScreenQuery.matches || !els.pcbOverlay?.hidden) renderBookPcbTree();
    }
    requestAnimationFrame(centerMobileBookMove);
    requestAnimationFrame(() => requestAnimationFrame(syncViewerColumnMetrics));
    if (reopen && forkMenu.length) {
      const badge = els.moveList.querySelector(
        `.fork-badge[data-branch="${branchId}"][data-ply="${ply}"]`
      );
      showVariationPopup(badge || els.btnVariation);
    }
  }

  function resetViewerState() {
    // Clear viewer state when switching chapter or leaving the reader.
    window.ChessPressBoardAnimator?.cancel();
    lastRendered = null;
    games = [];
    gameIndex = 0;
    compiled = null;
    stack = [];
    branchId = 0;
    ply = 0;
    forkMenu = [];
    reopenVariation = false;
    closePopups();
    if (els.variationPopup) els.variationPopup.innerHTML = "";
    if (els.variationPopup && els.variationPopup.parentElement !== document.body) document.body.append(els.variationPopup);
    if (els.commentPopup) els.commentPopup.textContent = "";
    setToolState(els.btnVariation, false);
    setToolState(els.btnComment, false);
    if (els.moveList) els.moveList.innerHTML = "";
    if (els.pathBar) els.pathBar.innerHTML = "";
    if (els.commentBox) {
      els.commentBox.textContent = "";
      els.commentPanel?.classList.add("is-empty");
    }
    if (els.board) els.board.innerHTML = "";
    if (els.gameTitle) els.gameTitle.textContent = "Chưa chọn ván";
    if (els.gameMeta) els.gameMeta.textContent = "";
    if (els.moveCounter) els.moveCounter.textContent = "0 / 0";
    if (els.gameList) {
      els.gameList.innerHTML = "";
      els.gameList.hidden = true;
    }
    if (els.matchInfo) {
      els.matchInfo.innerHTML = "";
      els.matchInfo.hidden = true;
    }
    matchContext = null;
    bookContext = null;
    isBookViewer = false;
    bookMoveStripOpen = false;
    configureMobileTabs();
    bookTabInitialized = false;
    hasGameComments = false;
    hasGameVariations = false;
    renderBookPlyProgress(0);
    els.reader?.classList.remove("is-match-viewer");
    els.reader?.classList.remove("is-book-viewer");
    els.reader?.classList.remove("is-book-pcb-open");
    els.reader?.classList.remove("is-pcb-fullscreen");
    els.reader?.classList.remove("has-ai");
    if (els.moveStrip) els.moveStrip.hidden = true;
    if (els.pcbOverlay) els.pcbOverlay.hidden = true;
    const bookGameNavigation = document.getElementById("bookGameNavigation");
    if (bookGameNavigation) bookGameNavigation.hidden = true;
    if (els.pcbCanvas) els.pcbCanvas.innerHTML = "";
    setLibraryDrawerOpen(false);
    hasGameComments = false;
    hasGameVariations = false;
    els.reader?.classList.remove("show-comment-split");
    els.reader?.removeAttribute("data-view-tab");
    els.reader?.removeAttribute("data-comments-open");
    if (els.matchViewerHeader) els.matchViewerHeader.hidden = true;
    if (els.mobileTools) els.mobileTools.hidden = true;
    if (els.moveVariationBar) {
      els.moveVariationBar.hidden = true;
      els.moveVariationBar.innerHTML = "";
    }
    aiSheetOpen = false;
    renderEval();
  }

  function loadGame(index) {
    window.ChessPressBoardAnimator?.cancel();
    lastRendered = null;
    gameIndex = index;
    compiled = compileGame(games[index]);
    stack = [];
    branchId = 0;
    ply = 0;
    forkMenu = [];
    reopenVariation = false;
    bookMoveStripOpen = false;
    closePopups();
    if (els.variationPopup) els.variationPopup.innerHTML = "";
    renderGameList(els.gameSearch?.value || "");
    render();
  }

  function renderGameList(filter = "") {
    const q = filter.trim().toLowerCase();
    els.gameList.innerHTML = games
      .map((g, i) => {
        const title = g.DhtmlXQ_title || `Ván ${i + 1}`;
        if (q && !title.toLowerCase().includes(q)) return "";
        const moves = typeof g._mainMoves === "number"
          ? g._mainMoves
          : parseMovelist(g.DhtmlXQ_movelist).length;
        return `<button class="game-item ${i === gameIndex ? "active" : ""}" data-i="${i}" role="listitem">
          <strong>${title}</strong>
          <small>${moves} nước chính</small>
        </button>`;
      })
      .join("");
    els.gameList.querySelectorAll(".game-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const index = Number(btn.dataset.i);
        const game = games[index];
        if (index !== gameIndex) window.ChessPressSoundManager?.play("begin");
        if (game && !game.DhtmlXQ_movelist && selectGameHandler) {
          selectGameHandler(index);
          return;
        }
        loadGame(index);
        if (isBookViewer && !largeScreenQuery.matches) {
          setLibraryDrawerOpen(false);
          setMobileTab("variation");
        }
      });
    });
  }

  function setChapterMeta(payload) {
    resetViewerState();
    isBookViewer = true;
    configureMobileTabs();
    bookContext = {
      bookTitle: payload?.bookTitle || "",
      chapterTitle: payload?.title || "",
    };
    bookTabInitialized = false;
    games = (payload?.games || []).map((game) => ({
      id: game.id,
      slug: game.slug,
      DhtmlXQ_title: game.title,
      _mainMoves: game.totalMainMoves,
    }));
    if (els.gameList) els.gameList.hidden = false;
    gameIndex = -1;
    if (els.gameTitle) els.gameTitle.textContent = payload?.title || "Chưa chọn ván";
    renderGameList();
    if (currentReaderOverlay()) applyReaderOverlay(currentReaderOverlay());
  }

  function pickNickname(value) {
    const parts = String(value || "").split(",").map((part) => part.trim()).filter(Boolean);
    if (!parts.length) return "";
    return parts[Math.floor(Math.random() * parts.length)];
  }

  function playerHtml(name, nickname, pinyin, slug) {
    const nick = nickname ? `<i class="player-nick">“${escapeHtml(nickname)}”</i>` : "";
    const body = `${nick}${escapeHtml(name || "")}`;
    if (/^[a-z0-9]{8}$/.test(slug || "")) {
      return `<a class="who entity-link" href="#/ky-thu/${slug}" title="${escapeHtml(pinyin || "")}">${body}</a>`;
    }
    return `<span class="who" title="${escapeHtml(pinyin || "")}">${body}</span>`;
  }

  function installMatch(payload) {
    resetViewerState();
    bookContext = null;
    matchContext = payload?.match || null;
    els.reader?.classList.add("is-match-viewer");
    configureMobileTabs();
    if (matchContext) {
      // Chosen once per opened game so stepping through moves does not reshuffle it.
      matchContext.redNick = pickNickname(matchContext.red_player_nickname);
      matchContext.blackNick = pickNickname(matchContext.black_player_nickname);
    }
    games = [payload?.raw || {}];
    const raw = games[0];
    hasGameVariations = Object.keys(raw).some((key) => MOVE_KEY.test(key));
    hasGameComments = Object.entries(raw).some(([key, value]) => COMMENT_KEY.test(key) && Boolean(String(value || "").trim()));
    syncViewerTools();
    if (!largeScreenQuery.matches) {
      els.reader?.setAttribute("data-view-tab", "info");
    } else if (matchContext?.game_type !== "thuc_chien" && hasGameComments) {
      els.reader?.setAttribute("data-comments-open", "true");
      els.reader?.setAttribute("data-view-tab", "comments");
    } else {
      els.reader?.setAttribute("data-view-tab", "analysis");
    }
    loadGame(0);
    const defaultTab = !largeScreenQuery.matches
      ? "info"
      : els.reader?.dataset.viewTab || (activeAnalysis() ? "analysis" : "comments");
    setMobileTab(defaultTab);
  }

  function installGame(index, raw) {
    const prev = games[index] || {};
    games[index] = Object.assign({}, raw, {
      id: prev.id,
      _mainMoves: parseMovelist(raw?.DhtmlXQ_movelist).length,
    });
    if (isBookViewer) {
      hasGameVariations = Object.keys(raw || {}).some((key) => MOVE_KEY.test(key));
      hasGameComments = Object.entries(raw || {}).some(
        ([key, value]) => COMMENT_KEY.test(key) && Boolean(String(value || "").trim()),
      );
      syncViewerTools();
    }
    loadGame(index);
    if (isBookViewer && !largeScreenQuery.matches) {
      bookTabInitialized = true;
      setLibraryDrawerOpen(false);
      setMobileTab("variation");
    }
    if (isBookViewer && !bookTabInitialized) {
      bookTabInitialized = true;
      if (!largeScreenQuery.matches) setMobileTab("variation");
    }
  }

  function syncViewerTools() {
    syncBookMobileCommentPlacement();
    if (!els.btnVariation || !els.btnComment || !els.mobileTools) return;
    if (matchContext) {
      if (largeScreenQuery.matches) {
        els.desktopCommentSlot?.append(els.btnComment);
      } else {
        els.mobileTools.append(els.btnVariation, els.btnComment);
      }
      return;
    }
    if (!isBookViewer) return;
    if (largeScreenQuery.matches) {
      els.boardTools?.append(els.btnVariation, els.btnComment);
    } else {
      els.mobileTools.append(els.btnVariation, els.btnComment);
    }
  }

  function gameAt(index) {
    return games[index] || null;
  }

  function setDataset(payload) {
    const extracted = extractGames(payload);
    games = extracted.games || extracted;
    if (!Array.isArray(games)) games = [];
    gameIndex = 0;
    renderGameList();
    if (games.length) loadGame(0);
  }

  els.btnStart.addEventListener("click", () => goStart(true));
  els.btnPrev.addEventListener("click", goPrev);
  els.btnNext.addEventListener("click", goNext);
  els.btnEnd.addEventListener("click", goEnd);
  els.moveCounter?.addEventListener("click", () => toggleBookMoveStrip());
  els.moveCounter?.addEventListener("keydown", (ev) => {
    if ((ev.key !== "Enter" && ev.key !== " ") || !ev.target.matches('[role="button"]')) return;
    ev.preventDefault();
    toggleBookMoveStrip();
  });
  els.moveStrip?.addEventListener("click", (ev) => {
    const chip = ev.target.closest("[data-book-ply]");
    if (chip) jumpTo(Number(chip.dataset.bookPly));
  });
  els.bookPlyRange?.addEventListener("input", () => {
    if (matchContext) return;
    jumpTo(Number(els.bookPlyRange.value), { snap: true });
  });
  els.btnVariation?.addEventListener("click", () => {
    if (els.btnVariation.disabled) return;
    if (!els.variationPopup.hidden) {
      hideVariationPopup();
      return;
    }
    showVariationPopup(els.btnVariation);
  });
  els.variationPopup?.addEventListener("click", (ev) => {
    const choice = ev.target.closest("[data-var]");
    if (!choice) return;
    const value = choice.dataset.var;
    if (value === "default") restoreDefaultBranch();
    else {
      const fork = forkMenu[Number(value)];
      if (fork) enterVariation(fork);
    }
  });
  els.moveVariationBar?.addEventListener("click", (ev) => {
    const choice = ev.target.closest("[data-branch-choice]");
    if (!choice) return;
    if (choice.dataset.branchChoice === "default") restoreDefaultBranch();
    else {
      const fork = forkMenu[Number(choice.dataset.branchChoice)];
      if (fork) enterVariation(fork);
    }
  });
  els.btnComment?.addEventListener("click", () => {
    if (els.btnComment.disabled) return;
    if (matchContext || isBookViewer && !largeScreenQuery.matches) {
      if (largeScreenQuery.matches) {
        const open = els.reader.dataset.commentsOpen !== "true";
        els.reader.dataset.commentsOpen = open ? "true" : "false";
        els.reader.classList.toggle("show-comment-split", open && hasGameComments);
      } else {
        setMobileTab(els.reader?.dataset.viewTab === "comments" ? defaultMobileTab() : "comments", { trackHistory: true });
      }
      return;
    }
    const willOpen = els.commentPopup.hidden;
    els.commentPopup.hidden = !willOpen;
    els.btnComment.setAttribute("aria-expanded", willOpen ? "true" : "false");
  });
  els.commentPopup?.addEventListener("click", () => {
    els.commentPopup.hidden = true;
    els.btnComment?.setAttribute("aria-expanded", "false");
  });
  function openGraphFromBar(ev) {
    ev.preventDefault();
    toggleAiSheet();
  }
  els.evalBar?.addEventListener("mousedown", (ev) => {
    if (ev.target.closest("button")) ev.preventDefault();
  });
  els.evalTrack?.addEventListener("click", openGraphFromBar);
  els.btnGraph?.addEventListener("click", openGraphFromBar);
  document.getElementById("aiSheetClose")?.addEventListener("click", () => toggleAiSheet(false));
  els.mobileTabs.forEach((button) => button.addEventListener("click", () => {
    const tab = button.dataset.viewTab;
    setMobileTab(tab, { trackHistory: true });
  }));
  function setLibraryDrawerOpen(open) {
    els.reader?.classList.toggle("is-library-drawer-open", open);
    els.libraryDrawerTrigger?.setAttribute("aria-expanded", open ? "true" : "false");
    els.librarySidebarToggle?.setAttribute("aria-expanded", open ? "true" : "false");
    if (isBookViewer && !largeScreenQuery.matches) {
      els.librarySidebar?.setAttribute("role", "dialog");
      els.librarySidebar?.setAttribute("aria-modal", open ? "true" : "false");
      els.librarySidebar?.setAttribute("aria-label", "Mục lục sách");
    }
    if (isBookViewer && !largeScreenQuery.matches) {
      els.mobileTabs.forEach((button) => {
        if (button.dataset.viewTab !== "contents") return;
        button.classList.toggle("is-selected", open);
        button.setAttribute("aria-selected", String(open));
      });
    }
  }
  function openLibraryContents(trackHistory = true) {
    if (!isBookViewer) return;
    setReaderOverlay("library-drawer", trackHistory);
  }
  els.libraryDrawerTrigger?.addEventListener("click", () => {
    const open = !els.reader?.classList.contains("is-library-drawer-open");
    if (open) openLibraryContents();
    else closeReaderOverlay("library-drawer");
  });
  els.librarySidebarToggle?.addEventListener("click", () => {
    closeReaderOverlay("library-drawer");
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!els.reader?.classList.contains("is-library-drawer-open")) return;
    if (els.librarySidebar?.contains(ev.target) || els.libraryDrawerTrigger?.contains(ev.target)
      || els.mobileTabs.some((button) => button.contains(ev.target))) return;
    closeReaderOverlay("library-drawer");
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    const overlay = currentReaderOverlay();
    if (overlay === "library-drawer" || overlay === "diagram-fullscreen") {
      ev.preventDefault();
      closeReaderOverlay(overlay);
    }
  });
  els.pcbFullscreen?.addEventListener("click", () => {
    if (els.reader?.classList.contains("is-pcb-fullscreen")) closeReaderOverlay("diagram-fullscreen");
    else setReaderOverlay("diagram-fullscreen", true);
  });
  els.pcbFit?.addEventListener("click", () => bookPcbTree?.fit());
  els.pcbCenter?.addEventListener("click", () => bookPcbTree?.center());
  els.pcbClose?.addEventListener("click", () => {
    if (currentReaderOverlay() === "diagram-fullscreen") {
      closeReaderOverlay("diagram-fullscreen");
      return;
    }
    if (!largeScreenQuery.matches) {
      setMobileTab("comments");
      return;
    }
    setBookPcbOpen(false);
    setBookPcbFullscreen(false);
  });
  window.addEventListener("resize", () => {
    syncViewerColumnMetrics();
    if (matchContext || isBookViewer) syncViewerTools();
    if (matchContext && largeScreenQuery.matches) {
      if (els.variationPopup && els.variationPopup.parentElement !== document.body) {
        document.body.append(els.variationPopup);
        els.variationPopup.classList.remove("is-mobile-inline");
        els.variationPopup.style.left = "";
        els.variationPopup.style.top = "";
      }
      els.desktopCommentSlot?.append(els.btnComment);
    }
    if (isBookViewer && largeScreenQuery.matches) {
      bookMoveStripOpen = false;
      if (els.pcbOverlay) els.pcbOverlay.hidden = false;
      els.reader?.classList.add("is-book-pcb-open");
    }
    if (!matchContext) {
      render();
      return;
    }
    if (!largeScreenQuery.matches) syncViewerTools();
    render();
  });
  els.aiChart?.addEventListener("pointerdown", (ev) => {
    const target = plyFromChartEvent(ev);
    if (target == null) return;
    ev.preventDefault();
    goToMainPly(target);
  });
  els.aiSparkline?.addEventListener("pointerdown", (ev) => {
    const target = plyFromChartEvent(ev, els.aiSparkline);
    if (target == null) return;
    ev.preventDefault();
    goToMainPly(target);
  });
  els.aiChart?.addEventListener("pointermove", (ev) => {
    const target = plyFromChartEvent(ev);
    if (target == null) return;
    showChartScore(target);
  });
  els.moveList?.addEventListener("mousedown", (ev) => {
    // Keep the click, but do not focus the move control (focus scrolls the page).
    if (ev.target.closest("button, .fork-badge")) ev.preventDefault();
  });
  els.moveList?.addEventListener("click", (ev) => {
    const badge = ev.target.closest(".fork-badge");
    if (badge) {
      ev.preventDefault();
      ev.stopPropagation();
      seekFork(Number(badge.dataset.branch), Number(badge.dataset.ply), Number(badge.dataset.stack));
      return;
    }
    const btn = ev.target.closest("button[data-ply]");
    if (!btn || btn.getAttribute("aria-disabled") === "true") return;
    jumpTo(Number(btn.dataset.ply));
  });
  els.aiSparkline?.addEventListener("pointermove", (ev) => {
    const target = plyFromChartEvent(ev, els.aiSparkline);
    if (target != null) showChartScore(target);
  });
  document.addEventListener("pointerdown", (ev) => {
    if (!els.variationPopup || els.variationPopup.hidden) return;
    const target = ev.target;
    if (els.variationPopup.contains(target)) return;
    if (els.btnVariation?.contains(target)) return;
    if (target.closest?.(".fork-badge")) return;
    hideVariationPopup();
  });
  els.gameSearch?.addEventListener("input", () => renderGameList(els.gameSearch.value));
  els.fileInput?.addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    window.ChessPressSoundManager?.play("begin");
    setDataset(JSON.parse(await file.text()));
  });

  document.addEventListener("click", (ev) => {
    const link = ev.target.closest?.('a[href^="#/van-co/"]');
    if (link && /^#\/van-co\/[^/?#]{8}$/.test(link.getAttribute("href") || "")) {
      window.ChessPressSoundManager?.play("begin");
    }
  }, true);

  document.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, textarea, select")) return;
    const reader = document.getElementById("view-reader");
    if (reader && reader.hidden) return;
    if (ev.key === "ArrowRight") goNext();
    else if (ev.key === "ArrowLeft") goPrev();
    else if (ev.key === "Home") goStart(true);
    else if (ev.key === "End") goEnd();
  });

  window.XiangqiViewer = {
    setDataset,
    setChapterMeta,
    installGame,
    gameAt,
    setSelectGameHandler(fn) {
      selectGameHandler = fn;
    },
    resetViewerState,
    loadGame,
    installMatch,
    openLibraryContents,
    closeLibraryDrawerForNavigation(callback) {
      if (currentReaderOverlay() === "library-drawer") {
        closeReaderOverlay("library-drawer", callback);
      } else {
        setLibraryDrawerOpen(false);
        callback?.();
      }
    },
  };
})();
