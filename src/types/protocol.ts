import type { HouseRecipe } from "../core/houseRecipes";
import type { PiecePoseJSON } from "@khr3/c12";

export type MapTopology = "island" | "highway" | "racetrack" | "c12" | "planet";
export type ZoneCode = "C12" | "C12_TRI" | "KHR3-C12" | "KHR3" | "SHAFT" | "BUNKER" | "CUSTOM_GLB";
export type GravityMode = "flat" | "planet";

export interface SplineNode {
  x: number;
  z: number;
}

export type MapOp =
  | { id: string; t: "sculpt"; x: number; z: number; r: number; d: number }
  | { id: string; t: "road"; i: number; x: number; z: number }
  | {
      id: string;
      t: "spline";
      points: SplineNode[];
      closed: boolean;
      halfWidth: number;
      snap: "free" | "c12";
    }
  | {
      id: string;
      t: "zone";
      code: ZoneCode;
      x: number;
      z: number;
      rot: number;
      r: number;
      yawStep?: number;
      pose?: PiecePoseJSON;
      w?: number;
      dCells?: number;
      storeys?: number;
    }
  | {
      id: string;
      t: "house";
      recipe: HouseRecipe;
      xSteps: number;
      ySteps: number;
      zSteps: number;
      yawStep: number;
      rootPose?: PiecePoseJSON;
    }
  | { id: string; t: "undo"; targetOpId: string }
  | { id: string; t: "reset"; seed: string; mode: MapTopology };

export type NetMessage =
  | {
      type: "snapshot";
      selfId: string;
      seed: string;
      mode: MapTopology;
      revision: number;
      ops: MapOp[];
      peers: Array<{ id: string; p: [number, number, number]; ry: number }>;
    }
  | { type: "op"; op: MapOp; revision?: number }
  | { type: "ack"; opId: string; revision: number }
  | { type: "pose"; id: string; p: [number, number, number]; ry: number }
  | { type: "peer-join"; id: string; p: [number, number, number]; ry: number }
  | { type: "peer-leave"; id: string };
