import { createWorld, trait, type Entity } from "koota";
import { create } from "zustand";
import type { MapOp, MapTopology, ZoneCode } from "../types/protocol";
import { randomSeed, sanitizeSeed, type IslandFocusId } from "../core/kolmogorov";
import type { LoadedWorldKhrAsset } from "../core/worldAssetLoader";
import {
  createHouseRecipe,
  saveHouseRecipe,
  STARTER_HOUSE_RECIPE,
  validateHouseRecipe,
  type HouseModule,
  type HouseOrigin,
  type HouseRecipe,
} from "../core/houseRecipes";

/* ── Koota ECS Traits (High-Frequency Simulation Entities) ──────────────── */
export const PeerTag = trait();
export const PeerMeta = trait({ id: "", color: "#ff8a3d" });
export const PeerPose = trait({
  x: 0,
  y: 4,
  z: 0,
  tx: 0,
  ty: 4,
  tz: 0,
  ry: 0,
  try: 0,
});

export const ecsWorld = createWorld();

const PEER_COLORS = [
  "#f59e0b",
  "#10b981",
  "#38bdf8",
  "#fb7185",
  "#a78bfa",
  "#facc15",
  "#34d399",
  "#f8fafc",
];

export function upsertPeer(id: string, p?: [number, number, number], ry?: number) {
  let found = false;
  ecsWorld.query(PeerTag, PeerMeta, PeerPose).updateEach(([meta, pose]) => {
    if (meta.id === id) {
      found = true;
      if (p) {
        pose.tx = p[0];
        pose.ty = p[1];
        pose.tz = p[2];
      }
      if (ry !== undefined) pose.try = ry;
    }
  });
  if (!found) {
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
    const color = PEER_COLORS[Math.abs(hash) % PEER_COLORS.length];
    ecsWorld.spawn(
      PeerTag,
      PeerMeta({ id, color }),
      PeerPose({
        x: p?.[0] ?? 0,
        y: p?.[1] ?? 5,
        z: p?.[2] ?? 0,
        tx: p?.[0] ?? 0,
        ty: p?.[1] ?? 5,
        tz: p?.[2] ?? 0,
        ry: ry ?? 0,
        try: ry ?? 0,
      }),
    );
  }
}

export function removePeer(id: string) {
  const toDestroy: Entity[] = [];
  ecsWorld.query(PeerTag, PeerMeta).forEach((entity) => {
    if (entity.get(PeerMeta)?.id === id) toDestroy.push(entity);
  });
  for (const entity of toDestroy) entity.destroy();
}

export function clearAllPeers() {
  const toDestroy: Entity[] = [];
  ecsWorld.query(PeerTag).forEach((entity) => {
    toDestroy.push(entity);
  });
  for (const entity of toDestroy) entity.destroy();
}

export function makeOpId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/* ── Imperative Zero-Re-Render Vehicle Telemetry & Joint Sink ───────────── */
export const vehicleTelemetrySink: {
  speedEl: HTMLSpanElement | null;
  gearEl: HTMLSpanElement | null;
  rpmEl: HTMLSpanElement | null;
  slipEl: HTMLSpanElement | null;
  toggleDoors: (() => void) | null;
  toggleHood: (() => void) | null;
} = {
  speedEl: null,
  gearEl: null,
  rpmEl: null,
  slipEl: null,
  toggleDoors: null,
  toggleHood: null,
};

export interface PlacedCustomAssembly {
  id: string;
  assetId: string;
  pos: [number, number, number];
  rotY: number;
}

/* ── Zustand Store (Coarse Editor Controls + Kolmogorov Op Log) ─────────── */
export type EditorTool = "view" | "raise" | "lower" | "road" | "zone" | "house" | "play";
export type DriveMode = "foot" | "car" | "vtol" | "boat" | "custom";

interface EditorState {
  seed: string;
  mode: MapTopology;
  tool: EditorTool;
  driveMode: DriveMode;
  islandFocus: IslandFocusId;
  focusNonce: number;
  brushRadius: number;
  brushStrength: number;
  zonePreset: ZoneCode;
  c12Yaw: number; // 0..11 (30 deg SO(3) steps)
  c12Width: number;
  c12Depth: number;
  c12Storeys: number;
  roadSnap: "free" | "c12";
  closeRoadSpline: boolean;
  activeHouseRecipe: HouseRecipe;
  recipeRevision: number;
  ops: MapOp[];
  seenOpIds: Record<string, true>;
  activeChunkZ: number;
  peerCount: number;
  wsConnected: boolean;
  hudCollapsed: boolean;
  physicsDebug: boolean;
  statusMessage: string | null;
  colliderVersion: number;
  exportGlbNonce: number;
  netSendOp: ((op: MapOp) => void) | null;

