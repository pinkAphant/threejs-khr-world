import {
  localSockets,
  poseToFloat,
  SIDE_METRES,
  snapPose,
  latticePose,
  worldSockets,
  type PieceKind,
  type PiecePose,
  type PlacedPiece,
} from "@khr3/c12";
import type { SplineNode } from "../types/protocol";

export function snapSplineNode(
  x: number,
  z: number,
  mode: "free" | "c12",
  previous?: SplineNode,
): SplineNode {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error("Road coordinates must be finite");
  if (mode === "free") return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)) };
  if (!previous) {
    return {
      x: Math.round(x / SIDE_METRES) * SIDE_METRES,
      z: Math.round(z / SIDE_METRES) * SIDE_METRES,
    };
  }
  const dx = x - previous.x;
  const dz = z - previous.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 1e-6) return { ...previous };
  const snappedLength = Math.max(SIDE_METRES, Math.round(distance / SIDE_METRES) * SIDE_METRES);
  const heading = Math.round(Math.atan2(dx, dz) / (Math.PI / 6)) * (Math.PI / 6);
  return {
    x: Number((previous.x + Math.sin(heading) * snappedLength).toFixed(2)),
    z: Number((previous.z + Math.cos(heading) * snappedLength).toFixed(2)),
  };
}

function yawDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 12;
  return Math.min(d, 12 - d);
}

/**
 * Snap to a real C12 edge socket when one is in reach. Outside an existing
 * structure, use the exact 0.25 m ground lattice and one of the twelve yaws.
 */
export function snapC12Foundation(
  kind: Extract<PieceKind, "FoundationSquare" | "FoundationTriangle">,
  x: number,
  y: number,
  z: number,
  yaw: number,
  existing: readonly PlacedPiece[],
): PiecePose {
  const wrappedYaw = ((Math.round(yaw) % 12) + 12) % 12;
  const fallback = latticePose(Math.round(x * 4), Math.round(z * 4), wrappedYaw, Math.round(y * 4));
  let best: PiecePose | null = null;
  let bestScore = Infinity;
  const ownSockets = localSockets(kind);

  for (const piece of existing) {
    if (piece.kind !== "FoundationSquare" && piece.kind !== "FoundationTriangle") continue;
    for (const target of worldSockets(piece.kind, piece.pose)) {
      if (target.kind !== "edge") continue;
      const targetPos = poseToFloat({ pos: target.mid, yaw: target.yaw }).position;
      if (Math.hypot(targetPos[0] - x, targetPos[2] - z) > SIDE_METRES * 1.8) continue;
      for (let own = 0; own < ownSockets.length; own++) {
        if (ownSockets[own].kind !== target.kind) continue;
        const candidate = snapPose(kind, target, own);
        const score = Math.hypot(targetPos[0] - x, targetPos[2] - z) + yawDistance(candidate.yaw, wrappedYaw) * 0.08;
        if (score < bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
    }
  }
  return best ?? fallback;
}
