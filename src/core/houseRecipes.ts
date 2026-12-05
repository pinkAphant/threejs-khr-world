import {
  buildFootprint,
  compose,
  latticePose,
  placement,
  wrapYaw,
  type PiecePose,
  type PlacedPiece,
} from "@khr3/c12";

export const HOUSE_RECIPE_FORMAT = "khr3.c12.house-recipe" as const;
export const HOUSE_RECIPE_VERSION = 1 as const;
export const HOUSE_RECIPE_STORAGE_KEY = "khr3.world.house-recipes.v1";

export interface HouseOrigin {
  /** C12 0.25 m lattice coordinates; integers keep the exact cyclotomic contract. */
  xSteps: number;
  ySteps: number;
  zSteps: number;
  /** Exact SO(3) yaw index, 0..11. */
  yaw: number;
}

interface HouseModuleBase {
  id: string;
  xSteps: number;
  ySteps: number;
  zSteps: number;
  yaw: number;
}

export interface HouseFootprintModule extends HouseModuleBase {
  kind: "footprint";
  width: number;
  depth: number;
  storeys: number;
}

export interface HouseTriangleModule extends HouseModuleBase {
  kind: "foundation-triangle";
}

export type HouseModule = HouseFootprintModule | HouseTriangleModule;

export interface HouseRecipe {
  format: typeof HOUSE_RECIPE_FORMAT;
  version: typeof HOUSE_RECIPE_VERSION;
  id: string;
  name: string;
  modules: HouseModule[];
}

function assertInt(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

function cleanId(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) {
    throw new Error(`${label} must contain 1..80 letters, digits, underscores, or hyphens`);
  }
  return value;
}

export function validateHouseRecipe(input: unknown): HouseRecipe {
  if (!input || typeof input !== "object") throw new Error("House recipe must be a JSON object");
  const raw = input as Partial<HouseRecipe>;
  if (raw.format !== HOUSE_RECIPE_FORMAT) throw new Error(`Expected format ${HOUSE_RECIPE_FORMAT}`);
  if (raw.version !== HOUSE_RECIPE_VERSION) throw new Error(`Unsupported house recipe version ${String(raw.version)}`);
  if (typeof raw.name !== "string" || raw.name.trim().length < 1 || raw.name.length > 80) {
    throw new Error("House recipe name must contain 1..80 characters");
  }
  if (!Array.isArray(raw.modules) || raw.modules.length < 1 || raw.modules.length > 256) {
    throw new Error("House recipe must contain 1..256 modules");
  }

  const ids = new Set<string>();
  const modules = raw.modules.map((module, index): HouseModule => {
    if (!module || typeof module !== "object") throw new Error(`Module ${index} must be an object`);
    const id = cleanId(module.id, `Module ${index} id`);
    if (ids.has(id)) throw new Error(`Duplicate module id ${id}`);
    ids.add(id);
    const base: HouseModuleBase = {
      id,
      xSteps: assertInt(module.xSteps, `Module ${id} xSteps`, -1_048_576, 1_048_576),
      ySteps: assertInt(module.ySteps, `Module ${id} ySteps`, -4096, 16_384),
      zSteps: assertInt(module.zSteps, `Module ${id} zSteps`, -1_048_576, 1_048_576),
      yaw: assertInt(module.yaw, `Module ${id} yaw`, 0, 11),
    };
    if (module.kind === "foundation-triangle") return { ...base, kind: "foundation-triangle" };
    if (module.kind !== "footprint") throw new Error(`Module ${id} has an unsupported kind`);
    return {
      ...base,
      kind: "footprint",
      width: assertInt(module.width, `Module ${id} width`, 1, 12),
      depth: assertInt(module.depth, `Module ${id} depth`, 1, 12),
      storeys: assertInt(module.storeys, `Module ${id} storeys`, 1, 40),
    };
  });

  return {
    format: HOUSE_RECIPE_FORMAT,
    version: HOUSE_RECIPE_VERSION,
    id: cleanId(raw.id, "Recipe id"),
    name: raw.name.trim(),
    modules,
  };
}

export function createHouseRecipe(id: string, name: string, modules: HouseModule[]): HouseRecipe {
  return validateHouseRecipe({ format: HOUSE_RECIPE_FORMAT, version: HOUSE_RECIPE_VERSION, id, name, modules });
}

export function serializeHouseRecipe(recipe: HouseRecipe): string {
  return `${JSON.stringify(validateHouseRecipe(recipe), null, 2)}\n`;
}

