const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadBrowserModule(file, globalName) {
  const context = { window: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(process.cwd(), file), "utf8"),
    context,
    { filename: file },
  );
  return context.window[globalName];
}

function loadBoardModules() {
  const context = { window: {} };
  for (const file of ["js/xiangqi-rules.js", "js/board-renderer.js"]) {
    vm.runInNewContext(
      fs.readFileSync(path.join(process.cwd(), file), "utf8"),
      context,
      { filename: file },
    );
  }
  return {
    renderer: context.window.XiangqiBoardRenderer,
    rules: context.window.XiangqiRules,
  };
}

test("score table reads nested Pikafish summaries and preserves zero values", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");
  const table = { innerHTML: "" };

  analysis.renderScoreTable(table, {
    red_scores: [0, 100],
    pikafish: { score: { r_o: "0.0", b_o: "9.0", r_t: "0.0", b_t: "9.0" } },
  }, null, null);

  assert.match(table.innerHTML, /score-value red">0\.0/);
  assert.match(table.innerHTML, /score-value black">9\.0/);
  assert.doesNotMatch(table.innerHTML, /score-value red">—/);
});

test("score table derives the complete summary when only the graph series exists", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");
  const table = { innerHTML: "" };

  analysis.renderScoreTable(table, { red_scores: [5, 6, 8] }, null, null);

  assert.match(table.innerHTML, /score-value red">10\.0/);
  assert.match(table.innerHTML, /score-value black">10\.0/);
  assert.doesNotMatch(table.innerHTML, /score-value(?: red| black)">—/);
});

test("compact chart renders a touch-targetable sparkline", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");
  const chart = { classList: { contains: (name) => name === "ai-sparkline" }, innerHTML: "" };

  analysis.renderChart(chart, [-100, 120, 0], 2);

  assert.match(chart.innerHTML, /viewBox="0 0 360 42"/);
  assert.match(chart.innerHTML, /eval-current-point/);
});

test("full chart keeps HTML axis labels and scales a quiet game to ±40", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");
  const chart = { classList: { contains: () => false }, innerHTML: "" };

  analysis.renderChart(chart, [-29, 0, 29], 2);

  assert.match(chart.innerHTML, /eval-axis-label eval-axis-top">\+40/);
  assert.match(chart.innerHTML, /eval-axis-label eval-axis-middle">0/);
  assert.match(chart.innerHTML, /eval-axis-label eval-axis-bottom">-40/);
  assert.match(chart.innerHTML, /class="eval-area-positive"/);
  assert.match(chart.innerHTML, /class="eval-area-negative"/);
  assert.match(chart.innerHTML, /class="eval-grid-zero"/);
  assert.match(chart.innerHTML, /data-scale="40"/);
  assert.doesNotMatch(chart.innerHTML, /<text\b/);
});

test("full chart rounds dynamic bounds for representative score ranges", () => {
  const analysis = loadBrowserModule("js/eval-analysis.js", "XiangqiEvalAnalysis");

  for (const [score, expectedBound] of [[0, 20], [85, 125], [180, 225], [600, 400]]) {
    const chart = { classList: { contains: () => false }, innerHTML: "" };
    analysis.renderChart(chart, [score], 1);

    assert.match(chart.innerHTML, new RegExp(`eval-axis-label eval-axis-top">\\+${expectedBound}`));
    assert.match(chart.innerHTML, new RegExp(`eval-axis-label eval-axis-bottom">-${expectedBound}`));
    assert.match(chart.innerHTML, new RegExp(`data-scale="${expectedBound}"`));
  }
});

test("shared board renderer places the coffee wordmark in the river", () => {
  const renderer = loadBrowserModule("js/board-renderer.js", "XiangqiBoardRenderer");
  const container = { innerHTML: "" };

  renderer.render(container, Array.from({ length: 10 }, () => Array(9).fill(null)));

  assert.match(container.innerHTML, /cafecotuong/);
  assert.match(container.innerHTML, /class="coffee-drop main-drop"/);
  assert.doesNotMatch(container.innerHTML, /楚 河|漢 界/);
});

test("invalid coordinate moves are skipped without markers and later moves remain navigable", () => {
  const { renderer } = loadBoardModules();
  const binit = "8979695949392919097717866646260600102030405060708012720323436383";

  for (const raw of ["4030", "3031"]) {
    const position = renderer.positionAt(binit, raw, 1);
    assert.equal(position.ply, 1);
    assert.equal(position.last.from, undefined);
    assert.equal(position.last.to, undefined);
    assert.equal(position.lastNotation, "");
    assert.equal(JSON.stringify(position.board), JSON.stringify(renderer.parseBinit(binit)));
    const container = { innerHTML: "" };
    renderer.render(container, position.board, position.last);
    assert.doesNotMatch(container.innerHTML, /hl-from|hl-to/);
  }

  const next = renderer.positionAt(binit, "40300605", 2);
  assert.equal(next.ply, 2);
  assert.equal(next.board[5][0]?.name, "兵");
  assert.deepEqual(JSON.parse(JSON.stringify(next.last.from)), { x: 0, y: 6 });
  assert.deepEqual(JSON.parse(JSON.stringify(next.last.to)), { x: 0, y: 5 });
});

test("shared move parser marks malformed and out-of-board coordinate groups invalid", () => {
  const { renderer } = loadBoardModules();

  assert.equal(renderer.parseMoves("4030")[0].valid, true);
  assert.equal(renderer.parseMoves("9947")[0].valid, false);
  assert.equal(renderer.parseMoves("403")[0].valid, false);
  assert.equal(renderer.parseMoves("40x0")[0].valid, false);
});
