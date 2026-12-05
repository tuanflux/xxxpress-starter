const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const context = { window: {} };
vm.runInNewContext(
  fs.readFileSync(path.join(process.cwd(), "js/move-tactical-classifier.js"), "utf8"),
  context,
  { filename: "js/move-tactical-classifier.js" },
);
const classifier = context.window.ChessPressMoveTacticalClassifier;

test("classifies a severe eval loss for Red and Black from the mover's perspective", () => {
  assert.equal(classifier.classifyMove({ red_scores: [20, 230, 15] }, 3)?.kind, "blunder");
  assert.equal(classifier.classifyMove({ red_scores: [20, 230] }, 2)?.kind, "blunder");
});

test("classifies responses that preserve a newly opened advantage", () => {
  assert.equal(classifier.classifyMove({ red_scores: [0, 200, 190] }, 3)?.kind, "excellent");
  assert.equal(classifier.classifyMove({ red_scores: [0, 200, 120] }, 3)?.kind, "good");
});

test("marks returning most of a newly opened advantage as a blunder", () => {
  assert.equal(classifier.classifyMove({ red_scores: [0, 200, 80] }, 3)?.kind, "blunder");
});

test("ignores missing and mate-sentinel evaluations", () => {
  assert.equal(classifier.classifyMove({ red_scores: [null, 200] }, 2), null);
  assert.equal(classifier.classifyMove({ red_scores: [20, 10000, 0] }, 3), null);
  assert.equal(classifier.classifyMove({
    red_scores: [20, 200, 190],
    eval_curve: [{ ply: 2, mate: 1 }],
  }, 3), null);
});

test("classifies every evaluated ply without rewriting its raw scores", () => {
  const analysis = { red_scores: [0, 200, 190] };
  const original = analysis.red_scores.slice();

  assert.deepEqual(
    Array.from(classifier.classifyMoves(analysis), (move) => move?.kind || null),
    [null, "blunder", "excellent"],
  );
  assert.deepEqual(Array.from(analysis.red_scores), original);
});
