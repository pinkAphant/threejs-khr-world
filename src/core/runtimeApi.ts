import { latticePose, poseToJSON } from "@khr3/c12";
import {
  deleteHouseRecipe,
  downloadHouseRecipe,
  getHouseRecipe,
  listHouseRecipes,
  parseHouseRecipe,
  saveHouseRecipe,
  serializeHouseRecipe,
  type HouseOrigin,
  type HouseRecipe,
} from "./houseRecipes";
import { loadCustomWorldKhrAsset, loadManifestWorldKhrAsset, loadWorldAssetDocument, sceneAssetKey } from "./worldAssetLoader";
import { isVehicleEntity, useSceneStore } from "./sceneStore";
import type { AssetDocument, SceneDocument, TrsTransform } from "@pinkaphant/kolmo/authoring";
import { SceneDocumentSchema } from "@pinkaphant/kolmo/authoring";
import { makeOpId, useEditorStore, type DriveMode, type EditorTool } from "../ecs/world";
import type { MapTopology } from "../types/protocol";

export interface KhrHouseRecipeApi {
  list: () => HouseRecipe[];
  get: (id: string) => HouseRecipe | null;
  save: (recipe: HouseRecipe) => HouseRecipe;
  delete: (id: string) => boolean;
  import: (json: string, activate?: boolean) => HouseRecipe;
  export: (id?: string) => string;
  download: (id?: string) => void;
  capture: (name: string, id: string) => HouseRecipe;
  place: (recipeOrId: HouseRecipe | string, origin: HouseOrigin) => HouseRecipe;
  placeAtMetres: (recipeOrId: HouseRecipe | string, x: number, y: number, z: number, yaw?: number) => HouseRecipe;
}

export interface KhrRuntimeApi {
  ready: true;
  version: 1;
  recipes: KhrHouseRecipeApi;
  getState: () => {
    seed: string;
    mode: MapTopology;
    tool: EditorTool;
    driveMode: DriveMode;
    operationCount: number;
    placedAssemblyCount: number;
    placedVehicleCount: number;
    sceneEntityCount: number;
    sceneId: string;
    sceneRevision: number;
    activeRecipeId: string;
  };
  setMode: (mode: MapTopology) => void;
  setTool: (tool: EditorTool) => void;
  setDriveMode: (mode: DriveMode) => void;
  undo: () => void;
  importAsset: (file: File) => Promise<{ id: string; name: string; kind: string }>;
  importManifest: (keyOrUrl: string) => Promise<{ id: string; name: string; kind: string }>;
  spawnAsset: (assetKey: string, transform?: TrsTransform) => string;
  placeActiveAssemblyAt: (x: number, y: number, z: number, rotY?: number) => void;
  transformEntity: (entityId: string, transform: TrsTransform) => void;
  deleteEntity: (entityId: string) => void;
  exportScene: () => string;
  importScene: (json: string) => Promise<void>;
}

declare global {
  interface Window {
    KHR3?: KhrRuntimeApi;
  }
}

function resolveRecipe(recipeOrId: HouseRecipe | string): HouseRecipe {
  if (typeof recipeOrId !== "string") return recipeOrId;
  const recipe = getHouseRecipe(recipeOrId);
  if (!recipe) throw new Error(`Unknown house recipe ${recipeOrId}`);
  return recipe;
}

