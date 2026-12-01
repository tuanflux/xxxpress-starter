const STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383";
const FEN_PIECES = {
  R: ["red", "車"], N: ["red", "馬"], B: ["red", "相"], A: ["red", "仕"], K: ["red", "帥"], C: ["red", "炮"], P: ["red", "兵"],
  r: ["black", "車"], n: ["black", "馬"], b: ["black", "象"], a: ["black", "士"], k: ["black", "將"], c: ["black", "炮"], p: ["black", "卒"],
};

function inside(x, y) {
  return x >= 0 && x < 9 && y >= 0 && y < 10;
}

function inPalace(color, x, y) {
  return x >= 3 && x <= 5 && (color === "red" ? y >= 7 && y <= 9 : y >= 0 && y <= 2);
}

function pathCount(board, fx, fy, tx, ty) {
  const dx = Math.sign(tx - fx), dy = Math.sign(ty - fy);
  let count = 0;
  for (let x = fx + dx, y = fy + dy; x !== tx || y !== ty; x += dx, y += dy) {
    if (board[y][x]) count += 1;
  }
  return count;
}

function attacks(board, fx, fy, tx, ty) {
  const piece = board[fy][fx];
  if (!piece || board[ty][tx]?.color === piece.color) return false;
  const dx = tx - fx, dy = ty - fy, ax = Math.abs(dx), ay = Math.abs(dy);
  const target = board[ty][tx];
  const orthogonal = dx === 0 || dy === 0;
  if (["車", "帥", "將"].includes(piece.name) && orthogonal) {
    if (pathCount(board, fx, fy, tx, ty)) return false;
    if (piece.name === "車") return true;
    if (target && ["帥", "將"].includes(target.name) && dx === 0) return true;
    return ax + ay === 1 && inPalace(piece.color, tx, ty);
  }
  if (piece.name === "炮" && orthogonal) return pathCount(board, fx, fy, tx, ty) === (target ? 1 : 0);
  if (piece.name === "馬" && [ax, ay].sort().join(",") === "1,2") {
    const legX = ax === 2 ? fx + Math.sign(dx) : fx;
    const legY = ay === 2 ? fy + Math.sign(dy) : fy;
    return board[legY][legX] === null;
  }
  if (["相", "象"].includes(piece.name) && ax === 2 && ay === 2) {
    const red = piece.color === "red";
    return board[fy + dy / 2][fx + dx / 2] === null && (red ? ty >= 5 : ty <= 4);
  }
  if (["仕", "士"].includes(piece.name)) return ax === 1 && ay === 1 && inPalace(piece.color, tx, ty);
  if (["兵", "卒"].includes(piece.name)) {
    const forward = piece.color === "red" ? -1 : 1;
    const crossed = piece.color === "red" ? fy <= 4 : fy >= 5;
    return (dx === 0 && dy === forward) || (crossed && ax === 1 && dy === 0);
  }
  return false;
}

function inCheck(board, color) {
  let king;
  for (let y = 0; y < 10; y += 1) for (let x = 0; x < 9; x += 1) {
    if (board[y][x]?.color === color && ["帥", "將"].includes(board[y][x].name)) king = [x, y];
  }
  if (!king) return true;
  for (let y = 0; y < 10; y += 1) for (let x = 0; x < 9; x += 1) {
    if (board[y][x]?.color !== color && board[y][x] && attacks(board, x, y, king[0], king[1])) return true;
  }
  return false;
}

