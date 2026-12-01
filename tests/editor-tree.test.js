import assert from "node:assert/strict";
import test from "node:test";

import {
  addMove, createTree, deleteBranch, indexTree, pathToNode, promoteMove,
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
