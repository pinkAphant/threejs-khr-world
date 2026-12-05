# `threejs-khr-world`

Seeded Kolmogorov procedural island/highway terrain streaming, trochoidal ocean & inland water hydrodynamics, multi-planetoid custom gravity, parametric math vehicles, C12 cyclotomic house recipes, and articulated urban mechanisms for Three.js / React Three Fiber (`@khr3/core`, `@khr3/roads`, `@khr3/c12`).

## Public Exports ([`./src/index.ts`](./src/index.ts))

- **Seeded Island & Infinite Highway World Generation** — [`./src/core/kolmogorov.ts`](./src/core/kolmogorov.ts)
  - Constants: `CHUNK_SIZE`, `CHUNK_SEGMENTS`, `CHUNK_VERTS`, `ISLAND_DIAMETER`, `ISLAND_CHUNK_SIZE`, `ISLAND_CHUNK_SEGMENTS`, `WATER_LEVEL`, `LAKE_WATER_LEVEL`, `OASIS_WATER_LEVEL`, `ISLAND_CAMERA_PRESETS`, `C12_ROAD_HALF_WIDTH`, `TRACK_HALF_WIDTH`, `CROSSROAD_SPACING`.
  - Functions: `sanitizeSeed`, `randomSeed`, `gradNoise2D`, `sharpRidged2`, `closedRoadFromPoints`, `createHighwayWindowRoad`, `createCrossroadWindowRoad`, `evaluateInfiniteHighwayX`, `evaluateInfiniteHighwayY`, `evaluateInfiniteCrossroadY`, `evaluateInfiniteCrossroadZ`, `evaluateHighwayBiome`, `generateDefaultRoadNodes`, `evaluateWildLand`, `buildKolmogorovWorld`, `buildRoadRibbonGeometry` (worker-backed streaming in [`./src/core/chunkWorker.ts`](./src/core/chunkWorker.ts)).
- **Ocean, Inland & Spherical Water Hydrodynamics** — [`./src/core/water.ts`](./src/core/water.ts) & [`./src/core/boatHull.ts`](./src/core/boatHull.ts)
  - `OCEAN_CASCADES`, `evaluateTrochoidalWave`, `evaluateOceanSurface`, `evaluateInlandSurface`, `evaluateSphericalSurface`, `evaluateWaveDisplacement`, `sampleSubmersionDepth`, `stepCustomGravityBuoyancy`, `stepWatercraftHydrodynamics`, plus `SPEEDBOAT_HULL_CONTRACT`, `SPEEDBOAT_HULL_STATIONS`, `SPEEDBOAT_HULL_VOLUME_M3`, `sampleSpeedboatHullSection`, `integrateSpeedboatHullVolume`.
- **Multi-Planetoid Gravity & Spherical Terrain** — [`./src/core/planetoids.ts`](./src/core/planetoids.ts)
  - `getPlanetoidSpecs`, `evaluateMultiPlanetGravity`, `samplePlanetoidSurfaceRadius`, `buildPlanetoidMesh`.
- **Parametric Math Vehicles & Explorer Rig** — [`./src/core/mathCar.ts`](./src/core/mathCar.ts)
  - `MATH_CAR_SPECS`, `MATH_CAR_TUNE`, `createMathCarTemplateBundle`, `acquireMathCarInstance`, `buildParametricSpeedboatGroup`, `buildExplorerSuitGroup`.
- **C12 House Recipes & Foundation Snapping** — [`./src/core/houseRecipes.ts`](./src/core/houseRecipes.ts) & [`./src/core/c12Editor.ts`](./src/core/c12Editor.ts)
  - `HOUSE_RECIPE_FORMAT`, `HOUSE_RECIPE_VERSION`, `STARTER_HOUSE_RECIPE`, `createHouseRecipe`, `validateHouseRecipe`, `serializeHouseRecipe`, `parseHouseRecipe`, `instantiateHouseRecipe`, `instantiateHouseRecipeAtPose`, `listHouseRecipes`, `getHouseRecipe`, `saveHouseRecipe`, `deleteHouseRecipe`, `downloadHouseRecipe`, `snapC12Foundation`, `snapSplineNode`.
- **Deterministic Simulation Clock & Wire Protocol** — [`./src/core/simulationClock.ts`](./src/core/simulationClock.ts) & [`./src/types/protocol.ts`](./src/types/protocol.ts)
  - `FixedSimulationClock`, `FIXED_SIMULATION_DT`, `MAX_SIMULATION_SUBSTEPS`, `worldSimulationClock`, and `MapTopology` / `ZoneCode` / `MapOp` / `NetMessage`.
- **Vertical City & Articulated Urban Mechanisms** — [`./src/core/neighborhoodGenerator.ts`](./src/core/neighborhoodGenerator.ts), [`./src/core/drawbridgeController.ts`](./src/core/drawbridgeController.ts), [`./src/core/elevatorController.ts`](./src/core/elevatorController.ts), [`./src/core/escalatorController.ts`](./src/core/escalatorController.ts), [`./src/core/hotelEntranceController.ts`](./src/core/hotelEntranceController.ts)

## Scripts

```bash
npm install
npm run dev      # Launch world sandbox
npm test         # Run unit & urban mechanism tests
npm run build    # Production bundle
```
