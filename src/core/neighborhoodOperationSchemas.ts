export interface NeighborhoodOperationJsonSchema {
  $schema: "https://json-schema.org/draft/2020-12/schema";
  $id: string;
  title: string;
  type: "object";
  additionalProperties: boolean;
  properties: {
    operation: { const: string };
    operationId: unknown;
    expectedWorldRevision: unknown;
    [key: string]: unknown;
  };
  required: string[];
  $defs?: Record<string, unknown>;
}

const operationId = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,80}$" } as const;
const revision = { type: "integer", minimum: 0 } as const;
const identifier = { type: "string", pattern: "^[a-zA-Z0-9_-]{1,80}$" } as const;
const density = { type: "string", enum: ["light", "medium", "dense"] } as const;
const furnishingLevel = { type: "string", enum: ["none", "full"], default: "full" } as const;

const planningDefs = {
  bounds: {
    type: "object",
    additionalProperties: false,
    properties: {
      minXSteps: { type: "integer" }, maxXSteps: { type: "integer" },
      minZSteps: { type: "integer" }, maxZSteps: { type: "integer" },
    },
    required: ["minXSteps", "maxXSteps", "minZSteps", "maxZSteps"],
  },
  exactVec: {
    type: "array",
    prefixItems: [
      { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
      { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
      { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
    ],
    items: false,
  },
  roadGraph: {
    type: "object",
    additionalProperties: false,
    properties: {
      nodes: {
        type: "array", minItems: 2, maxItems: 512,
        items: {
          type: "object", additionalProperties: false,
          properties: {
            id: identifier,
            xSteps: { type: "integer", minimum: -1048576, maximum: 1048576 },
            zSteps: { type: "integer", minimum: -1048576, maximum: 1048576 },
            position: { $ref: "#/$defs/exactVec" },
          },
          required: ["id"],
          anyOf: [
            { required: ["xSteps", "zSteps"], not: { required: ["position"] } },
            { required: ["position"], not: { anyOf: [{ required: ["xSteps"] }, { required: ["zSteps"] }] } },
          ],
        },
      },
      edges: {
        type: "array", minItems: 1, maxItems: 512,
        items: {
          type: "object", additionalProperties: false,
          properties: {
            id: identifier, a: identifier, b: identifier,
            halfWidthSteps: { type: "integer", minimum: 4, maximum: 96, default: 12 },
          },
          required: ["id", "a", "b"],
        },
      },
    },
    required: ["nodes", "edges"],
  },
  rciMix: {
    type: "object", additionalProperties: false,
    properties: {
      residential: { type: "integer", minimum: 0 },
      commercial: { type: "integer", minimum: 0 },
      industrial: { type: "integer", minimum: 0 },
    },
    required: ["residential", "commercial", "industrial"],
  },
} as const;

function planSchema(operation: "generate_neighborhood" | "scaffold_neighborhood"): NeighborhoodOperationJsonSchema {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://khr3.local/schemas/neighborhood/${operation}.schema.json`,
    title: operation,
    type: "object",
    additionalProperties: false,
    properties: {
      operation: { const: operation },
      operationId,
      expectedWorldRevision: revision,
      neighborhoodId: identifier,
      seed: { type: "string", minLength: 1, maxLength: 256 },
      bounds: { $ref: "#/$defs/bounds" },
      roadGraph: { $ref: "#/$defs/roadGraph" },
      rciMix: { $ref: "#/$defs/rciMix" },
      density,
      furnishingLevel,
      palette: identifier,
      skinPack: identifier,
      buildingCount: { type: "integer", minimum: 1, maximum: 256, default: 16 },
    },
    required: [
      "operation", "operationId", "expectedWorldRevision", "neighborhoodId", "seed", "bounds",
      "roadGraph", "rciMix", "density", "palette", "skinPack",
    ],
    $defs: planningDefs,
  };
}

const exactPose = {
  type: "array",
  prefixItems: [
    {
      type: "array", prefixItems: [
        { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
        { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
        { type: "array", prefixItems: [{ type: "string" }, { type: "string" }, { type: "integer", minimum: 0 }], items: false },
      ],
      items: false,
    },
    { type: "integer", minimum: 0, maximum: 11 },
  ],
  items: false,
} as const;

export const NEIGHBORHOOD_OPERATION_JSON_SCHEMAS = {
  generate_neighborhood: planSchema("generate_neighborhood"),
  scaffold_neighborhood: planSchema("scaffold_neighborhood"),
  edit_neighborhood: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://khr3.local/schemas/neighborhood/edit_neighborhood.schema.json",
    title: "edit_neighborhood",
    type: "object",
    additionalProperties: false,
    properties: {
      operation: { const: "edit_neighborhood" },
      operationId,
      expectedWorldRevision: revision,
      neighborhoodId: identifier,
      lotId: identifier,
      patch: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        properties: {
          assetId: identifier,
          density,
          furnishingLevel,
          palette: identifier,
          skinPack: identifier,
          pose: { $ref: "#/$defs/exactPose" },
        },
      },
    },
    required: ["operation", "operationId", "expectedWorldRevision", "neighborhoodId", "lotId", "patch"],
    $defs: { exactPose },
  },
  validate_neighborhood: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://khr3.local/schemas/neighborhood/validate_neighborhood.schema.json",
    title: "validate_neighborhood",
    type: "object",
    additionalProperties: false,
    properties: {
      operation: { const: "validate_neighborhood" },
      operationId,
      expectedWorldRevision: revision,
      recipe: {
        type: "object",
        properties: {
          format: { const: "khr3.c12.neighborhood-recipe" },
          version: { const: 1 },
          id: identifier,
          instances: { type: "array", minItems: 1, maxItems: 256 },
        },
        required: ["format", "version", "id", "instances"],
      },
    },
    required: ["operation", "operationId", "expectedWorldRevision", "recipe"],
  },
} as const satisfies Record<string, NeighborhoodOperationJsonSchema>;