export function parseFen(fen) {
  if (!fen?.trim()) {
    const renderer = window.XiangqiBoardRenderer;
    return { board: renderer.parseBinit(STANDARD_BINIT), side: "red" };
  }
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 2 || fields.length > 6 || !["w", "b"].includes(fields[1].toLowerCase())) {
    throw new Error("FEN phải có vị trí quân hợp lệ và lượt đi w hoặc b.");
  }
  if (fields[2] && fields[2] !== "-" && !/^[KQkq]+$/.test(fields[2])) throw new Error("Trường quyền nhập thành trong FEN không hợp lệ.");
  if (fields[3] && fields[3] !== "-" && !/^[a-i][0-9]$/i.test(fields[3])) throw new Error("Trường ô bắt tốt qua đường trong FEN không hợp lệ.");
  if (fields[4] && !/^\d+$/.test(fields[4])) throw new Error("Bộ đếm nước đi trong FEN phải là số nguyên không âm.");
  if (fields[5] && !/^[1-9]\d*$/.test(fields[5])) throw new Error("Số thứ tự nước trong FEN phải là số nguyên dương.");
  const [placement, turn] = fields;
  const ranks = placement.split("/");
  if (ranks.length !== 10) throw new Error("FEN cần đúng 10 hàng.");
  const board = ranks.map((rank) => {
    const row = [];
    for (const char of rank) {
      if (/^[1-9]$/.test(char)) for (let count = 0; count < Number(char); count += 1) row.push(null);
      else if (FEN_PIECES[char]) {
        const [color, name] = FEN_PIECES[char];
        row.push({ color, name });
      } else throw new Error(`Quân FEN không hợp lệ: ${char}`);
    }
    if (row.length !== 9) throw new Error("Mỗi hàng FEN phải có 9 giao điểm.");
    return row;
  });
  return { board, side: turn.toLowerCase() === "b" ? "black" : "red" };
}

export function boardToFen(board, side) {
  const toFen = { "red:車": "R", "red:馬": "N", "red:相": "B", "red:仕": "A", "red:帥": "K", "red:炮": "C", "red:兵": "P",
    "black:車": "r", "black:馬": "n", "black:象": "b", "black:士": "a", "black:將": "k", "black:炮": "c", "black:卒": "p" };
  const placement = board.map((row) => {
    let empty = 0, text = "";
    for (const piece of row) {
      if (!piece) empty += 1;
      else {
        if (empty) text += empty;
        empty = 0;
        text += toFen[`${piece.color}:${piece.name}`];
      }
    }
    return text + (empty || "");
  }).join("/");
  return `${placement} ${side === "black" ? "b" : "w"} - - 0 1`;
}

export function getLegalMoves(board, x, y) {
  const selected = board[y]?.[x];
  if (!selected) return [];
  const moves = [];
  for (let ty = 0; ty < 10; ty += 1) for (let tx = 0; tx < 9; tx += 1) {
    if (!inside(tx, ty) || (tx === x && ty === y) || !attacks(board, x, y, tx, ty)) continue;
    const next = board.map((row) => row.slice());
    next[ty][tx] = next[y][x];
    next[y][x] = null;
    if (!inCheck(next, selected.color)) moves.push(`${x}${y}${tx}${ty}`);
  }
  return moves;
}

export function notation(board, coord) {
  const [fx, fy, tx, ty] = [...coord].map(Number);
  const piece = board[fy]?.[fx];
  if (!piece) return coord;
  const file = (x) => piece.color === "red" ? 9 - x : x + 1;
  const direction = fy === ty ? "-" : ((piece.color === "red" ? ty < fy : ty > fy) ? "." : "/");
  const destination = fy === ty || fx !== tx ? file(tx) : Math.abs(ty - fy);
  const symbol = { "車": "X", "馬": "M", "相": "T", "象": "T", "仕": "S", "士": "S", "帥": "Tg", "將": "Tg", "炮": "P", "兵": "B", "卒": "B" }[piece.name];
  return `${symbol}${file(fx)}${direction}${destination}`;
}

