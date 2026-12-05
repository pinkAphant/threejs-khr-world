import {
  NeighborhoodRecipeError,
  assertRecipeShape,
  assertValidRecipe,
  canonicalNeighborhoodJson,
  editNeighborhoodLot,
  generateNeighborhood,
  neighborhoodAssetRefs,
  scaffoldNeighborhood,
  validateNeighborhood,
  type FurnishingLevel,
  type NeighborhoodGenerationInput,
  type NeighborhoodLotPatch,
  type NeighborhoodRecipe,
  type NeighborhoodResourceCounts,
  type NeighborhoodWarning,
  type ValidationReceipt,
} from "./neighborhoodGenerator";
import type { NeighborhoodAssetRef, RciDensity } from "./neighborhoodRciCatalog";
import type {
  NeighborhoodRuntimeAdapter,
  NeighborhoodSceneTransaction,
} from "./neighborhoodRuntimeAdapter";

export type { NeighborhoodSceneTransaction } from "./neighborhoodRuntimeAdapter";

export const NEIGHBORHOOD_OPERATIONS = [
  "generate_neighborhood",
  "edit_neighborhood",
  "scaffold_neighborhood",
  "validate_neighborhood",
] as const;

export type NeighborhoodOperationName = (typeof NEIGHBORHOOD_OPERATIONS)[number];

interface OperationEnvelope {
  operation: NeighborhoodOperationName;
  operationId: string;
  expectedWorldRevision: number;
}

export type NeighborhoodPlanOperationRequest = NeighborhoodGenerationInput & OperationEnvelope & {
  operation: "generate_neighborhood" | "scaffold_neighborhood";
};

export interface NeighborhoodEditOperationRequest extends OperationEnvelope {
  operation: "edit_neighborhood";
  neighborhoodId: string;
  lotId: string;
  patch: NeighborhoodLotPatch;
}

export interface NeighborhoodValidateOperationRequest extends OperationEnvelope {
  operation: "validate_neighborhood";
  recipe: NeighborhoodRecipe;
}

export type NeighborhoodOperationRequest =
  | NeighborhoodPlanOperationRequest
  | NeighborhoodEditOperationRequest
  | NeighborhoodValidateOperationRequest;

export interface NeighborhoodOperationResult {
  operation: NeighborhoodOperationName;
  operationId: string;
  ok: boolean;
  worldRevision: number;
  committed: boolean;
  recipe: NeighborhoodRecipe;
  assetRefs: NeighborhoodAssetRef[];
  warnings: NeighborhoodWarning[];
  validationReceipts: ValidationReceipt[];
  resourceCounts: NeighborhoodResourceCounts;
  liveTraversalProven: false;
  glbReloadProven: false;
}

export class NeighborhoodOperationError extends Error {
  readonly code: string;
  readonly validationReceipts: ValidationReceipt[];

  constructor(code: string, message: string, validationReceipts: ValidationReceipt[] = []) {
    super(message);
    this.name = "NeighborhoodOperationError";
    this.code = code;
    this.validationReceipts = validationReceipts;
  }
}

function envelope(input: unknown): OperationEnvelope {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new NeighborhoodOperationError("SCHEMA_INVALID", "Operation request must be an object");
  }
  const raw = input as Record<string, unknown>;
  if (typeof raw.operation !== "string" || !NEIGHBORHOOD_OPERATIONS.includes(raw.operation as NeighborhoodOperationName)) {
    throw new NeighborhoodOperationError("OPERATION_UNKNOWN", `Unknown neighborhood operation ${String(raw.operation)}`);
  }
  if (typeof raw.operationId !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(raw.operationId)) {
    throw new NeighborhoodOperationError("SCHEMA_INVALID", "operationId must contain 1..80 letters, digits, underscores, or hyphens");
  }
  if (typeof raw.expectedWorldRevision !== "number" || !Number.isSafeInteger(raw.expectedWorldRevision) || raw.expectedWorldRevision < 0) {
    throw new NeighborhoodOperationError("SCHEMA_INVALID", "expectedWorldRevision must be a non-negative integer");
  }
  return {
    operation: raw.operation as NeighborhoodOperationName,
    operationId: raw.operationId,
    expectedWorldRevision: raw.expectedWorldRevision,
  };
}

function translate(error: unknown): never {
  if (error instanceof NeighborhoodOperationError) throw error;
  if (error instanceof NeighborhoodRecipeError) {
    throw new NeighborhoodOperationError(error.code, error.message, error.receipts);
  }
  throw error;
}

/**
 * MCP-friendly operation service. Replay state is process-local and keyed by
 * operationId; the adapter owns durable world state and atomic scene mutation.
 */
export class NeighborhoodOperationService {
  private readonly completed = new Map<string, { fingerprint: string; result: NeighborhoodOperationResult }>();

  constructor(private readonly adapter: NeighborhoodRuntimeAdapter) {}

