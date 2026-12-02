import type {
  NeighborhoodRecipe,
  ValidationReceipt,
} from "./neighborhoodGenerator";
import type { NeighborhoodAssetRef } from "./neighborhoodRciCatalog";

/**
 * Atomic handoff boundary for a future protected ECS/world implementation.
 * commitNeighborhood must compare expectedWorldRevision again immediately
 * before mutation, apply the whole transaction or none of it, and return the
 * resulting world revision. No protected runtime files are changed by WO-C12-028.
 */
export interface NeighborhoodSceneTransaction {
  kind: "generate" | "edit" | "scaffold";
  operationId: string;
  expectedWorldRevision: number;
  neighborhoodId: string;
  previousRecipe: NeighborhoodRecipe | null;
  recipe: NeighborhoodRecipe;
  assetRefs: NeighborhoodAssetRef[];
  validationReceipts: ValidationReceipt[];
}

export interface NeighborhoodRuntimeAdapter {
  getWorldRevision(): number | Promise<number>;
  readNeighborhood(id: string): NeighborhoodRecipe | null | Promise<NeighborhoodRecipe | null>;
  commitNeighborhood(transaction: NeighborhoodSceneTransaction): number | Promise<number>;
}
