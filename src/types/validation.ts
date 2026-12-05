import { poseFromJSON } from "@khr3/c12";
import { validateHouseRecipe } from "../core/houseRecipes";
import type { MapOp, MapTopology, NetMessage } from "./protocol";

const TOPOLOGIES = new Set<MapTopology>(["island", "highway", "racetrack", "c12", "planet"]);
const ZONE_CODES = new Set(["C12", "C12_TRI", "KHR3-C12", "KHR3", "SHAFT", "BUNKER", "CUSTOM_GLB"]);
const MAX_COORD = 10_000_000;

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function finite(value: unknown, limit = MAX_COORD): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
}
function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}
function pose(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  try {
    const parsed = poseFromJSON(value as never);
    return Number.isInteger(parsed.yaw) && parsed.yaw >= 0 && parsed.yaw < 12;
  } catch {
    return false;
  }
}
function position(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every((n) => finite(n));
}

export function isValidMapOp(value: unknown): value is MapOp {
  if (!record(value) || !id(value.id) || typeof value.t !== "string") return false;
  switch (value.t) {
    case "sculpt":
      return finite(value.x) && finite(value.z) && finite(value.r, 240) && value.r >= 12 && finite(value.d, 100) && Math.abs(value.d) <= 100;
    case "road":
      return Number.isInteger(value.i) && (value.i as number) >= 0 && (value.i as number) < 128 && finite(value.x) && finite(value.z);
    case "spline":
      return Array.isArray(value.points) && value.points.length >= 2 && value.points.length <= 128 &&
        value.points.every((p) => record(p) && finite(p.x) && finite(p.z)) &&
        typeof value.closed === "boolean" && finite(value.halfWidth, 12) && value.halfWidth >= 2 &&
        (value.snap === "free" || value.snap === "c12");
    case "zone":
      return typeof value.code === "string" && ZONE_CODES.has(value.code) && finite(value.x) && finite(value.z) &&
        finite(value.rot, Math.PI * 4) && finite(value.r, 256) && value.r > 0 &&
        (value.yawStep === undefined || (Number.isInteger(value.yawStep) && (value.yawStep as number) >= 0 && (value.yawStep as number) < 12)) &&
        (value.pose === undefined || pose(value.pose)) &&
        (value.w === undefined || (Number.isInteger(value.w) && (value.w as number) >= 1 && (value.w as number) <= 12)) &&
        (value.dCells === undefined || (Number.isInteger(value.dCells) && (value.dCells as number) >= 1 && (value.dCells as number) <= 12)) &&
        (value.storeys === undefined || (Number.isInteger(value.storeys) && (value.storeys as number) >= 1 && (value.storeys as number) <= 40));
    case "house":
      try {
        validateHouseRecipe(value.recipe);
      } catch {
        return false;
      }
      return [value.xSteps, value.ySteps, value.zSteps, value.yawStep].every((n) => Number.isSafeInteger(n)) &&
        Math.abs(value.xSteps as number) <= 1_048_576 && Math.abs(value.zSteps as number) <= 1_048_576 &&
        Math.abs(value.ySteps as number) <= 16_384 && (value.yawStep as number) >= 0 && (value.yawStep as number) < 12 &&
        (value.rootPose === undefined || pose(value.rootPose));
    case "undo":
      return id(value.targetOpId);
    case "reset":
      return typeof value.seed === "string" && /^[A-Z0-9]{8}$/.test(value.seed) && TOPOLOGIES.has(value.mode as MapTopology);
    default:
      return false;
  }
}

function peer(value: unknown): boolean {
  return record(value) && id(value.id) && position(value.p) && finite(value.ry, Math.PI * 8);
}

export function isValidNetMessage(value: unknown): value is NetMessage {
  if (!record(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "snapshot":
      return id(value.selfId) && typeof value.seed === "string" && /^[A-Z0-9]{8}$/.test(value.seed) &&
        TOPOLOGIES.has(value.mode as MapTopology) && Number.isSafeInteger(value.revision) && (value.revision as number) >= 0 &&
        Array.isArray(value.ops) && value.ops.length <= 4096 && value.ops.every(isValidMapOp) &&
        Array.isArray(value.peers) && value.peers.length <= 8 && value.peers.every(peer);
    case "op":
      return isValidMapOp(value.op) && (value.revision === undefined || (Number.isSafeInteger(value.revision) && (value.revision as number) >= 0));
    case "ack":
      return id(value.opId) && Number.isSafeInteger(value.revision) && (value.revision as number) >= 0;
    case "pose":
    case "peer-join":
      return peer(value);
    case "peer-leave":
      return id(value.id);
    default:
      return false;
  }
}
