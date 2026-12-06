(() => {
  "use strict";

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

  function findKing(board, color) {
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        if (board[y][x]?.color === color && ["帥", "將"].includes(board[y][x].name)) return [x, y];
      }
    }
    return null;
  }

  function isKingInCheck(board, color) {
    const king = findKing(board, color);
    if (!king) return false;
    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        if (board[y][x]?.color !== color && board[y][x] && attacks(board, x, y, king[0], king[1])) return true;
      }
    }
    return false;
  }

  function isLegalMove(board, fromX, fromY, toX, toY) {
    if (!inside(fromX, fromY) || !inside(toX, toY) || (fromX === toX && fromY === toY)) return false;
    const piece = board[fromY][fromX];
    if (!piece || !attacks(board, fromX, fromY, toX, toY)) return false;
    const next = board.map((row) => row.slice());
    next[toY][toX] = piece;
    next[fromY][fromX] = null;
    return !isKingInCheck(next, piece.color);
  }

  function inCheck(board, color) {
    return !findKing(board, color) || isKingInCheck(board, color);
  }

  window.XiangqiRules = { attacks, inCheck, isKingInCheck, isLegalMove };
})();
