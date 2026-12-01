import assert from "node:assert/strict";
import test from "node:test";
import { boardToFen, notation, parseFen } from "../admin/editor/editor-board.js";

test("FEN parsing preserves the side to move and board placement", () => {
  const fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 1";
  const parsed = parseFen(fen);

  assert.equal(parsed.side, "black");
  assert.equal(boardToFen(parsed.board, parsed.side), fen);
});

test("FEN parser rejects malformed turn, ranks, and fields", () => {
  assert.throws(() => parseFen("9/9/9/9/9/9/9/9/9/9 x - - 0 1"), /lượt đi/);
  assert.throws(() => parseFen("9/9/9/9/9/9/9/9/9/8 w - - 0 1"), /9 giao điểm/);
  assert.throws(() => parseFen("9/9/9/9/9/9/9/9/9/9 w - - nope 1"), /số nguyên/);
});

test("notation uses Vietnamese soldier abbreviation", () => {
  const board = Array.from({ length: 10 }, () => Array(9).fill(null));
  board[4][2] = { color: "red", name: "兵" };

  assert.equal(notation(board, "2434"), "B7-6");
});
