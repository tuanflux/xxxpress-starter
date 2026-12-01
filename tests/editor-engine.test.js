import assert from "node:assert/strict";
import test from "node:test";

import { uciToCoord } from "../admin/editor/editor-engine.js";

test("UCI coordinates convert to editor board coordinates", () => {
  assert.equal(uciToCoord("h2e2"), "7747");
  assert.equal(uciToCoord("b9c7"), "1022");
  assert.equal(uciToCoord("invalid"), null);
});
