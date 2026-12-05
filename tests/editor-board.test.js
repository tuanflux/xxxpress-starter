import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { boardToFen, getLegalMoves, notation, parseFen } from "../admin/editor/editor-board.js";

const ruleContext = { window: {} };
vm.runInNewContext(
  readFileSync(path.join(process.cwd(), "js/xiangqi-rules.js"), "utf8"),
  ruleContext,
);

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

test("legal move generation delegates to the shared Xiangqi rules", () => {
  const previousWindow = globalThis.window;
  globalThis.window = ruleContext.window;
  try {
    const board = parseFen("rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1").board;
    assert.deepEqual(getLegalMoves(board, 0, 6), ["0605"]);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