  async execute(input: NeighborhoodOperationRequest): Promise<NeighborhoodOperationResult> {
    try {
      const meta = envelope(input);
      const fingerprint = canonicalNeighborhoodJson(input);
      const completed = this.completed.get(meta.operationId);
      if (completed) {
        if (completed.fingerprint !== fingerprint) {
          throw new NeighborhoodOperationError("OPERATION_ID_REUSED", `Operation ${meta.operationId} was already used for different input`);
        }
        return structuredClone(completed.result);
      }

      const revision = await this.adapter.getWorldRevision();
      if (revision !== meta.expectedWorldRevision) {
        throw new NeighborhoodOperationError(
          "STALE_WORLD_REVISION",
          `Expected world revision ${meta.expectedWorldRevision}, actual ${revision}; no scene mutation was requested`,
        );
      }

      let result: NeighborhoodOperationResult;
      if (meta.operation === "validate_neighborhood") {
        result = await this.validate(input as NeighborhoodValidateOperationRequest, revision);
      } else if (meta.operation === "edit_neighborhood") {
        result = await this.edit(input as NeighborhoodEditOperationRequest);
      } else {
        result = await this.plan(input as NeighborhoodPlanOperationRequest);
      }
      this.completed.set(meta.operationId, { fingerprint, result: structuredClone(result) });
      return result;
    } catch (error) {
      translate(error);
    }
  }

  private async plan(request: NeighborhoodPlanOperationRequest): Promise<NeighborhoodOperationResult> {
    const existing = await this.adapter.readNeighborhood(request.neighborhoodId);
    if (existing) throw new NeighborhoodOperationError("NEIGHBORHOOD_EXISTS", `Neighborhood ${request.neighborhoodId} already exists`);
    const { operation: _operation, operationId: _operationId, expectedWorldRevision: _revision, ...generation } = request;
    const recipe = request.operation === "scaffold_neighborhood"
      ? scaffoldNeighborhood(generation)
      : generateNeighborhood(generation);
    const validation = assertValidRecipe(recipe);
    const transaction: NeighborhoodSceneTransaction = {
      kind: request.operation === "scaffold_neighborhood" ? "scaffold" : "generate",
      operationId: request.operationId,
      expectedWorldRevision: request.expectedWorldRevision,
      neighborhoodId: recipe.id,
      previousRecipe: null,
      recipe,
      assetRefs: neighborhoodAssetRefs(recipe),
      validationReceipts: validation.receipts,
    };
    const worldRevision = await this.adapter.commitNeighborhood(transaction);
    return this.result(request, true, worldRevision, recipe, validation.receipts, validation.warnings, validation.counts);
  }

  private async edit(request: NeighborhoodEditOperationRequest): Promise<NeighborhoodOperationResult> {
    if (typeof request.neighborhoodId !== "string" || typeof request.lotId !== "string" || !request.patch || typeof request.patch !== "object") {
      throw new NeighborhoodOperationError("SCHEMA_INVALID", "edit_neighborhood requires neighborhoodId, lotId, and patch");
    }
    const previous = await this.adapter.readNeighborhood(request.neighborhoodId);
    if (!previous) throw new NeighborhoodOperationError("NEIGHBORHOOD_NOT_FOUND", `Unknown neighborhood ${request.neighborhoodId}`);
    const recipe = editNeighborhoodLot(previous, request.lotId, request.patch);
    const validation = assertValidRecipe(recipe);
    if (canonicalNeighborhoodJson(recipe) === canonicalNeighborhoodJson(previous)) {
      return this.result(request, false, request.expectedWorldRevision, recipe, validation.receipts, validation.warnings, validation.counts);
    }
    const transaction: NeighborhoodSceneTransaction = {
      kind: "edit",
      operationId: request.operationId,
      expectedWorldRevision: request.expectedWorldRevision,
      neighborhoodId: recipe.id,
      previousRecipe: previous,
      recipe,
      assetRefs: neighborhoodAssetRefs(recipe),
      validationReceipts: validation.receipts,
    };
    const worldRevision = await this.adapter.commitNeighborhood(transaction);
    return this.result(request, true, worldRevision, recipe, validation.receipts, validation.warnings, validation.counts);
  }

  private async validate(
    request: NeighborhoodValidateOperationRequest,
    revision: number,
  ): Promise<NeighborhoodOperationResult> {
    const recipe = assertRecipeShape(request.recipe);
    const validation = validateNeighborhood(recipe);
    return this.result(request, false, revision, recipe, validation.receipts, validation.warnings, validation.counts, validation.ok);
  }

  private result(
    request: OperationEnvelope,
    committed: boolean,
    worldRevision: number,
    recipe: NeighborhoodRecipe,
    receipts: ValidationReceipt[],
    warningList: NeighborhoodWarning[],
    counts: NeighborhoodResourceCounts,
    ok = true,
  ): NeighborhoodOperationResult {
    return {
      operation: request.operation,
      operationId: request.operationId,
      ok,
      worldRevision,
      committed,
      recipe,
      assetRefs: neighborhoodAssetRefs(recipe),
      warnings: warningList,
      validationReceipts: receipts,
      resourceCounts: counts,
      liveTraversalProven: false,
      glbReloadProven: false,
    };
  }
}

export const NEIGHBORHOOD_OPERATION_SCHEMA_HINTS = {
  density: ["light", "medium", "dense"] satisfies RciDensity[],
  furnishingLevel: ["none", "full"] satisfies FurnishingLevel[],
} as const;