export function installKhrRuntimeApi(): () => void {
  const recipes: KhrHouseRecipeApi = {
    list: listHouseRecipes,
    get: getHouseRecipe,
    save: (recipe) => useEditorStore.getState().storeHouseRecipe(saveHouseRecipe(recipe)),
    delete: deleteHouseRecipe,
    import: (json, activate = true) => {
      const recipe = useEditorStore.getState().storeHouseRecipe(parseHouseRecipe(json));
      if (!activate) {
        const previous = useEditorStore.getState().activeHouseRecipe;
        useEditorStore.getState().setActiveHouseRecipe(previous);
      }
      return recipe;
    },
    export: (id) => {
      const recipe = id
        ? getHouseRecipe(id)
        : useEditorStore.getState().activeHouseRecipe;
      if (!recipe) throw new Error(`Unknown house recipe ${id}`);
      return serializeHouseRecipe(recipe);
    },
    download: (id) => {
      const recipe = id ? getHouseRecipe(id) : useEditorStore.getState().activeHouseRecipe;
      if (!recipe) throw new Error(`Unknown house recipe ${id}`);
      downloadHouseRecipe(recipe);
    },
    capture: (name, id) => useEditorStore.getState().capturePlacedHouse(name, id),
    place: (recipeOrId, origin) => {
      const recipe = resolveRecipe(recipeOrId);
      useEditorStore.getState().placeHouseRecipe(recipe, origin);
      return recipe;
    },
    placeAtMetres: (recipeOrId, x, y, z, yaw = 0) => {
      const recipe = resolveRecipe(recipeOrId);
      if (![x, y, z, yaw].every(Number.isFinite)) throw new Error("Placement coordinates and yaw must be finite");
      const root = latticePose(Math.round(x * 4), Math.round(z * 4), ((Math.round(yaw) % 12) + 12) % 12, Math.round(y * 4));
      useEditorStore.getState().pushOp({
        id: makeOpId(), t: "house", recipe,
        xSteps: Math.round(x * 4), ySteps: Math.round(y * 4), zSteps: Math.round(z * 4),
        yawStep: root.yaw, rootPose: poseToJSON(root),
      });
      return recipe;
    },
  };

  window.KHR3 = {
    ready: true,
    version: 1,
    recipes,
    getState: () => {
      const state = useEditorStore.getState();
      const scene = useSceneStore.getState().scene;
      return {
        seed: state.seed,
        mode: state.mode,
        tool: state.tool,
        driveMode: state.driveMode,
        operationCount: state.ops.length,
        placedAssemblyCount: scene.entities.filter((entity) => !isVehicleEntity(scene, entity)).length,
        placedVehicleCount: scene.entities.filter((entity) => isVehicleEntity(scene, entity)).length,
        sceneEntityCount: scene.entities.length,
        sceneId: scene.id,
        sceneRevision: scene.revision,
        activeRecipeId: state.activeHouseRecipe.id,
      };
    },
    setMode: (mode) => useEditorStore.getState().setMode(mode, false),
    setTool: (tool) => useEditorStore.getState().setTool(tool),
    setDriveMode: (mode) => useEditorStore.getState().setDriveMode(mode),
    undo: () => useEditorStore.getState().undoLastOp(),
    importAsset: async (file) => {
      const asset = await loadCustomWorldKhrAsset(file);
      useEditorStore.getState().registerImportedWorldAsset(asset);
      return { id: asset.id, name: asset.name, kind: asset.kind };
    },
    importManifest: async (keyOrUrl) => {
      const asset = await loadManifestWorldKhrAsset(keyOrUrl);
      useEditorStore.getState().registerImportedWorldAsset(asset);
      return { id: asset.id, name: asset.name, kind: asset.kind };
    },
    spawnAsset: (assetKey, transform) => {
      const entityId = useSceneStore.getState().spawnAsset(assetKey, transform);
      useEditorStore.getState().recordLocalAction({ domain: "scene-spawn", entityId });
      return entityId;
    },
    placeActiveAssemblyAt: (x, y, z, rotY = 0) => useEditorStore.getState().placeCustomAssemblyAt(x, y, z, rotY),
    transformEntity: (entityId, transform) => useEditorStore.getState().transformSceneEntity(entityId, transform),
    deleteEntity: (entityId) => useEditorStore.getState().deleteSceneEntity(entityId),
    exportScene: () => JSON.stringify(useSceneStore.getState().scene),
    importScene: async (json) => {
      const scene = SceneDocumentSchema.parse(JSON.parse(json)) as SceneDocument;
      const staged: Record<string, Awaited<ReturnType<typeof loadWorldAssetDocument>>> = {};
      try {
        for (const document of scene.assets) {
          const asset = await loadWorldAssetDocument(document as AssetDocument);
          staged[sceneAssetKey(document)] = asset;
        }
        useSceneStore.getState().replaceScene(scene, staged);
        useEditorStore.setState({ localActions: [], nextLocalSequence: 1 });
      } catch (error) {
        for (const asset of Object.values(staged)) asset.dispose();
        throw error;
      }
    },
  };
  return () => {
    delete window.KHR3;
  };
}