  customVehicleAsset: LoadedWorldKhrAsset | null;
  customAssemblyAssets: Record<string, LoadedWorldKhrAsset>;
  activeAssemblyAssetId: string | null;
  placedAssemblies: PlacedCustomAssembly[];

  setNetSendOp: (fn: ((op: MapOp) => void) | null) => void;
  setPeerCount: (n: number) => void;
  setWsConnected: (connected: boolean) => void;
  toggleHudCollapsed: () => void;
  togglePhysicsDebug: () => void;
  setStatusMessage: (msg: string | null) => void;
  setTool: (tool: EditorTool) => void;
  setDriveMode: (dm: DriveMode) => void;
  cycleDriveMode: () => void;
  setIslandFocus: (focus: IslandFocusId) => void;
  setZonePreset: (z: ZoneCode) => void;
  stepC12Yaw: (delta: number) => void;
  setC12Dimensions: (patch: Partial<{ width: number; depth: number; storeys: number }>) => void;
  setRoadSnap: (snap: "free" | "c12") => void;
  toggleCloseRoadSpline: () => void;
  setActiveHouseRecipe: (recipe: HouseRecipe) => void;
  placeHouseRecipe: (recipe: HouseRecipe, origin: HouseOrigin) => void;
  storeHouseRecipe: (recipe: HouseRecipe) => HouseRecipe;
  capturePlacedHouse: (name: string, id: string) => HouseRecipe;
  stepBrushRadius: (delta: number) => void;
  setSeed: (raw: string, broadcast?: boolean) => void;
  rerollSeed: () => void;
  setMode: (mode: MapTopology, broadcast?: boolean) => void;
  setActiveChunkZ: (cz: number) => void;
  pushOp: (op: MapOp, fromNetwork?: boolean) => void;
  undoLastOp: () => void;
  applySnapshot: (seed: string, mode: MapTopology, ops: MapOp[]) => void;
  bumpCollider: () => void;
  triggerGlbExport: () => void;

  registerImportedWorldAsset: (asset: LoadedWorldKhrAsset) => void;
  placeCustomAssemblyAt: (x: number, y: number, z: number, rotY: number) => void;
  undoPlacedAssembly: () => void;
  disposeImportedWorldAssets: () => void;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  seed: "K7M9P2QR",
  mode: "island",
  tool: "view",
  driveMode: "car",
  islandFocus: "overview",
  focusNonce: 0,
  brushRadius: 48,
  brushStrength: 8.5,
  zonePreset: "C12",
  c12Yaw: 0,
  c12Width: 3,
  c12Depth: 3,
  c12Storeys: 3,
  roadSnap: "free",
  closeRoadSpline: false,
  activeHouseRecipe: STARTER_HOUSE_RECIPE,
  recipeRevision: 0,
  ops: [],
  seenOpIds: {},
  activeChunkZ: 0,
  peerCount: 1,
  wsConnected: false,
  hudCollapsed: false,
  physicsDebug: false,
  statusMessage: null,
  colliderVersion: 0,
  exportGlbNonce: 0,
  netSendOp: null,

  customVehicleAsset: null,
  customAssemblyAssets: {},
  activeAssemblyAssetId: null,
  placedAssemblies: [],

