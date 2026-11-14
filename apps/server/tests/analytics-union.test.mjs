import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { addRegister, mergeRegisters, estimate } from "../src/analytics.mjs";

test("period activity unions sketches across dates/platforms without counting an installation twice", () => {
  const sketch = (ids) =>
    ids.reduce(
      (registers, id) =>
        addRegister(registers, createHash("sha256").update(id).digest("hex"))
          .registers,
      undefined,
    );
  const monday = sketch(["a", "b"]);
  const tuesday = sketch(["a", "c"]);
  const windows = sketch(["c"]);
  assert.equal(estimate(monday) + estimate(tuesday) + estimate(windows), 5);
  const period = estimate(mergeRegisters([monday, tuesday, windows]));
  assert.equal(period, 3);
  assert.equal(estimate(mergeRegisters([monday, monday])), 2);
  assert.equal(estimate(mergeRegisters([])), 0);
  assert.ok(period <= estimate(sketch(["a", "b", "c", "older-installation"])));
  assert.throws(() => mergeRegisters([Buffer.alloc(1)]));
});
