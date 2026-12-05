export {
  CHUNK_SIZE,
  CHUNK_SEGMENTS,
  CHUNK_VERTS,
  ISLAND_DIAMETER,
  ISLAND_CHUNK_SIZE,
  ISLAND_CHUNK_SEGMENTS,
  WATER_LEVEL,
  LAKE_WATER_LEVEL,
  OASIS_WATER_LEVEL,
  ISLAND_CAMERA_PRESETS,
  C12_ROAD_HALF_WIDTH,
  TRACK_HALF_WIDTH,
  sanitizeSeed,
  randomSeed,
  gradNoise2D,
  sharpRidged2,
  closedRoadFromPoints,
  createHighwayWindowRoad,
  createCrossroadWindowRoad,
  evaluateInfiniteCrossroadY,
  evaluateInfiniteCrossroadZ,
  evaluateHighwayBiome,
  CROSSROAD_SPACING,
  evaluateInfiniteHighwayX,
  evaluateInfiniteHighwayY,
  generateDefaultRoadNodes,
  evaluateWildLand,
  buildKolmogorovWorld,
  buildRoadRibbonGeometry,
  type IslandFocusId,
  type InlandWaterBody,
  type RoadNode2D,
  type ZonePlacement,
  type ClutterInstance,
  type TerrainChunkBuilt,
  type CausewaySpan,
  type BuiltWorld,
} from "./core/kolmogorov";

export {
  OCEAN_CASCADES,
  evaluateTrochoidalWave,
  evaluateOceanSurface,
  evaluateInlandSurface,
  evaluateSphericalSurface,
  evaluateWaveDisplacement,
  sampleSubmersionDepth,
  stepCustomGravityBuoyancy,
  stepWatercraftHydrodynamics,
  type TrochoidalCascade,
  type WaveSample,
  type WaterSurfaceSpec,
  type BuoyantProxy,
  type WatercraftControlInput,
} from "./core/water";

export {
  getPlanetoidSpecs,
  evaluateMultiPlanetGravity,
  samplePlanetoidSurfaceRadius,
  buildPlanetoidMesh,
  type PlanetoidSpec,
  type BuiltPlanetoidMesh,
} from "./core/planetoids";

export {
  MATH_CAR_SPECS,
  MATH_CAR_TUNE,
  createMathCarTemplateBundle,
  acquireMathCarInstance,
  buildParametricSpeedboatGroup,
  buildExplorerSuitGroup,
  type MathCarInstance,
} from "./core/mathCar";

export type {
  MapTopology,
  ZoneCode,
  MapOp,
  NetMessage,
} from "./types/protocol";


export {
  HOUSE_RECIPE_FORMAT,
  HOUSE_RECIPE_VERSION,
  STARTER_HOUSE_RECIPE,
  createHouseRecipe,
  validateHouseRecipe,
  serializeHouseRecipe,
  parseHouseRecipe,
  instantiateHouseRecipe,
  instantiateHouseRecipeAtPose,
  listHouseRecipes,
  getHouseRecipe,
  saveHouseRecipe,
  deleteHouseRecipe,
  downloadHouseRecipe,
  type HouseRecipe,
  type HouseModule,
  type HouseOrigin,
} from "./core/houseRecipes";

export { snapC12Foundation, snapSplineNode } from "./core/c12Editor";
export {
  FixedSimulationClock,
  FIXED_SIMULATION_DT,
  MAX_SIMULATION_SUBSTEPS,
  worldSimulationClock,
} from "./core/simulationClock";
export {
  SPEEDBOAT_HULL_CONTRACT,
  SPEEDBOAT_HULL_STATIONS,
  SPEEDBOAT_HULL_VOLUME_M3,
  sampleSpeedboatHullSection,
  integrateSpeedboatHullVolume,
} from "./core/boatHull";
