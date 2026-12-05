export const RCI_DENSITIES = ["light", "medium", "dense"] as const;
export const RCI_ZONES = ["residential", "commercial", "industrial"] as const;

export type RciDensity = (typeof RCI_DENSITIES)[number];
export type RciZone = (typeof RCI_ZONES)[number];
export type DoorAccess = "front" | "rear" | "service" | "interior";
export type DoorKind = "door" | "rollup";

export interface RciDoorDefinition {
  id: string;
  kind: DoorKind;
  access: DoorAccess;
  widthMm: number;
  heightMm: number;
  scope: "exterior" | "partition" | "dense-partition";
}

export interface RciAssetDefinition {
  id: string;
  shapeId: string;
  zone: RciZone;
  sizeMm: readonly [number, number];
  triangleBudget: number;
  furnitureCounts: Readonly<Record<RciDensity, number>>;
  stairCounts: Readonly<Record<RciDensity, number>>;
  doors: readonly RciDoorDefinition[];
}

export interface NeighborhoodAssetRef {
  id: string;
  program: string;
  glb: string;
  queueFragment: string;
  grammarRef: string;
  expandedRecipes: Readonly<Record<RciDensity, string>>;
  triangleBudget: number;
  availability: "authored-source-not-runtime-reloaded";
}

const exterior = (
  id: string,
  access: DoorAccess,
  widthMm: number,
  heightMm: number,
  kind: DoorKind = "door",
): RciDoorDefinition => ({ id, kind, access, widthMm, heightMm, scope: "exterior" });
const partition = (
  id: string,
  widthMm = 1000,
  heightMm = 2100,
  dense = false,
): RciDoorDefinition => ({
  id,
  kind: "door",
  access: "interior",
  widthMm,
  heightMm,
  scope: dense ? "dense-partition" : "partition",
});
const counts = (light: number, medium: number, dense: number): Readonly<Record<RciDensity, number>> => ({
  light,
  medium,
  dense,
});

/**
 * Focused runtime projection of WO-C12-011. The source grammars and expanded
 * recipes remain canonical; these values do not replace or regenerate them.
 */
