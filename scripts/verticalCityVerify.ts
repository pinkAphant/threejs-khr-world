import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import RAPIER from "@dimforge/rapier3d-compat";
import { parseVerticalCityRecipe } from "../src/integration/verticalCityRecipe";
import { assertCompleteCheckCoverage } from "../src/integration/verticalCityVerification";
import {
  loadVerticalCity,
  runVerticalCityCurtainChecks,
  runVerticalCityElevatorCheck,
  runVerticalCityEscalatorCheck,
  runVerticalCityHotelEntranceCheck,
  runVerticalCityTraversalChecks,
} from "../src/integration/verticalCityRuntime";

const runtimeRoot = fileURLToPath(new URL("../", import.meta.url));
const cubicWaveRoot = path.resolve(runtimeRoot, "../CubicWave");
const assetDirectory = path.join(cubicWaveRoot, "out_sand3d");
const recipePath = path.join(cubicWaveRoot, "delivery/vertical-city/vertical-city.json");
const reportPath = path.join(cubicWaveRoot, "delivery/vertical-city/verification-report.json");
const recipe = parseVerticalCityRecipe(await readFile(recipePath, "utf8"));
await RAPIER.init({});
const started = performance.now();
const loadCycles: unknown[] = [];
for (let cycle = 0; cycle < 3; cycle++) {
  const loadStarted = performance.now();
  const city = await loadVerticalCity({ recipe, assetDirectory, rapier: RAPIER });
  const loadMs = performance.now() - loadStarted;
  try {
    loadCycles.push({ cycle, status: "run", loadMs, counts: city.counts, resources: city.resourceCounts });
  } finally {
    city.dispose();
  }
  const disposed = { bodies: city.world.bodies.len(), colliders: city.world.colliders.len(), joints: city.world.impulseJoints.len() };
  (loadCycles[loadCycles.length - 1] as { disposed: unknown }).disposed = disposed;
  if (Object.values(disposed).some((count) => count !== 0)) throw new Error(`Physics leak on load cycle ${cycle}`);
}
const stableResources = JSON.stringify((loadCycles[0] as { resources: unknown }).resources) === JSON.stringify((loadCycles[1] as { resources: unknown }).resources)
  && JSON.stringify((loadCycles[0] as { resources: unknown }).resources) === JSON.stringify((loadCycles[2] as { resources: unknown }).resources);
const stablePhysics = JSON.stringify((loadCycles[0] as { counts: unknown }).counts) === JSON.stringify((loadCycles[1] as { counts: unknown }).counts)
  && JSON.stringify((loadCycles[0] as { counts: unknown }).counts) === JSON.stringify((loadCycles[2] as { counts: unknown }).counts);
if (!stableResources || !stablePhysics) throw new Error("Repeated city resources or physics counts diverged");
const elevators = [];
for (const mechanism of recipe.liveMechanisms.filter((candidate) => candidate.kind === "elevator")) {
  elevators.push(await runVerticalCityElevatorCheck({ recipe, mechanismId: mechanism.id, assetDirectory, rapier: RAPIER }));
}
const escalators = [];
for (const mechanism of recipe.liveMechanisms.filter((candidate) => candidate.kind === "escalator")) {
  escalators.push(await runVerticalCityEscalatorCheck({ recipe, mechanismId: mechanism.id, assetDirectory, rapier: RAPIER }));
}
const hotelEntrance = await runVerticalCityHotelEntranceCheck({ recipe, assetDirectory, rapier: RAPIER });
const curtains = await runVerticalCityCurtainChecks({ recipe, assetDirectory, rapier: RAPIER });
const traversal = await runVerticalCityTraversalChecks({ recipe, assetDirectory, rapier: RAPIER });
assertCompleteCheckCoverage(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "elevator").map((mechanism) => mechanism.id), elevators, "elevator");
assertCompleteCheckCoverage(recipe.liveMechanisms.filter((mechanism) => mechanism.kind === "escalator").map((mechanism) => mechanism.id), escalators, "escalator");
assertCompleteCheckCoverage(["hotel-covered-arrival"], [hotelEntrance], "hotel entrance");
assertCompleteCheckCoverage(recipe.modules.filter((module) => module.role === "working-window-curtains").map((module) => module.id), curtains, "curtain");
assertCompleteCheckCoverage(recipe.routes.map((route) => route.id), traversal, "traversal route");
const dynamicChecks = [...elevators, ...escalators, hotelEntrance, ...curtains, ...traversal];
const roof = traversal.find((result) => result.id === "tower-roof-stair-route");
const guestRoutes = traversal.filter((result) => result.id.startsWith("guest-room-"));
const rciRoutes = traversal.filter((result) => result.id.startsWith("lot-"));
const report = {
  workOrder: "WO-C12-029",
  verifiedAt: new Date().toISOString(),
  recipePath,
  recipeSha256: (await import("node:crypto")).createHash("sha256").update(await readFile(recipePath)).digest("hex"),
  totalVerificationMs: performance.now() - started,
  rapierVersion: "0.19.2",
  fixedStepSeconds: 1 / 120,
  loadCycles: { status: "run", stableResources, stablePhysics, cycles: loadCycles },
  elevators,
  escalators,
  hotelEntrance,
  curtains,
  traversal,
  completedContent: {
    roofAccess: { status: roof?.status, highestStoreyReached: roof?.highestStoreyReached, waypoints: roof?.completedWaypoints },
    guestRooms: { status: guestRoutes.every((result) => result.status === "run") ? "run" : "failedDependent", routes: guestRoutes.length },
    curtains: { status: curtains.every((result) => result.status === "run") ? "run" : "failedDependent", packs: curtains.length, joints: curtains.reduce((sum, result) => sum + result.joints.length, 0) },
    rciInteriors: { status: rciRoutes.every((result) => result.status === "run") ? "run" : "failedDependent", routes: rciRoutes.length },
  },
  staticOnly: [],
  notRun: [],
  overall: dynamicChecks.every((check) => check.status === "run") ? "passed" : "failedDependent",
};
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (dynamicChecks.some((check) => check.status !== "run")) process.exitCode = 1;
