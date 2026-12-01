import assert from "node:assert/strict";
import test from "node:test";

import {
  addMove, createTree, deleteBranch, indexTree, moveNumberLabel, pathToNode, promoteMove, renderTree,
} from "../admin/editor/editor-tree.js";

test("move tree supports alternate lines, promotion, and branch deletion", () => {
  const tree = createTree();
  const main = addMove(tree, tree.id, { move_coord: "1727", move_notation: "P8-7" });
  const alternate = addMove(tree, tree.id, { move_coord: "7776", move_notation: "P2-3" });
  main.comment = "Giữ nguyên lời bình chú";
  const continuation = addMove(tree, main.id, { move_coord: "1022", move_notation: "M8.7" });

  assert.deepEqual(tree.children.map((node) => node.id), [main.id, alternate.id]);
  assert.equal(promoteMove(tree, alternate.id), true);
  assert.deepEqual(tree.children.map((node) => node.id), [alternate.id, main.id]);
  assert.deepEqual(pathToNode(tree, continuation.id).map((node) => node.id), [main.id, continuation.id]);
  assert.equal(indexTree(tree).nodes.get(main.id).comment, "Giữ nguyên lời bình chú");
  assert.equal(deleteBranch(tree, alternate.id), true);
  assert.deepEqual(tree.children.map((node) => node.id), [main.id]);

  const restored = JSON.parse(JSON.stringify(tree));
  assert.equal(restored.children[0].comment, "Giữ nguyên lời bình chú");
  assert.equal(restored.children[0].children[0].move_notation, "M8.7");
});

test("move tree renders flat continuations, branch indentation, and paired numbering", () => {
  const tree = createTree();
  const red = addMove(tree, tree.id, { move_coord: "1727", move_notation: "P2-5" });
  const black = addMove(tree, red.id, { move_coord: "1022", move_notation: "P8-5" });
  addMove(tree, black.id, { move_coord: "7776", move_notation: "B2-3" });
  const redVariation = addMove(tree, red.id, { move_coord: "7776", move_notation: "B2-3" });
  addMove(tree, redVariation.id, { move_coord: "1022", move_notation: "P8-5" });
  const host = { innerHTML: "", onclick: null };

  renderTree(host, tree, "root", () => {}, "red", 1);
  assert.match(host.innerHTML, /1\./);
  assert.match(host.innerHTML, /1\.\.\./);
  assert.match(host.innerHTML, /class="editor-variation-group"/);
  assert.equal((host.innerHTML.match(/class="editor-move-line /g) || []).length, 5);
  assert.equal(host.innerHTML.includes("editor-move-children"), false);
  assert.equal(moveNumberLabel("black", 1), "1...");
  assert.equal(moveNumberLabel("red", 2), "2.");

  renderTree(host, tree, "root", () => {}, "black", 1);
  assert.match(host.innerHTML, /1\.\.\./);
  assert.match(host.innerHTML, /2\./);
});