  setNetSendOp: (fn) => set({ netSendOp: fn }),
  setPeerCount: (peerCount) => set({ peerCount }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  toggleHudCollapsed: () => set((s) => ({ hudCollapsed: !s.hudCollapsed })),
  togglePhysicsDebug: () => set((s) => ({ physicsDebug: !s.physicsDebug })),
  setStatusMessage: (statusMessage) => set({ statusMessage }),
  setTool: (tool) => set({ tool }),
  setDriveMode: (driveMode) => set({ driveMode }),
  cycleDriveMode: () =>
    set((s) => {
      const hasWater = s.mode === "island" || s.mode === "planet";
      const hasCustom = Boolean(s.customVehicleAsset);
      const order: DriveMode[] = ["car", "vtol"];
      if (hasWater) order.push("boat");
      order.push("foot");
      if (hasCustom) order.push("custom");
      const curIdx = order.indexOf(s.driveMode);
      return { driveMode: order[(curIdx + 1) % order.length] };
    }),
  setIslandFocus: (islandFocus) =>
    set((s) => ({
      islandFocus,
      focusNonce: s.focusNonce + 1,
      tool: s.tool === "play" ? "view" : s.tool,
    })),
  setZonePreset: (zonePreset) => set({ zonePreset }),
  stepC12Yaw: (delta) => set((s) => ({ c12Yaw: (((s.c12Yaw + delta) % 12) + 12) % 12 })),
  setC12Dimensions: (patch) =>
    set((s) => ({
      c12Width: Math.max(1, Math.min(12, Math.round(patch.width ?? s.c12Width))),
      c12Depth: Math.max(1, Math.min(12, Math.round(patch.depth ?? s.c12Depth))),
      c12Storeys: Math.max(1, Math.min(40, Math.round(patch.storeys ?? s.c12Storeys))),
    })),
  setRoadSnap: (roadSnap) => set({ roadSnap }),
  toggleCloseRoadSpline: () => set((s) => ({ closeRoadSpline: !s.closeRoadSpline })),
  setActiveHouseRecipe: (recipeInput) => {
    const activeHouseRecipe = validateHouseRecipe(recipeInput);
    set((s) => ({ activeHouseRecipe, recipeRevision: s.recipeRevision + 1 }));
  },
  placeHouseRecipe: (recipeInput, origin) => {
    const recipe = validateHouseRecipe(recipeInput);
    get().pushOp({
      id: makeOpId(),
      t: "house",
      recipe,
      xSteps: Math.round(origin.xSteps),
      ySteps: Math.round(origin.ySteps),
      zSteps: Math.round(origin.zSteps),
      yawStep: ((Math.round(origin.yaw) % 12) + 12) % 12,
    });
    set({ activeHouseRecipe: recipe, statusMessage: `Placed ${recipe.name} · ${recipe.modules.length} C12 modules` });
  },
  storeHouseRecipe: (recipeInput) => {
    const recipe = saveHouseRecipe(recipeInput);
    set((s) => ({ activeHouseRecipe: recipe, recipeRevision: s.recipeRevision + 1, statusMessage: `Saved house recipe: ${recipe.name}` }));
    return recipe;
  },
  capturePlacedHouse: (name, id) => {
    const zones = get().ops.filter((op): op is Extract<MapOp, { t: "zone" }> => op.t === "zone" && (op.code === "C12" || op.code === "C12_TRI"));
    if (zones.length === 0) throw new Error("Place at least one C12 square or triangle before capturing a house");
    const first = zones[0];
    const baseX = Math.round(first.x * 4);
    const baseZ = Math.round(first.z * 4);
    const modules: HouseModule[] = zones.map((zone, index) => {
      const base = {
        id: `module-${index}`,
        xSteps: Math.round(zone.x * 4) - baseX,
        ySteps: 0,
        zSteps: Math.round(zone.z * 4) - baseZ,
        yaw: ((zone.yawStep ?? 0) % 12 + 12) % 12,
      };
      if (zone.code === "C12_TRI") return { ...base, kind: "foundation-triangle" };
      return {
        ...base,
        kind: "footprint",
        width: zone.w ?? 3,
        depth: zone.dCells ?? 3,
        storeys: zone.storeys ?? 3,
      };
    });
    const recipe = createHouseRecipe(id, name, modules);
    return get().storeHouseRecipe(recipe);
  },
  stepBrushRadius: (delta) =>
    set((s) => ({ brushRadius: Math.max(12, Math.min(240, s.brushRadius + delta)) })),

  setSeed: (raw, broadcast = true) => {
    const clean = sanitizeSeed(raw);
    const resetOp: MapOp = {
      id: makeOpId(),
      t: "reset",
      seed: clean || "K7M9P2QR",
      mode: get().mode,
    };
    set((s) => ({
      seed: clean,
      ops: [],
      placedAssemblies: [],
      seenOpIds: { [resetOp.id]: true },
      activeChunkZ: 0,
      colliderVersion: s.colliderVersion + 1,
    }));
    if (broadcast && clean.length === 8) get().netSendOp?.(resetOp);
  },

  rerollSeed: () => {
    get().setSeed(randomSeed(), true);
  },

  setMode: (mode, broadcast = true) => {
    const cleanSeed = sanitizeSeed(get().seed) || "K7M9P2QR";
    const resetOp: MapOp = {
      id: makeOpId(),
      t: "reset",
      seed: cleanSeed,
      mode,
    };
    set((s) => ({
      seed: cleanSeed,
      mode,
      tool: mode === "planet" && s.tool !== "view" && s.tool !== "play" ? "play" : s.tool,
      driveMode:
        s.driveMode === "boat" && mode !== "island" && mode !== "planet"
          ? "car"
          : s.driveMode,
      ops: [],
      placedAssemblies: [],
      seenOpIds: { [resetOp.id]: true },
      activeChunkZ: 0,
      colliderVersion: s.colliderVersion + 1,
    }));
    if (broadcast) get().netSendOp?.(resetOp);
  },

  setActiveChunkZ: (cz) =>
    set((s) => (s.activeChunkZ === cz ? s : { activeChunkZ: cz })),

  pushOp: (op, fromNetwork = false) => {
    if (get().seenOpIds[op.id]) return;

    if (op.t === "reset") {
      set((s) => ({
        seed: sanitizeSeed(op.seed) || s.seed,
        mode: op.mode,
        ops: [],
        seenOpIds: { [op.id]: true },
        activeChunkZ: 0,
        colliderVersion: s.colliderVersion + 1,
      }));
      if (!fromNetwork) get().netSendOp?.(op);
      return;
    }

    if (op.t === "undo") {
      set((s) => ({
        ops: s.ops.filter((item) => item.id !== op.targetOpId),
        seenOpIds: { ...s.seenOpIds, [op.id]: true },
        colliderVersion: s.colliderVersion + 1,
      }));
      if (!fromNetwork) get().netSendOp?.(op);
      return;
    }

    set((s) => {
      const nextOps = s.ops.slice();
      if (op.t === "road" && nextOps.length > 0) {
        const last = nextOps[nextOps.length - 1];
        if (last.t === "road" && last.i === op.i) {
          nextOps[nextOps.length - 1] = op;
        } else {
          nextOps.push(op);
        }
      } else {
        nextOps.push(op);
      }
      return {
        ops: nextOps,
        seenOpIds: { ...s.seenOpIds, [op.id]: true },
        colliderVersion: op.t === "zone" || op.t === "house" || op.t === "spline" ? s.colliderVersion + 1 : s.colliderVersion,
      };
    });

    if (!fromNetwork) get().netSendOp?.(op);
  },

  undoLastOp: () => {
    const s = get();
    const latestAssembly = s.placedAssemblies[s.placedAssemblies.length - 1];
    const latestOp = s.ops[s.ops.length - 1];
    if (latestAssembly && (!latestOp || latestAssembly.id > latestOp.id)) {
      s.undoPlacedAssembly();
      return;
    }
    const currentOps = s.ops;
    if (currentOps.length === 0) return;
    const target = currentOps[currentOps.length - 1];
    s.pushOp({ id: makeOpId(), t: "undo", targetOpId: target.id }, false);
  },

  applySnapshot: (seed, mode, ops) => {
    const seen: Record<string, true> = {};
    for (const op of ops) seen[op.id] = true;
    set((s) => ({
      seed: sanitizeSeed(seed) || s.seed,
      mode,
      ops,
      seenOpIds: seen,
      activeChunkZ: 0,
      colliderVersion: s.colliderVersion + 1,
    }));
  },

  bumpCollider: () => set((s) => ({ colliderVersion: s.colliderVersion + 1 })),
  triggerGlbExport: () => set((s) => ({ exportGlbNonce: s.exportGlbNonce + 1 })),

  registerImportedWorldAsset: (asset) => {
    const prev = get();
    if (asset.kind === "vehicle") {
      prev.customVehicleAsset?.dispose();
      set({
        customVehicleAsset: asset,
        tool: "play",
        driveMode: "custom",
        statusMessage: `Mounted custom KHR vehicle: ${asset.name} (${asset.bundle.wheels.length}w · ${asset.bundle.propellers.length}p)`,
      });
    } else {
      set((s) => ({
        customAssemblyAssets: { ...s.customAssemblyAssets, [asset.id]: asset },
        activeAssemblyAssetId: asset.id,
        tool: s.mode === "planet" ? "play" : "zone",
        zonePreset: "CUSTOM_GLB" as ZoneCode,
        statusMessage: `Loaded KHR structure: ${asset.name} — click terrain to stamp (${asset.bundle.bodies.length} bodies)`,
      }));
    }
  },

  placeCustomAssemblyAt: (x, y, z, rotY) =>
    set((s) => {
      if (!s.activeAssemblyAssetId) return s;
      return {
        placedAssemblies: [
          ...s.placedAssemblies,
          {
            id: makeOpId(),
            assetId: s.activeAssemblyAssetId,
            pos: [Number(x.toFixed(2)), Number(y.toFixed(2)), Number(z.toFixed(2))],
            rotY: Number(rotY.toFixed(4)),
          },
        ],
        statusMessage: "Placed local KHR assembly · double-click a joint to actuate",
      };
    }),

  undoPlacedAssembly: () =>
    set((s) => ({ placedAssemblies: s.placedAssemblies.slice(0, -1) })),

  disposeImportedWorldAssets: () => {
    const state = get();
    state.customVehicleAsset?.dispose();
    for (const asset of Object.values(state.customAssemblyAssets)) asset.dispose();
    set({
      customVehicleAsset: null,
      customAssemblyAssets: {},
      activeAssemblyAssetId: null,
      placedAssemblies: [],
    });
  },
}));
