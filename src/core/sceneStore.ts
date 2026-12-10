import { create } from "zustand";
import {
  AUTHORING_COMMAND_SCHEMA_ID,
  DELETE_SCENE_ENTITY_COMMAND_TYPE,
  REGISTER_SCENE_ASSET_COMMAND_TYPE,
  SPAWN_SCENE_ENTITY_COMMAND_TYPE,
  UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE,
  SceneDocumentSchema,
  allocateSceneEntityId,
  applyDeleteSceneEntityCommand,
  applyRegisterSceneAssetCommand,
  applySpawnSceneEntityCommand,
  applyUpdateSceneEntityTransformCommand,
  type AuthoringCommandEnvelope,
  type JsonValue,
  type SceneDocument,
  type SceneEntity,
  type TrsTransform,
} from "@pinkaphant/kolmo/authoring";
import { sceneAssetKey, type LoadedWorldKhrAsset } from "./worldAssetLoader";

export const DEFAULT_VEHICLE_TRANSFORM: TrsTransform = {
  position: [0, 1, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
};

export function createEmptyWorldScene(): SceneDocument {
  return {
    schema: "kolmo.scene-document",
    schemaVersion: 1,
    id: "scene.world",
    revision: 1,
    assets: [],
    entities: [],
  };
}

function sceneCommand(scene: SceneDocument, type: string, payload: JsonValue): AuthoringCommandEnvelope {
  return {
    schema: AUTHORING_COMMAND_SCHEMA_ID,
    schemaVersion: 1,
    id: `command.local.${scene.revision + 1}`,
    type,
    target: { document: "scene", id: scene.id, revision: scene.revision },
    payload,
  };
}

function spawnInScene(
  scene: SceneDocument,
  asset: SceneEntity["asset"],
  transform: TrsTransform,
  entityId = allocateSceneEntityId(scene),
): { scene: SceneDocument; entityId: string } {
  const next = applySpawnSceneEntityCommand(
    scene,
    sceneCommand(scene, SPAWN_SCENE_ENTITY_COMMAND_TYPE, {
      entityId,
      asset,
      transform,
    }),
  );
  return { scene: next, entityId };
}

function selectedVehicleAfterDelete(scene: SceneDocument): string | null {
  return scene.entities.find((entity) => {
    const document = scene.assets.find(
      (asset) => asset.manifest.id === entity.asset.id && asset.manifest.revision === entity.asset.revision,
    );
    return document?.manifest.kind.startsWith("vehicle.");
  })?.id ?? null;
}

interface SceneState {
  scene: SceneDocument;
  assets: Record<string, LoadedWorldKhrAsset>;
  activeAssetKey: string | null;
  selectedVehicleEntityId: string | null;
  registerAsset: (asset: LoadedWorldKhrAsset) => { entityId?: string };
  spawnAsset: (key: string, transform?: TrsTransform) => string;
  transformEntity: (entityId: string, transform: TrsTransform) => void;
  deleteEntity: (entityId: string) => SceneEntity;
  restoreEntity: (entity: SceneEntity) => void;
  replaceScene: (scene: SceneDocument, assets: Record<string, LoadedWorldKhrAsset>) => void;
  reset: () => void;
}

export const useSceneStore = create<SceneState>((set, get) => ({
  scene: createEmptyWorldScene(),
  assets: {},
  activeAssetKey: null,
  selectedVehicleEntityId: null,

  registerAsset: (asset) => {
    if (!asset.document) throw new Error("Scene assets require a serialized asset document");
    const document = asset.document;
    const key = sceneAssetKey(document);
    const previous = get();
    const existing = previous.assets[key];
    if (existing) {
      if (JSON.stringify(existing.document) !== JSON.stringify(document)) {
        asset.dispose();
        throw new Error(`Cannot replace registered asset ${key} with different content`);
      }
      asset.dispose();
      set({ activeAssetKey: key });
      return {};
    }

    let entityId: string | undefined;
    try {
      set((state) => {
        let scene = applyRegisterSceneAssetCommand(
          state.scene,
          sceneCommand(state.scene, REGISTER_SCENE_ASSET_COMMAND_TYPE, { asset: document } as unknown as JsonValue),
        );
        let selectedVehicleEntityId = state.selectedVehicleEntityId;
        if (document.manifest.kind.startsWith("vehicle.")) {
          const spawned = spawnInScene(scene, { id: document.manifest.id, revision: document.manifest.revision }, DEFAULT_VEHICLE_TRANSFORM);
          scene = spawned.scene;
          entityId = spawned.entityId;
          selectedVehicleEntityId = entityId;
        }
        return {
          scene,
          assets: { ...state.assets, [key]: asset },
          activeAssetKey: key,
          selectedVehicleEntityId,
        };
      });
      return entityId ? { entityId } : {};
    } catch (error) {
      asset.dispose();
      throw error;
    }
  },

  spawnAsset: (key, transform = DEFAULT_VEHICLE_TRANSFORM) => {
    const state = get();
    const asset = state.assets[key];
    if (!asset?.document) throw new Error(`Cannot spawn unregistered scene asset ${key}`);
    const spawned = spawnInScene(
      state.scene,
      { id: asset.document.manifest.id, revision: asset.document.manifest.revision },
      transform,
    );
    set({
      scene: spawned.scene,
      activeAssetKey: key,
      selectedVehicleEntityId: asset.kind === "vehicle" ? spawned.entityId : state.selectedVehicleEntityId,
    });
    return spawned.entityId;
  },

  transformEntity: (entityId, transform) => {
    const scene = get().scene;
    const next = applyUpdateSceneEntityTransformCommand(
      scene,
      sceneCommand(scene, UPDATE_SCENE_ENTITY_TRANSFORM_COMMAND_TYPE, { entityId, transform }),
    );
    set({ scene: next });
  },

  deleteEntity: (entityId) => {
    const scene = get().scene;
    const entity = scene.entities.find((candidate) => candidate.id === entityId);
    if (!entity) throw new Error(`Cannot delete missing scene entity ${entityId}`);
    const next = applyDeleteSceneEntityCommand(
      scene,
      sceneCommand(scene, DELETE_SCENE_ENTITY_COMMAND_TYPE, { entityId }),
    );
    set((state) => ({
      scene: next,
      selectedVehicleEntityId:
        state.selectedVehicleEntityId === entityId ? selectedVehicleAfterDelete(next) : state.selectedVehicleEntityId,
    }));
    return structuredClone(entity);
  },

  restoreEntity: (entity) => {
    const scene = get().scene;
    const spawned = spawnInScene(scene, entity.asset, entity.transform, entity.id);
    set({ scene: spawned.scene });
  },

  replaceScene: (sceneInput, assets) => {
    const scene = SceneDocumentSchema.parse(sceneInput);
    for (const document of scene.assets) {
      if (!assets[sceneAssetKey(document)]) throw new Error(`Missing staged runtime asset ${sceneAssetKey(document)}`);
    }
    const previous = get().assets;
    set({
      scene,
      assets,
      activeAssetKey: scene.assets[0] ? sceneAssetKey(scene.assets[0]) : null,
      selectedVehicleEntityId: selectedVehicleAfterDelete(scene),
    });
    for (const asset of Object.values(previous)) asset.dispose();
  },

  reset: () => {
    const previous = get().assets;
    set({
      scene: createEmptyWorldScene(),
      assets: {},
      activeAssetKey: null,
      selectedVehicleEntityId: null,
    });
    for (const asset of Object.values(previous)) asset.dispose();
  },
}));

export function sceneAssetForEntity(scene: SceneDocument, entity: SceneEntity) {
  const document = scene.assets.find(
    (asset) => asset.manifest.id === entity.asset.id && asset.manifest.revision === entity.asset.revision,
  );
  return document ? sceneAssetKey(document) : null;
}

export function isVehicleEntity(scene: SceneDocument, entity: SceneEntity): boolean {
  return scene.assets.some(
    (asset) =>
      asset.manifest.id === entity.asset.id &&
      asset.manifest.revision === entity.asset.revision &&
      asset.manifest.kind.startsWith("vehicle."),
  );
}
