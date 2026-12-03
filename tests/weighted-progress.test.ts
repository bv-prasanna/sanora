import test from "node:test";
import assert from "node:assert/strict";
import { calculateWeightedProgress } from "../dist/src/domain/weighted-progress.js";

test("weights physical progress by task importance", () => {
  assert.equal(calculateWeightedProgress([
    { progressPercent: 100, weight: 1 },
    { progressPercent: 0, weight: 3 }
  ]), 25);
});

test("excludes cancelled tasks from progress denominator", () => {
  assert.equal(calculateWeightedProgress([
    { progressPercent: 50, weight: 2 },
    { progressPercent: 0, weight: 100, status: "CANCELLED" }
  ]), 50);
});

test("clamps progress and rejects invalid weights", () => {
  assert.equal(calculateWeightedProgress([{ progressPercent: 150, weight: 2 }]), 100);
  assert.throws(() => calculateWeightedProgress([{ progressPercent: 50, weight: 0 }]));
});

test("returns zero for an empty or fully cancelled work plan", () => {
  assert.equal(calculateWeightedProgress([]), 0);
  assert.equal(calculateWeightedProgress([{ progressPercent: 75, weight: 2, status: "CANCELLED" }]), 0);
});

test("normalises missing, non-numeric and negative progress to zero", () => {
  assert.equal(calculateWeightedProgress([
    { progressPercent: Number.NaN, weight: 1 },
    { progressPercent: -20, weight: 1 }
  ]), 0);
});

test("accepts numeric-string progress and rejects non-finite active weights", () => {
  assert.equal(calculateWeightedProgress([{ progressPercent: "40" as unknown as number, weight: 1 }]), 40);
  assert.throws(() => calculateWeightedProgress([{ progressPercent: 10, weight: Number.NaN }]), /positive finite weight/);
  assert.throws(() => calculateWeightedProgress([{ progressPercent: 10, weight: Number.POSITIVE_INFINITY }]), /positive finite weight/);
});
