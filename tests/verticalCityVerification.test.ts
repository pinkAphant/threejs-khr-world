import test from "node:test";
import assert from "node:assert/strict";
import { assertCompleteCheckCoverage } from "../src/integration/verticalCityVerification";

test("verification coverage rejects silently omitted checks", () => {
  assert.throws(
    () => assertCompleteCheckCoverage(["tower-elevator"], [], "elevator"),
    /elevator verification missing: tower-elevator/,
  );
});

test("verification coverage rejects duplicate and unexpected checks", () => {
  assert.throws(
    () => assertCompleteCheckCoverage(
      ["tower-elevator"],
      [{ id: "tower-elevator" }, { id: "tower-elevator" }],
      "elevator",
    ),
    /duplicate elevator verification: tower-elevator/,
  );
  assert.throws(
    () => assertCompleteCheckCoverage(["tower-elevator"], [{ id: "hotel-elevator" }], "elevator"),
    /unexpected elevator verification: hotel-elevator/,
  );
});

test("verification coverage accepts every expected check exactly once", () => {
  assert.doesNotThrow(() => assertCompleteCheckCoverage(
    ["tower-elevator", "hotel-elevator"],
    [{ id: "hotel-elevator" }, { id: "tower-elevator" }],
    "elevator",
  ));
});
