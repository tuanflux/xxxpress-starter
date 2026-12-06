(() => {
  "use strict";

  const STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383";
  const PIECES = [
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
    车: "車", 車: "車", 马: "馬", 馬: "馬", 相: "相", 象: "象",
    仕: "仕", 士: "士", 帅: "帥", 帥: "帥", 将: "將", 將: "將",
    炮: "炮", 兵: "兵", 卒: "卒",
  };
  const LATIN = { 車: "X", 馬: "M", 炮: "P", 相: "T", 象: "T", 仕: "S", 士: "S", 帥: "Tg", 將: "Tg", 兵: "C", 卒: "C" };

  function parseBinit(binit) {
    const source = String(binit || "").replace(/\s+/g, "");
    const values = source.length >= 64 ? source : STANDARD_BINIT;
    const board = Array.from({ length: 10 }, () => Array(9).fill(null));
    for (let i = 0; i < 32; i++) {
      const x = Number(values[i * 2]), y = Number(values[i * 2 + 1]);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x > 8 || y > 9) continue;
      const [color, name] = PIECES[i];
      board[y][x] = { color, name, id: i };
    }
    return board;
  }

  function parseMoves(movelist) {
    const value = String(movelist || "").replace(/\s+/g, "");
    const moves = [];
    for (let i = 0; i < value.length; i += 4) {
      const raw = value.slice(i, i + 4);
      const hasCoordinates = raw.length === 4 && /^\d{4}$/.test(raw);
      const coordinates = hasCoordinates ? Array.from(raw, Number) : [NaN, NaN, NaN, NaN];
      const [fromX, fromY, toX, toY] = coordinates;
      moves.push({
        fromX,
        fromY,
        toX,
        toY,
        raw,
        valid: hasCoordinates && fromX <= 8 && toX <= 8 && fromY <= 9 && toY <= 9,
      });
    }
    return moves;
  }

  function canApplyMove(board, move) {
    if (!move || move.valid === false
      || !Number.isInteger(move.fromX) || !Number.isInteger(move.fromY)
      || !Number.isInteger(move.toX) || !Number.isInteger(move.toY)
      || move.fromX < 0 || move.fromX > 8 || move.toX < 0 || move.toX > 8
      || move.fromY < 0 || move.fromY > 9 || move.toY < 0 || move.toY > 9) return false;
    return Boolean(window.XiangqiRules?.isLegalMove?.(
      board, move.fromX, move.fromY, move.toX, move.toY,
    ));
  }

  function applyMove(board, move) {
    if (!canApplyMove(board, move)) return board;
    const piece = board[move.fromY][move.fromX];
    board[move.toY][move.toX] = piece;
    board[move.fromY][move.fromX] = null;
    return board;
  }

  function pieceChar(piece) {
    return PIECE_CHAR[piece?.name] || piece?.name || "?";
  }

  function notation(move, board) {
    const piece = board[move.fromY]?.[move.fromX];
    if (!piece) return "";
    const color = piece.color;
    const name = pieceChar(piece);
    const file = (x) => color === "black" ? x + 1 : 9 - x;
    const forward = color === "red" ? move.toY < move.fromY : move.toY > move.fromY;
    const sameRank = move.fromY === move.toY;
    const sameFile = move.fromX === move.toX;
    const action = sameRank ? "-" : forward ? "." : "/";
    const destination = sameRank || !sameFile ? file(move.toX) : Math.abs(move.toY - move.fromY);
    const sameFileTwins = [];
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const twin = board[y][x];
        if (twin && (x !== move.fromX || y !== move.fromY)
          && twin.color === color && pieceChar(twin) === name && x === move.fromX) {
          sameFileTwins.push({ x, y });
        }
      }
    }
    const token = sameFileTwins.length
      ? `${(color === "red" ? move.fromY < sameFileTwins[0].y : move.fromY > sameFileTwins[0].y) ? "前" : "後"}${name}`
      : `${name}${file(move.fromX)}`;
    return `${token}${action}${destination}`;
  }

  function latinNotation(text) {
    return String(text || "").replace(/[車馬炮相象仕士帥將兵卒]/g, (piece) => LATIN[piece] || piece);
  }

  function positionAt(binit, movelist, ply) {
    const board = parseBinit(binit);
    const moves = parseMoves(movelist);
    const target = Math.max(0, Math.min(Number(ply) || 0, moves.length));
    let last = {};
    let lastNotation = "";
    for (let index = 0; index < target; index++) {
      const move = moves[index];
      const valid = canApplyMove(board, move);
      if (index === target - 1 && valid) {
        lastNotation = notation(move, board);
        const piece = board[move.fromY]?.[move.fromX];
        last = {
          from: { x: move.fromX, y: move.fromY },
          to: { x: move.toX, y: move.toY },
          color: piece?.color || (index % 2 ? "black" : "red"),
        };
      } else if (index === target - 1) {
        last = {};
      }
      if (valid) applyMove(board, move);
    }
    return { board, moves, last, lastNotation: latinNotation(lastNotation), ply: target };
  }

  function boardSvg() {
    const lines = [];
    for (let y = 0; y <= 9; y++) lines.push(`<line x1="0" y1="${y}" x2="8" y2="${y}" />`);
    for (let x = 0; x <= 8; x++) {
      if (x === 0 || x === 8) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="9" />`);
      else {
        lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="4" />`);
        lines.push(`<line x1="${x}" y1="5" x2="${x}" y2="9" />`);
      }
    }
    lines.push('<line x1="3" y1="0" x2="5" y2="2" />', '<line x1="5" y1="0" x2="3" y2="2" />');
    lines.push('<line x1="3" y1="7" x2="5" y2="9" />', '<line x1="5" y1="7" x2="3" y2="9" />');
    const marks = [[1, 2], [7, 2], [1, 7], [7, 7]];
    for (const y of [3, 6]) for (const x of [0, 2, 4, 6, 8]) marks.push([x, y]);
    const markLines = marks.map(([x, y]) => {
      const parts = [];
      if (x > 0) parts.push(`<path d="M${x - 0.2} ${y - 0.08}h0.12v0.16h-0.12"/>`);
      if (x < 8) parts.push(`<path d="M${x + 0.2} ${y - 0.08}h-0.12v0.16h0.12"/>`);
      if (y > 0) parts.push(`<path d="M${x - 0.08} ${y - 0.2}h0.16v0.12h-0.16"/>`);
      if (y < 9) parts.push(`<path d="M${x - 0.08} ${y + 0.2}h0.16v-0.12h-0.16"/>`);
      return parts.join("");
    }).join("");
    return `<svg class="board-lines" viewBox="0 0 8 9" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="#6b3e1f" stroke-width="0.045" stroke-linecap="square">${lines.join("")}</g>
      <g fill="none" stroke="#6b3e1f" stroke-width="0.035">${markLines}</g>
      <g class="river-watermark" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-style="italic">
        <path class="cup-ring" d="M2.42 4.56a1.58 .2 0 1 0 3.16 0M2.62 4.58a1.38 .14 0 1 0 2.76 0"/>
        <path class="coffee-drop" d="M1.52 4.43c-.05.08-.1.13-.1.19a.1.1 0 0 0 .2 0c0-.06-.05-.11-.1-.19z"/>
        <path class="coffee-drop" d="M1.77 4.46c-.03.05-.06.08-.06.11a.06.06 0 0 0 .12 0c0-.03-.03-.06-.06-.11z"/>
        <path class="coffee-drop" d="M1.91 4.51c-.035.05-.065.085-.065.125a.065.065 0 0 0 .13 0c0-.04-.03-.075-.065-.125z"/>
        <path class="coffee-drop" d="M6.13 4.42c-.05.08-.1.13-.1.19a.1.1 0 0 0 .2 0c0-.06-.05-.11-.1-.19z"/>
        <path class="coffee-drop" d="M6.36 4.47c-.03.05-.06.08-.06.11a.06.06 0 0 0 .12 0c0-.03-.03-.06-.06-.11z"/>
        <path class="coffee-drop" d="M6.52 4.52c-.035.05-.065.085-.065.125a.065.065 0 0 0 .13 0c0-.04-.03-.075-.065-.125z"/>
        <text class="watermark-highlight" x="3.4" y="4.63">cafecotuong</text>
        <text class="watermark-word" x="3.4" y="4.6">cafecotuong</text>
        <path class="coffee-drop main-drop" d="M4.34 4.38c-.04.06-.08.105-.08.15a.08.08 0 0 0 .16 0c0-.045-.04-.09-.08-.15z"/>
        <circle class="drop-glint" cx="4.325" cy="4.49" r=".018"/>
        <text class="watermark-highlight" x="4.77" y="4.63">com</text>
        <text class="watermark-word" x="4.77" y="4.6">com</text>
      </g>
    </svg>`;
  }

  function render(container, board, last = {}) {
    if (!container) return;
    const points = [];
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const piece = board[y][x];
        const from = last.from?.x === x && last.from?.y === y;
        const to = last.to?.x === x && last.to?.y === y;
        const side = last.color === "black" ? "hl-black" : "hl-red";
        const highlight = [from ? `hl-from ${side}` : "", to ? `hl-to ${side}` : ""]
          .filter(Boolean).join(" ");
        const glyph = piece ? pieceChar(piece) : "";
        points.push(`<div class="point ${highlight}" data-x="${x}" data-y="${y}">${
          piece ? `<div class="piece ${piece.color}${to ? " active" : ""}" title="${glyph}">${glyph}</div>` : ""
        }</div>`);
      }
    }
    container.innerHTML = `${boardSvg()}<div class="points">${points.join("")}</div>`;
  }

  window.XiangqiBoardRenderer = {
    parseBinit, parseMoves, canApplyMove, applyMove, positionAt, render, notation, latinNotation,
  };
})();