export function parseHouseRecipe(json: string): HouseRecipe {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(`Invalid house recipe JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return validateHouseRecipe(value);
}

/** Instantiate every module through exact C12 transforms; floats appear only in instanceBatches(). */
export function instantiateHouseRecipeAtPose(recipeInput: HouseRecipe, rootPose: PiecePose): PlacedPiece[] {
  const recipe = validateHouseRecipe(recipeInput);
  const root = placement(rootPose.pos, rootPose.yaw);
  const pieces: PlacedPiece[] = [];
  for (const module of recipe.modules) {
    const local = latticePose(module.xSteps, module.zSteps, module.yaw, module.ySteps);
    const world = compose(root, placement(local.pos, local.yaw));
    const pose: PiecePose = { pos: world.pos, yaw: wrapYaw(rootPose.yaw + module.yaw) };
    if (module.kind === "foundation-triangle") {
      pieces.push({ id: `${recipe.id}:${module.id}:triangle`, kind: "FoundationTriangle", pose });
    } else {
      const building = buildFootprint(
        `${recipe.id}:${module.id}`,
        pose,
        module.width,
        module.depth,
        module.storeys,
      );
      pieces.push(...building.pieces);
    }
  }
  return pieces;
}

export function instantiateHouseRecipe(recipeInput: HouseRecipe, origin: HouseOrigin): PlacedPiece[] {
  assertInt(origin.xSteps, "Origin xSteps", -1_048_576, 1_048_576);
  assertInt(origin.ySteps, "Origin ySteps", -4096, 16_384);
  assertInt(origin.zSteps, "Origin zSteps", -1_048_576, 1_048_576);
  assertInt(origin.yaw, "Origin yaw", 0, 11);
  return instantiateHouseRecipeAtPose(
    recipeInput,
    latticePose(origin.xSteps, origin.zSteps, origin.yaw, origin.ySteps),
  );
}

export const STARTER_HOUSE_RECIPE = createHouseRecipe("c12-courtyard", "C12 Courtyard", [
  { id: "west", kind: "footprint", xSteps: -36, ySteps: 0, zSteps: 0, yaw: 0, width: 2, depth: 4, storeys: 2 },
  { id: "east", kind: "footprint", xSteps: 36, ySteps: 0, zSteps: 0, yaw: 0, width: 2, depth: 4, storeys: 2 },
  { id: "hall", kind: "footprint", xSteps: 0, ySteps: 0, zSteps: -36, yaw: 0, width: 6, depth: 2, storeys: 1 },
  { id: "tri-a", kind: "foundation-triangle", xSteps: -12, ySteps: 0, zSteps: 36, yaw: 0 },
  { id: "tri-b", kind: "foundation-triangle", xSteps: 12, ySteps: 0, zSteps: 36, yaw: 6 },
]);

function storage(): Storage | null {
  return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
}

export function listHouseRecipes(): HouseRecipe[] {
  const store = storage();
  if (!store) return [STARTER_HOUSE_RECIPE];
  try {
    const raw = store.getItem(HOUSE_RECIPE_STORAGE_KEY);
    if (!raw) return [STARTER_HOUSE_RECIPE];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("Recipe library must be an array");
    const recipes = parsed.map(validateHouseRecipe);
    return recipes.some((r) => r.id === STARTER_HOUSE_RECIPE.id) ? recipes : [STARTER_HOUSE_RECIPE, ...recipes];
  } catch {
    return [STARTER_HOUSE_RECIPE];
  }
}

export function saveHouseRecipe(recipeInput: HouseRecipe): HouseRecipe {
  const recipe = validateHouseRecipe(recipeInput);
  const store = storage();
  if (!store) throw new Error("Local recipe storage is unavailable");
  const recipes = listHouseRecipes().filter((r) => r.id !== recipe.id);
  recipes.push(recipe);
  store.setItem(HOUSE_RECIPE_STORAGE_KEY, JSON.stringify(recipes));
  return recipe;
}

export function deleteHouseRecipe(id: string): boolean {
  if (id === STARTER_HOUSE_RECIPE.id) return false;
  const store = storage();
  if (!store) return false;
  const before = listHouseRecipes();
  const after = before.filter((r) => r.id !== id);
  if (after.length === before.length) return false;
  store.setItem(HOUSE_RECIPE_STORAGE_KEY, JSON.stringify(after));
  return true;
}

export function getHouseRecipe(id: string): HouseRecipe | null {
  return listHouseRecipes().find((recipe) => recipe.id === id) ?? null;
}

export function downloadHouseRecipe(recipe: HouseRecipe): void {
  const blob = new Blob([serializeHouseRecipe(recipe)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${recipe.id}.house.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