export const RCI_ASSETS: readonly RciAssetDefinition[] = [
  {
    id: "c12_rci_shack_3x6", shapeId: "shack_3x6", zone: "residential", sizeMm: [3000, 6000],
    triangleBudget: 1100, furnitureCounts: counts(2, 3, 4), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 900, 2100), exterior("rear_door", "rear", 900, 2100), partition("sleeping_door", 900)],
  },
  {
    id: "c12_rci_cottage_6x6", shapeId: "cottage_6x6", zone: "residential", sizeMm: [6000, 6000],
    triangleBudget: 1200, furnitureCounts: counts(2, 4, 5), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 1000, 2100), exterior("rear_door", "rear", 1000, 2100), partition("bedroom_door")],
  },
  {
    id: "c12_rci_loot_house_6x9", shapeId: "loot_house_6x9", zone: "residential", sizeMm: [6000, 9000],
    triangleBudget: 1400, furnitureCounts: counts(2, 5, 7), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 1000, 2100), exterior("rear_door", "rear", 1000, 2100), partition("bedroom_door")],
  },
  {
    id: "c12_rci_row_house_3x6", shapeId: "row_house_3x6", zone: "residential", sizeMm: [3000, 6000],
    triangleBudget: 2200, furnitureCounts: counts(2, 4, 6), stairCounts: counts(0, 1, 2),
    doors: [
      exterior("front_door", "front", 900, 2100), exterior("rear_door", "rear", 900, 2100),
      partition("service_door", 900), partition("landing_door", 900),
    ],
  },
  {
    id: "c12_rci_apartment_core_12x12", shapeId: "apartment_core_12x12", zone: "residential", sizeMm: [12000, 12000],
    triangleBudget: 3900, furnitureCounts: counts(2, 5, 7), stairCounts: counts(0, 1, 2),
    doors: [
      exterior("front_door", "front", 1100, 2200), exterior("rear_door", "rear", 1100, 2200),
      partition("front_unit_door"), partition("core_door"), partition("rear_unit_door"),
      partition("upper_core_door"), partition("upper_rear_unit_door"),
    ],
  },
  {
    id: "c12_rci_shop_6x9", shapeId: "shop_6x9", zone: "commercial", sizeMm: [6000, 9000],
    triangleBudget: 1500, furnitureCounts: counts(2, 4, 5), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 1100, 2200), exterior("rear_service_door", "service", 1000, 2100), partition("stock_door")],
  },
  {
    id: "c12_rci_diner_9x12", shapeId: "diner_9x12", zone: "commercial", sizeMm: [9000, 12000],
    triangleBudget: 2000, furnitureCounts: counts(3, 5, 7), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 1200, 2200), exterior("rear_service_door", "service", 1000, 2100), partition("kitchen_door")],
  },
  {
    id: "c12_rci_office_floor_12x12", shapeId: "office_floor_12x12", zone: "commercial", sizeMm: [12000, 12000],
    triangleBudget: 4000, furnitureCounts: counts(3, 6, 8), stairCounts: counts(0, 1, 2),
    doors: [
      exterior("front_door", "front", 1200, 2200), exterior("rear_service_door", "service", 1100, 2200),
      partition("reception_door", 1100), partition("core_door", 1100), partition("service_corridor_door", 1100),
      partition("upper_core_door", 1100), partition("upper_service_door", 1100), partition("meeting_room_door", 1100, 2100, true),
    ],
  },
  {
    id: "c12_rci_service_frontage_6x3", shapeId: "service_frontage_6x3", zone: "commercial", sizeMm: [6000, 3000],
    triangleBudget: 1100, furnitureCounts: counts(2, 3, 4), stairCounts: counts(0, 0, 0),
    doors: [exterior("front_door", "front", 1000, 2100), exterior("rear_service_door", "service", 1000, 2100), partition("service_inner_door")],
  },
  {
    id: "c12_rci_workshop_9x12", shapeId: "workshop_9x12", zone: "industrial", sizeMm: [9000, 12000],
    triangleBudget: 2400, furnitureCounts: counts(2, 4, 5), stairCounts: counts(0, 0, 0),
    doors: [
      exterior("front_rollup", "front", 3600, 3000, "rollup"), exterior("front_door", "front", 1000, 2100),
      exterior("rear_service_door", "service", 1000, 2100), partition("tool_room_door"),
    ],
  },
  {
    id: "c12_rci_warehouse_12x18", shapeId: "warehouse_12x18", zone: "industrial", sizeMm: [12000, 18000],
    triangleBudget: 2400, furnitureCounts: counts(3, 5, 7), stairCounts: counts(0, 0, 0),
    doors: [
      exterior("front_rollup", "front", 4000, 3200, "rollup"), exterior("front_door", "front", 1100, 2200),
      exterior("rear_service_door", "service", 1100, 2200), partition("dispatch_door", 1100, 2100),
      partition("secure_store_door", 1100, 2100, true),
    ],
  },
  {
    id: "c12_rci_loading_dock_6x3", shapeId: "loading_dock_6x3", zone: "industrial", sizeMm: [6000, 3000],
    triangleBudget: 1100, furnitureCounts: counts(2, 2, 3), stairCounts: counts(0, 0, 0),
    doors: [
      exterior("front_rollup", "front", 3600, 3000, "rollup"), exterior("front_door", "front", 900, 2100),
      exterior("rear_service_door", "service", 900, 2100), partition("dock_office_door", 900),
    ],
  },
  {
    id: "c12_rci_utility_pad_6x6", shapeId: "utility_pad_6x6", zone: "industrial", sizeMm: [6000, 6000],
    triangleBudget: 3300, furnitureCounts: counts(2, 3, 4), stairCounts: counts(0, 0, 0),
    doors: [
      exterior("front_gate", "front", 1100, 2100), exterior("rear_service_gate", "service", 1100, 2100),
      partition("control_door"),
    ],
  },
  {
    id: "c12_rci_silo_service_corner_6x6", shapeId: "silo_service_corner_6x6", zone: "industrial", sizeMm: [6000, 6000],
    triangleBudget: 2700, furnitureCounts: counts(2, 3, 4), stairCounts: counts(0, 0, 0),
    doors: [
      exterior("front_door", "front", 1000, 2100), exterior("rear_service_door", "service", 1000, 2100),
      partition("control_door"),
    ],
  },
] as const;

const assetById = new Map(RCI_ASSETS.map((asset) => [asset.id, asset]));

export function getRciAsset(id: string): RciAssetDefinition | undefined {
  return assetById.get(id);
}

export function rciAssetsForZone(zone: RciZone): readonly RciAssetDefinition[] {
  return RCI_ASSETS.filter((asset) => asset.zone === zone);
}

export function expandedRciRecipeRef(asset: RciAssetDefinition, density: RciDensity): string {
  return `delivery/rci-shape-grammar/recipes/${asset.zone}-expanded.json#${asset.id}_${density}`;
}

export function neighborhoodAssetRef(asset: RciAssetDefinition): NeighborhoodAssetRef {
  return {
    id: asset.id,
    program: `sand3d/programs/${asset.id}.py`,
    glb: `out_sand3d/${asset.id}.glb`,
    queueFragment: "sand3d/queue_fragments/WO-C12-011.json",
    grammarRef: `sand3d/recipes/rci/${asset.zone}.json#${asset.shapeId}`,
    expandedRecipes: {
      light: expandedRciRecipeRef(asset, "light"),
      medium: expandedRciRecipeRef(asset, "medium"),
      dense: expandedRciRecipeRef(asset, "dense"),
    },
    triangleBudget: asset.triangleBudget,
    availability: "authored-source-not-runtime-reloaded",
  };
}

export function doorsForDensity(asset: RciAssetDefinition, density: RciDensity): readonly RciDoorDefinition[] {
  return asset.doors.filter((door) =>
    door.scope === "exterior"
    || (door.scope === "partition" && density !== "light")
    || (door.scope === "dense-partition" && density === "dense"));
}
