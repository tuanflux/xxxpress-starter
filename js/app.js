(() => {
  "use strict";

  const STANDARD_BINIT =
    "8979695949392919097717866646260600102030405060708012720323436383";

  const PIECE_DEFS = [
    ["red", "車"], ["red", "馬"], ["red", "相"], ["red", "仕"], ["red", "帥"],
    ["red", "仕"], ["red", "相"], ["red", "馬"], ["red", "車"],
    ["red", "炮"], ["red", "炮"],
    ["red", "兵"], ["red", "兵"], ["red", "兵"], ["red", "兵"], ["red", "兵"],
    ["black", "車"], ["black", "馬"], ["black", "象"], ["black", "士"], ["black", "將"],
    ["black", "士"], ["black", "象"], ["black", "馬"], ["black", "車"],
    ["black", "炮"], ["black", "炮"],
    ["black", "卒"], ["black", "卒"], ["black", "卒"], ["black", "卒"], ["black", "卒"],
  ];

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
    btnStart: document.getElementById("btnStart"),
    btnPrev: document.getElementById("btnPrev"),
    btnNext: document.getElementById("btnNext"),
    btnEnd: document.getElementById("btnEnd"),
    matchBack: document.getElementById("matchBack"),
    evalBar: document.getElementById("evalBar"),
    evalRed: document.getElementById("evalRed"),
    evalLabel: document.getElementById("evalLabel"),
    btnGraph: document.getElementById("btnGraph"),
    aiSheet: document.getElementById("aiSheet"),
    aiChart: document.getElementById("aiChart"),
    aiHover: document.getElementById("aiHover"),
    aiScore: document.getElementById("aiScore"),
  };

  /** @type {object[]} */
  let games = [];
  let gameIndex = 0;
  /** @type {ReturnType<typeof compileGame> | null} */
  let compiled = null;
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
  let aiSheetOpen = false;

  const CHART_W = 360;
  const CHART_H = 168;
  const CHART_PAD_X = 28;
  const CHART_PAD_Y = 16;

  const FORK_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="6" cy="5" r="2.2" fill="currentColor"/><circle cx="6" cy="19" r="2.2" fill="currentColor"/><circle cx="18" cy="12" r="2.2" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 7.2v9.6M6 8c5.2 0 5.2 2.2 12 4"/></svg>`;

  function parseMovelist(str) {
    const moves = [];
    const s = String(str || "").replace(/\s+/g, "");
    for (let i = 0; i + 3 < s.length; i += 4) {
      moves.push({
        fromX: Number(s[i]),
        fromY: Number(s[i + 1]),
        toX: Number(s[i + 2]),
        toY: Number(s[i + 3]),
        raw: s.slice(i, i + 4),
      });
    }
    return moves;
  }

  function parseBinit(binit) {
    const src = String(binit || "").replace(/\s+/g, "");
    const s = src.length >= 64 ? src : STANDARD_BINIT;
    const board = Array.from({ length: 10 }, () => Array(9).fill(null));
    for (let i = 0; i < 32; i++) {
      const x = Number(s[i * 2]);
      const y = Number(s[i * 2 + 1]);
      if (Number.isNaN(x) || Number.isNaN(y) || x > 8 || y > 9) continue;
      const [color, name] = PIECE_DEFS[i];
      board[y][x] = { color, name, id: i };
    }
    return board;
  }

  function applyMove(board, move) {
    const piece = board[move.fromY]?.[move.fromX] || null;
    if (!piece) return board;
    board[move.fromY][move.fromX] = null;
    board[move.toY][move.toX] = piece;
    return board;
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
    const walk = [];

    for (const node of stack) {
      const moves = compiled.branches[node.branchId] || [];
      for (let i = 0; i < node.ply; i++) {
        applyMove(board, moves[i]);
        walk.push({ ...moves[i], branchId: node.branchId, local: i + 1 });
      }
    }

    const moves = currentMoves();
    for (let i = 0; i < ply; i++) {
      applyMove(board, moves[i]);
      walk.push({ ...moves[i], branchId, local: i + 1 });
    }

    if (walk.length) {
      const m = walk[walk.length - 1];
      last.from = { x: m.fromX, y: m.fromY };
      last.to = { x: m.toX, y: m.toY };
      last.color = board[m.toY]?.[m.toX]?.color || "red";
    }
    return { board, last, walk };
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
    if (!piece) return move.raw || "????";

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

  function goStart() {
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

  function jumpTo(targetPly) {
    ply = Math.max(0, Math.min(currentMoves().length, targetPly));
    render();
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

  function drawBoardSvg() {
    const lines = [];
    for (let y = 0; y <= 9; y++) {
      lines.push(`<line x1="0" y1="${y}" x2="8" y2="${y}" />`);
    }
    for (let x = 0; x <= 8; x++) {
      if (x === 0 || x === 8) {
        lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="9" />`);
      } else {
        lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="4" />`);
        lines.push(`<line x1="${x}" y1="5" x2="${x}" y2="9" />`);
      }
    }
    lines.push(`<line x1="3" y1="0" x2="5" y2="2" />`);
    lines.push(`<line x1="5" y1="0" x2="3" y2="2" />`);
    lines.push(`<line x1="3" y1="7" x2="5" y2="9" />`);
    lines.push(`<line x1="5" y1="7" x2="3" y2="9" />`);
    return `
      <svg viewBox="0 0 8 9" preserveAspectRatio="none">
        <g fill="none" stroke="#6b3e1f" stroke-width="0.045" stroke-linecap="square">
          ${lines.join("")}
        </g>
        <text x="2" y="4.62" text-anchor="middle" font-size="0.42" fill="#7a1f1a" font-family="serif">楚 河</text>
        <text x="6" y="4.62" text-anchor="middle" font-size="0.42" fill="#7a1f1a" font-family="serif">漢 界</text>
      </svg>
    `;
  }

  function renderBoard(board, last) {
    const cells = [];
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const piece = board[y][x];
        const hl =
          last.from && last.from.x === x && last.from.y === y
            ? `hl-from ${last.color === "black" ? "hl-black" : "hl-red"}`
            : "";
        const glyph = piece ? pieceChar(piece) : "";
        const isDest =
          last.to && last.to.x === x && last.to.y === y && piece;
        const body = piece
          ? `<div class="piece ${piece.color}${isDest ? " active" : ""}" title="${glyph}">${glyph}</div>`
          : "";
        cells.push(`<div class="point ${hl}" data-x="${x}" data-y="${y}">${body}</div>`);
      }
    }
    els.board.innerHTML = `${drawBoardSvg()}<div class="points">${cells.join("")}</div>`;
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
    if (els.variationPopup) {
      els.variationPopup.hidden = true;
    }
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
    if (!list.length) {
      forkMenu = [];
      if (els.variationPopup) {
        els.variationPopup.hidden = true;
        els.variationPopup.innerHTML = "";
      }
      setToolState(els.btnVariation, false);
      return;
    }
    forkMenu = list;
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
          notation: toXiangqiNotation(moves[i], board),
          color: board[moves[i].fromY]?.[moves[i].fromX]?.color || "red",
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
        notation: toXiangqiNotation(move, board),
        color: board[move.fromY]?.[move.fromX]?.color || "red",
      });
      applyMove(board, move);
    });
    return full;
  }

  function renderMoveList() {
    const full = collectFullLine();
    const rows = [];
    rows.push(`<div class="move-head"><span>#</span><span>Đỏ</span><span>Đen</span></div>`);

    for (let i = 0; i < full.length; i += 2) {
      const turn = i / 2 + 1;
      const left = full[i];
      const right = full[i + 1];
      const leftBtn = moveButton(left, i);
      const rightBtn = right ? moveButton(right, i + 1) : `<span class="mv"></span>`;
      rows.push(`<div class="ply-row"><span class="n">${turn}</span>${leftBtn}${rightBtn}</div>`);
    }

    els.moveList.innerHTML = full.length
      ? rows.join("")
      : `<p class="mv" style="padding:8px;color:var(--muted)">Chưa có nước đi</p>`;

    revealCurrentMove();
  }

  /**
   * Keep the current move visible inside the score sheet only.
   * Writes scrollTop on #moveList. Does not call scrollIntoView or move the window.
   */
  function revealCurrentMove() {
    const current = els.moveList.querySelector(".mv.current");
    const scroller = els.moveList;
    if (!current || !scroller) return;
    const row = current.closest(".ply-row") || current;
    const scrollerRect = scroller.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const head = scroller.querySelector(".move-head");
    const headH = head ? head.getBoundingClientRect().height : 0;
    const rowTop = rowRect.top - scrollerRect.top + scroller.scrollTop;
    const rowBottom = rowTop + rowRect.height;
    const viewTop = scroller.scrollTop + headH;
    const viewBottom = scroller.scrollTop + scroller.clientHeight;
    if (rowTop < viewTop) scroller.scrollTop = Math.max(0, rowTop - headH);
    else if (rowBottom > viewBottom) scroller.scrollTop = rowBottom - scroller.clientHeight;
  }

  function forkBadge(entry) {
    return `<span class="fork-badge" role="button" tabindex="-1" aria-label="Rẽ nhánh" data-branch="${entry.bid}" data-ply="${entry.local}" data-stack="${entry.stackIndex}">${FORK_ICON}</span>`;
  }

  function moveButton(entry, idx) {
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
    const mark = entry.bid === 0 ? moveMark(entry.local) : null;
    const markHtml = mark
      ? `<span class="mv-mark ${mark.kind}" title="${escapeHtml(mark.title)}">${mark.glyph}</span>`
      : "";
    return `<button type="button" class="${cls}"${plyAttr}${locked}><span class="mv-text">${escapeHtml(entry.notation)}</span>${markHtml}${badge}</button>`;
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
    const n = Math.round(Number(score) || 0);
    return n > 0 ? `+${n}` : String(n);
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

  function phaseCell(value) {
    if (value === null || value === undefined || value === "" || Number(value) === 0) return "—";
    return escapeHtml(String(value));
  }

  function renderScoreTable(ai) {
    if (!els.aiScore) return;
    const score = ai.score && typeof ai.score === "object" ? ai.score : {};
    const rows = [
      ["Khai cuộc", score.r_o, score.b_o],
      ["Trung cuộc", score.r_m, score.b_m],
      ["Tàn cuộc", score.r_e, score.b_e],
      ["Tổng", score.r_t, score.b_t],
    ];
    const excite = matchContext?.excitement;
    const volatility = matchContext?.volatility;
    els.aiScore.innerHTML = `
      <thead><tr><th></th><th class="red">Đỏ</th><th class="black">Đen</th></tr></thead>
      <tbody>
        ${rows.map(([label, red, black]) => `<tr><td>${label}</td><td class="red">${phaseCell(red)}</td><td class="black">${phaseCell(black)}</td></tr>`).join("")}
        <tr><td>Độ kịch tính</td><td colspan="2">${excite == null ? "—" : Number(excite).toFixed(2)}</td></tr>
        <tr><td>Biến động</td><td colspan="2">${volatility == null ? "—" : Number(volatility).toFixed(0)}</td></tr>
      </tbody>`;
  }

  function chartPoint(index, total, score) {
    const clamped = Math.max(-400, Math.min(400, score));
    const x = CHART_PAD_X + (index / Math.max(total, 1)) * (CHART_W - CHART_PAD_X * 2);
    const y = CHART_PAD_Y + (1 - (clamped + 400) / 800) * (CHART_H - CHART_PAD_Y * 2);
    return { x, y };
  }

  function renderChart(ai) {
    if (!els.aiChart) return;
    const scores = ai.red_scores.map((value) => Number(value) || 0);
    const series = [0, ...scores];
    const last = series.length - 1;
    const cursor = Math.max(0, Math.min(last, totalPly()));
    const points = series.map((score, index) => chartPoint(index, last, score));
    const line = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const zero = chartPoint(0, last, 0).y;
    const mark = chartPoint(cursor, last, series[cursor] || 0);
    els.aiChart.innerHTML = `
      <svg viewBox="0 0 ${CHART_W} ${CHART_H}" role="img">
        <line x1="${CHART_PAD_X}" y1="${zero}" x2="${CHART_W - CHART_PAD_X}" y2="${zero}" stroke="#5a4634" stroke-width="1"/>
        <polyline fill="none" stroke="#e2b15a" stroke-width="2" points="${line}"/>
        <line x1="${mark.x}" y1="${CHART_PAD_Y}" x2="${mark.x}" y2="${CHART_H - CHART_PAD_Y}" stroke="#ffe7a8" stroke-width="1.5" stroke-dasharray="4 3"/>
        <circle cx="${mark.x}" cy="${mark.y}" r="3.5" fill="#ffe7a8"/>
        <text x="4" y="${CHART_PAD_Y + 4}" fill="#b9a48a" font-size="10">+400</text>
        <text x="8" y="${zero + 3}" fill="#b9a48a" font-size="10">0</text>
        <text x="4" y="${CHART_H - 4}" fill="#b9a48a" font-size="10">-400</text>
      </svg>`;
  }

  function plyFromChartEvent(ev) {
    const svg = els.aiChart?.querySelector("svg");
    const ai = activeAnalysis();
    if (!svg || !ai) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const x = ((ev.clientX - rect.left) / rect.width) * CHART_W;
    const span = CHART_W - CHART_PAD_X * 2;
    const ratio = (x - CHART_PAD_X) / span;
    const last = ai.red_scores.length;
    return Math.max(0, Math.min(last, Math.round(ratio * last)));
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
    document.body.classList.toggle("is-match", Boolean(matchContext));
    document.body.classList.toggle("has-ai", show);
    if (els.matchBack) els.matchBack.hidden = !matchContext;
    if (els.evalBar) els.evalBar.hidden = !show;
    if (!show) {
      aiSheetOpen = false;
      if (els.aiSheet) els.aiSheet.hidden = true;
      els.btnGraph?.setAttribute("aria-expanded", "false");
      return;
    }
    const score = scoreAtPly(ai.red_scores, totalPly());
    if (els.evalRed) els.evalRed.style.width = `${redPercent(score)}%`;
    if (els.evalLabel) els.evalLabel.textContent = formatEval(score);
    if (els.aiSheet) els.aiSheet.hidden = !aiSheetOpen;
    els.btnGraph?.setAttribute("aria-expanded", aiSheetOpen ? "true" : "false");
    if (aiSheetOpen) {
      renderChart(ai);
      renderScoreTable(ai);
      showChartScore(totalPly());
    }
  }

  function toggleAiSheet(force) {
    if (!activeAnalysis()) return;
    aiSheetOpen = typeof force === "boolean" ? force : !aiSheetOpen;
    renderEval();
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
    setToolState(els.btnComment, hasText);
  }

  function render() {
    const reopen = reopenVariation;
    reopenVariation = false;
    closePopups();
    if (!compiled) return;
    const { board, last } = replayBoard();
    renderBoard(board, last);
    els.gameTitle.textContent = compiled.raw.DhtmlXQ_title || `Ván ${gameIndex + 1}`;
    const n = currentMoves().length;
    els.moveCounter.textContent = `${ply} / ${n}`;
    els.gameMeta.textContent =
      branchId === 0
        ? `Nhánh chính · ${n} nước`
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
      const openingName = opening ? [opening.ecco_code, opening.name || opening.name_cn].filter(Boolean).join(" · ") : "";
      const openingHtml = opening && /^[A-Za-z]\d{2}$/.test(opening.ecco_code || "")
        ? `<a class="opening-link" href="#/van-co/khai-cuoc/${String(opening.ecco_code).toUpperCase()}">${escapeHtml(openingName)}</a>`
        : escapeHtml(openingName);
      els.gameTitle.innerHTML = `${playerHtml(red, matchContext.redNick, matchContext.red_player_pinyin, matchContext.red_player_slug)} <span class="result-badge">${escapeHtml(resultText)}</span> ${playerHtml(black, matchContext.blackNick, matchContext.black_player_pinyin, matchContext.black_player_slug)}`;
      const eventHtml = /^[a-z0-9]{8}$/.test(matchContext.event_slug || "")
        ? `<a class="entity-link" href="#/giai-dau/${matchContext.event_slug}">${escapeHtml(matchContext.event_name || "")}</a>`
        : escapeHtml(matchContext.event_name || "");
      els.gameMeta.innerHTML = [eventHtml, escapeHtml(matchContext.round_name || ""), escapeHtml(matchContext.played_date_text || ""), openingHtml]
        .filter(Boolean)
        .join(" · ");
    }
    renderPath();
    renderVariations();
    renderMoveList();
    renderComment();
    renderEval();
    if (reopen && forkMenu.length) {
      const badge = els.moveList.querySelector(
        `.fork-badge[data-branch="${branchId}"][data-ply="${ply}"]`
      );
      showVariationPopup(badge || els.btnVariation);
    }
  }

  function resetViewerState() {
    // Full cleanup when switching chapter or leaving the reader.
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
    if (els.gameList) els.gameList.innerHTML = "";
    matchContext = null;
    aiSheetOpen = false;
    renderEval();
  }

  function loadGame(index) {
    gameIndex = index;
    compiled = compileGame(games[index]);
    stack = [];
    branchId = 0;
    ply = 0;
    forkMenu = [];
    reopenVariation = false;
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
        if (game && !game.DhtmlXQ_movelist && selectGameHandler) {
          selectGameHandler(index);
          return;
        }
        loadGame(index);
      });
    });
  }

  function setChapterMeta(payload) {
    resetViewerState();
    games = (payload?.games || []).map((game) => ({
      id: game.id,
      DhtmlXQ_title: game.title,
      _mainMoves: game.totalMainMoves,
    }));
    gameIndex = -1;
    if (els.gameTitle) els.gameTitle.textContent = payload?.title || "Chưa chọn ván";
    renderGameList();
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
    matchContext = payload?.match || null;
    if (matchContext) {
      // Chosen once per opened game so stepping through moves does not reshuffle it.
      matchContext.redNick = pickNickname(matchContext.red_player_nickname);
      matchContext.blackNick = pickNickname(matchContext.black_player_nickname);
    }
    games = [payload?.raw || {}];
    loadGame(0);
  }

  function installGame(index, raw) {
    const prev = games[index] || {};
    games[index] = Object.assign({}, raw, {
      id: prev.id,
      _mainMoves: parseMovelist(raw?.DhtmlXQ_movelist).length,
    });
    loadGame(index);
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

  els.btnStart.addEventListener("click", goStart);
  els.btnPrev.addEventListener("click", goPrev);
  els.btnNext.addEventListener("click", goNext);
  els.btnEnd.addEventListener("click", goEnd);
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
  els.btnComment?.addEventListener("click", () => {
    if (els.btnComment.disabled) return;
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
  els.aiChart?.addEventListener("pointerdown", (ev) => {
    const target = plyFromChartEvent(ev);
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
    setDataset(JSON.parse(await file.text()));
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, textarea, select")) return;
    const reader = document.getElementById("view-reader");
    if (reader && reader.hidden) return;
    if (ev.key === "ArrowRight") goNext();
    else if (ev.key === "ArrowLeft") goPrev();
    else if (ev.key === "Home") goStart();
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
  };
})();
