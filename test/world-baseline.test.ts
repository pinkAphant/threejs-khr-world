import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { AssetSemanticKind } from "@pinkaphant/kolmo/authoring";
import { ASSET_DOCUMENT_SCHEMA_ID, ASSET_MANIFEST_SCHEMA_ID } from "@pinkaphant/kolmo/authoring";
import { sceneAssetKey, type LoadedWorldKhrAsset } from "../src/core/worldAssetLoader";
import { useSceneStore } from "../src/core/sceneStore";
import { makeOpId, useEditorStore } from "../src/ecs/world";

function fixture(id: string, kind: AssetSemanticKind = "prop") {
  let disposeCount = 0;
  const document = {
    schema: ASSET_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    manifest: {
      schema: ASSET_MANIFEST_SCHEMA_ID,
      schemaVersion: 1,
      id,
      revision: 1,
      kind,
      capabilities: kind === "vehicle.land" ? ["drivable"] : kind === "vehicle.air" ? ["flyable"] : [],
      maker: { id: "world.tests", version: "1.0.0" },
      compiler: { id: "world.tests", version: "1.0.0" },
      engine: { name: "@pinkaphant/kolmo", minVersion: "0.25.9" },
      source: { recipe: {}, blobs: [] },
      artifacts: {
        glb: {
          uri: `https://assets.example/${id}.glb`,
          digest: `sha256:${"a".repeat(64)}`,
          byteLength: 1,
          mediaType: "model/gltf-binary",
        },
      },
    },
  } as const;
  const asset = {
    id: sceneAssetKey(document),
    name: id,
    kind: kind.startsWith("vehicle.") ? "vehicle" : "assembly",
    document,
    bundle: { wheels: [], propellers: [], bodies: [] },
    sizeM: [1, 1, 1],
    dispose: () => {
      disposeCount += 1;
    },
  } as unknown as LoadedWorldKhrAsset;
  return { asset, document, disposeCount: () => disposeCount };
}

beforeEach(() => {
  useSceneStore.getState().reset();
  useEditorStore.getState().customVehicleAsset?.dispose();
  useEditorStore.setState({
    seed: "K7M9P2QR",
    mode: "island",
    ops: [],
    seenOpIds: {},
    customVehicleAsset: null,
    localActions: [],
    nextLocalSequence: 1,
  });
});

test("vehicle mounting and assembly placement both use scene spawn/transform/delete commands", () => {
  const vehicle = fixture("vehicle.scene", "vehicle.land");
  const assembly = fixture("prop.scene");
  useEditorStore.getState().registerImportedWorldAsset(vehicle.asset);
  assert.equal(useSceneStore.getState().scene.entities[0]?.id, "entity.1");
  assert.equal(useSceneStore.getState().selectedVehicleEntityId, "entity.1");

  useEditorStore.getState().registerImportedWorldAsset(assembly.asset);
  useEditorStore.getState().placeCustomAssemblyAt(1.234, 2.345, 3.456, Math.PI / 6);
  let scene = useSceneStore.getState().scene;
  assert.deepEqual(scene.entities.map((entity) => entity.id), ["entity.1", "entity.2"]);
  assert.deepEqual(scene.entities[1]?.transform.position, [1.23, 2.35, 3.46]);
  assert.ok(Math.abs((scene.entities[1]?.transform.rotation[3] ?? 0) - Math.cos(Math.PI / 12)) < 1e-12);

  useEditorStore.getState().transformSceneEntity("entity.2", {
    position: [8, 1, 4],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
  });
  useEditorStore.getState().deleteSceneEntity("entity.1");
  scene = useSceneStore.getState().scene;
  assert.deepEqual(scene.entities.map((entity) => entity.id), ["entity.2"]);
  assert.deepEqual(scene.entities[0]?.transform.position, [8, 1, 4]);
  assert.equal(scene.assets.length, 2, "deletion retains serialized asset resolution");
});

test("deterministic IDs cover repeat placement, deletion, and reset", () => {
  const assembly = fixture("prop.ids");
  useEditorStore.getState().registerImportedWorldAsset(assembly.asset);
  useEditorStore.getState().placeCustomAssemblyAt(0, 0, 0, 0);
  useEditorStore.getState().placeCustomAssemblyAt(1, 0, 0, 0);
  assert.deepEqual(useSceneStore.getState().scene.entities.map((entity) => entity.id), ["entity.1", "entity.2"]);
  useEditorStore.getState().deleteSceneEntity("entity.1");
  useEditorStore.getState().placeCustomAssemblyAt(2, 0, 0, 0);
  assert.equal(useSceneStore.getState().scene.entities.at(-1)?.id, "entity.1");
  useEditorStore.getState().setSeed("ABCDEFGH", false);
  assert.equal(useSceneStore.getState().scene.entities.length, 0);
  assert.equal(useSceneStore.getState().scene.revision, 1);
});

test("global undo orders spawn, terrain edit, and transform by one local sequence", () => {
  const assembly = fixture("prop.undo");
  useEditorStore.getState().registerImportedWorldAsset(assembly.asset);
  useEditorStore.getState().placeCustomAssemblyAt(0, 0, 0, 0);
  useEditorStore.getState().pushOp({ id: makeOpId(), t: "sculpt", x: 1, z: 2, r: 12, d: 3 }, false);
  const transformed = {
    position: [5, 6, 7],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
  } as const;
  useEditorStore.getState().transformSceneEntity("entity.1", transformed);
  assert.deepEqual(useEditorStore.getState().localActions.map((action) => action.domain), [
    "scene-spawn",
    "map",
    "scene-transform",
  ]);

  useEditorStore.getState().undoLastOp();
  assert.deepEqual(useSceneStore.getState().scene.entities[0]?.transform.position, [0, 0, 0]);
  assert.equal(useEditorStore.getState().ops.length, 1);
  useEditorStore.getState().undoLastOp();
  assert.equal(useEditorStore.getState().ops.length, 0);
  assert.equal(useSceneStore.getState().scene.entities.length, 1);
  useEditorStore.getState().undoLastOp();
  assert.equal(useSceneStore.getState().scene.entities.length, 0);
  assert.equal(useEditorStore.getState().localActions.length, 0);
});

test("duplicate registration, conflicts, failed spawn, and reset preserve resource ownership", () => {
  const original = fixture("prop.owner");
  useEditorStore.getState().registerImportedWorldAsset(original.asset);
  const before = JSON.stringify(useSceneStore.getState().scene);

  const duplicate = fixture("prop.owner");
  useSceneStore.getState().registerAsset(duplicate.asset);
  assert.equal(duplicate.disposeCount(), 1);
  assert.equal(original.disposeCount(), 0);
  assert.equal(JSON.stringify(useSceneStore.getState().scene), before);

  const conflict = fixture("prop.owner");
  (conflict.document.manifest as { name?: string }).name = "Conflict";
  assert.throws(() => useSceneStore.getState().registerAsset(conflict.asset), /Cannot replace registered asset/);
  assert.equal(conflict.disposeCount(), 1);
  assert.equal(original.disposeCount(), 0);
  assert.equal(JSON.stringify(useSceneStore.getState().scene), before);

  assert.throws(() => useSceneStore.getState().spawnAsset("missing@1"), /unregistered scene asset/);
  assert.equal(JSON.stringify(useSceneStore.getState().scene), before);
  useSceneStore.getState().reset();
  useSceneStore.getState().reset();
  assert.equal(original.disposeCount(), 1);
});
