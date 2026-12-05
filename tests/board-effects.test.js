const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadBrowserModule(file, globalName, extra = {}) {
  const context = { window: {}, ...extra };
  vm.runInNewContext(
    fs.readFileSync(path.join(process.cwd(), file), "utf8"),
    context,
    { filename: file },
  );
  return context.window[globalName];
}

test("check detection uses Xiangqi piece attacks", () => {
  const rules = loadBrowserModule("js/xiangqi-rules.js", "XiangqiRules");
  const board = Array.from({ length: 10 }, () => Array(9).fill(null));
  board[9][4] = { color: "red", name: "帥" };
  board[0][4] = { color: "black", name: "車" };

  assert.equal(rules.isKingInCheck(board, "red"), true);
  board[5][4] = { color: "red", name: "兵" };
  assert.equal(rules.isKingInCheck(board, "red"), false);
});

test("move sound selection keeps the required priority", () => {
  const sound = loadBrowserModule("js/sound-manager.js", "ChessPressSoundManager", {
    document: { addEventListener() {} },
    fetch: () => Promise.resolve({ ok: false }),
  });

  assert.equal(sound.chooseMoveSound({ end: true, check: true, capture: true }), "end");
  assert.equal(sound.chooseMoveSound({ check: true, capture: true }), "check");
  assert.equal(sound.chooseMoveSound({ capture: true }), "eat");
  assert.equal(sound.chooseMoveSound({ engine: true }), "engine");
  assert.equal(sound.chooseMoveSound({}), "move");
  assert.equal(sound.chooseMoveSound({ undo: true, end: true }), "undo");
});

test("board animator detects one move and reports screen-space vectors", () => {
  const animator = loadBrowserModule("js/board-animator.js", "ChessPressBoardAnimator");
  const before = Array.from({ length: 10 }, () => Array(9).fill(null));
  const after = before.map((row) => row.slice());
  before[9][0] = { color: "red", name: "車" };
  before[9][1] = { color: "black", name: "卒" };
  after[9][0] = null;
  after[9][1] = before[9][0];
  const snapshot = { board: before, cells: [], frame: {} };
  const move = animator.detectMove(snapshot, after);

  assert.equal(move.from.x, 0);
  assert.equal(move.to.x, 1);
  assert.equal(move.capturedPiece.name, "卒");
  const backward = animator.detectMove({ board: after, cells: [], frame: {} }, before, "backward");
  assert.equal(backward.from.x, 1);
  assert.equal(backward.to.x, 0);
  const vector = animator.getScreenVector(
    { left: 10, top: 20, width: 10, height: 10 },
    { left: 40, top: 60, width: 10, height: 10 },
  );
  assert.equal(vector.x, 30);
  assert.equal(vector.y, 40);
});

test("renderer marks both move endpoints with the mover's side color", () => {
  const renderer = loadBrowserModule("js/board-renderer.js", "XiangqiBoardRenderer");
  const container = { innerHTML: "" };
  const board = Array.from({ length: 10 }, () => Array(9).fill(null));
  board[4][3] = { color: "black", name: "車" };

  renderer.render(container, board, {
    from: { x: 2, y: 4 },
    to: { x: 3, y: 4 },
    color: "black",
  });

  assert.match(container.innerHTML, /class="point hl-from hl-black" data-x="2" data-y="4"/);
  assert.match(container.innerHTML, /class="point hl-to hl-black" data-x="3" data-y="4"/);
});

test("flip starts in standard orientation and is not persisted", () => {
  const saved = new Map([["chesspress.flip", "true"]]);
  const reads = [];
  const writes = [];
  const classes = new Set();
  const board = { classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) } };
  const buttons = ["sound", "motion", "flip"].map((key) => ({
    dataset: { boardEffect: key },
    attributes: {},
    classList: { toggle() {} },
    setAttribute(name, value) { this.attributes[name] = value; },
  }));
  let clickHandler;
  const window = {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    localStorage: {
      getItem(key) { reads.push(key); return saved.get(key) ?? null; },
      setItem(key, value) { writes.push(key); saved.set(key, value); },
    },
    ChessPressSoundManager: { setEnabled() {} },
    ChessPressBoardAnimator: { setEnabled() {}, cancel() {} },
  };
  const document = {
    addEventListener(name, handler) { if (name === "click") clickHandler = handler; },
    querySelectorAll(selector) {
      if (selector === ".board") return [board];
      if (selector === "[data-board-effect]") return buttons;
      return [];
    },
  };
  const context = { window, document };
  vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), "js/board-effects-ui.js"), "utf8"), context);

  assert.equal(classes.has("is-board-flipped"), false);
  assert.equal(reads.includes("chesspress.flip"), false);
  clickHandler({ target: { closest: () => buttons[2] } });

  assert.equal(classes.has("is-board-flipped"), true);
  assert.equal(writes.includes("chesspress.flip"), false);
});

test("full evaluation graph renders red-positive and black-negative areas", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");
  const chart = { classList: { contains: () => false }, innerHTML: "" };

  analysis.renderChart(chart, [-98, 120, -30], 2);

  assert.match(chart.innerHTML, /class="eval-area-positive"/);
  assert.match(chart.innerHTML, /class="eval-area-negative"/);
  assert.match(chart.innerHTML, /class="eval-grid-zero"/);
  assert.match(chart.innerHTML, /eval-axis-label eval-axis-top">\+/);
  assert.match(chart.innerHTML, /eval-axis-label eval-axis-bottom">-/);
});