export function createBoardEditor(host, options) {
  let board = parseFen(options.fen).board;
  let side = parseFen(options.fen).side;
  let selected = null;
  let legal = [];
  let last = {};
  let analysisMove = null;
  let setupMode = false;
  let dragging = null;
  const renderer = window.XiangqiBoardRenderer;

  function draw() {
    renderer.render(host, board, last);
    if (analysisMove) {
      host.querySelector(`[data-x="${analysisMove.from.x}"][data-y="${analysisMove.from.y}"]`)?.classList.add("engine-best-from");
      host.querySelector(`[data-x="${analysisMove.to.x}"][data-y="${analysisMove.to.y}"]`)?.classList.add("engine-best-to");
    }
    host.querySelectorAll(".point").forEach((point) => {
      const x = Number(point.dataset.x), y = Number(point.dataset.y);
      if (legal.includes(`${selected?.x}${selected?.y}${x}${y}`)) point.classList.add("editor-legal-target");
      if (selected?.x === x && selected?.y === y) point.classList.add("editor-selected-point");
    });
    host.querySelectorAll(".piece").forEach((piece) => {
      piece.draggable = true;
      piece.addEventListener("dragstart", (event) => {
        const point = piece.closest(".point");
        dragging = { x: Number(point.dataset.x), y: Number(point.dataset.y) };
      });
    });
  }

  function setFen(fen) {
    const parsed = parseFen(fen);
    board = parsed.board;
    side = parsed.side;
    selected = null;
    legal = [];
    last = {};
    draw();
  }

  function setPosition(nextBoard, nextSide, move) {
    board = nextBoard.map((row) => row.slice());
    side = nextSide;
    selected = null;
    legal = [];
    last = move || {};
    analysisMove = null;
    draw();
  }

  function selectOrMove(x, y) {
    const piece = board[y][x];
    if (setupMode) {
      options.onSetupSquare?.({ board, x, y, piece, setBoard: (next) => setPosition(next, side) });
      return;
    }
    if (selected) {
      const coord = `${selected.x}${selected.y}${x}${y}`;
      if (legal.includes(coord)) {
        const old = { ...selected };
        const next = board.map((row) => row.slice());
        next[y][x] = next[old.y][old.x];
        next[old.y][old.x] = null;
        const moveNotation = notation(board, coord);
        const movedPiece = board[old.y][old.x];
        if (inCheck(next, movedPiece.color)) options.onWarning?.("Nước đi khiến Tướng bị chiếu hoặc lộ mặt Tướng.");
        const move = { from: old, to: { x, y }, color: movedPiece.color };
        setPosition(next, movedPiece.color === "red" ? "black" : "red", move);
        options.onMove?.({ move_coord: coord, move_notation: moveNotation, board: next, side });
        return;
      }
    }
    if (piece) {
      if (piece.color !== side) {
        selected = null;
        legal = [];
        draw();
        return;
      }
      selected = { x, y };
      legal = getLegalMoves(board, x, y);
      draw();
    } else {
      selected = null;
      legal = [];
      draw();
    }
  }

  host.addEventListener("click", (event) => {
    const point = event.target.closest(".point");
    if (point) selectOrMove(Number(point.dataset.x), Number(point.dataset.y));
  });
  host.addEventListener("dragover", (event) => {
    if (dragging) event.preventDefault();
  });
  host.addEventListener("drop", (event) => {
    if (!dragging) return;
    const point = event.target.closest(".point");
    if (!point) return;
    event.preventDefault();
    selected = dragging;
    legal = getLegalMoves(board, dragging.x, dragging.y);
    dragging = null;
    selectOrMove(Number(point.dataset.x), Number(point.dataset.y));
  });
  draw();
  return {
    get board() { return board; },
    get side() { return side; },
    get fen() { return boardToFen(board, side); },
    get setupMode() { return setupMode; },
    set setupMode(value) { setupMode = Boolean(value); selected = null; legal = []; draw(); },
    setFen,
    setPosition,
    markAnalysisMove(coord) {
      if (!coord || !/^[0-8][0-9][0-8][0-9]$/.test(coord)) {
        analysisMove = null;
      } else {
        const [fx, fy, tx, ty] = [...coord].map(Number);
        analysisMove = { from: { x: fx, y: fy }, to: { x: tx, y: ty } };
      }
      draw();
    },
    setSide(value) { side = value; draw(); },
    reset() { setFen(""); },
    redraw: draw,
  };
}
