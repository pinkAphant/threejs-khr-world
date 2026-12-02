import test from "node:test";
import assert from "node:assert/strict";
import { NEIGHBORHOOD_OPERATION_JSON_SCHEMAS } from "../src/core/neighborhoodOperationSchemas";

test("JSON schemas expose exactly the four explicit neighborhood operations", () => {
  assert.deepEqual(Object.keys(NEIGHBORHOOD_OPERATION_JSON_SCHEMAS).sort(), [
    "edit_neighborhood",
    "generate_neighborhood",
    "scaffold_neighborhood",
    "validate_neighborhood",
  ]);
  for (const [operation, schema] of Object.entries(NEIGHBORHOOD_OPERATION_JSON_SCHEMAS)) {
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(schema.properties.operation.const, operation);
    assert.ok(schema.required.includes("operation"));
    assert.ok(schema.required.includes("operationId"));
    assert.ok(schema.required.includes("expectedWorldRevision"));
  }
});

test("generation schemas require every planning input and validation requires a recipe", () => {
  for (const operation of ["generate_neighborhood", "scaffold_neighborhood"] as const) {
    const schema = NEIGHBORHOOD_OPERATION_JSON_SCHEMAS[operation];
    for (const field of ["seed", "bounds", "roadGraph", "rciMix", "density", "palette", "skinPack"]) {
      assert.ok(schema.required.includes(field), `${operation} missing ${field}`);
    }
  }
  assert.ok(NEIGHBORHOOD_OPERATION_JSON_SCHEMAS.validate_neighborhood.required.includes("recipe"));
  assert.ok(NEIGHBORHOOD_OPERATION_JSON_SCHEMAS.edit_neighborhood.required.includes("patch"));
});
