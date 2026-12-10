import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import * as THREE from "three";
import { ensureHeadlessFileReader, exportKhrGlb } from "@khr3/core";
import {
  ASSET_DOCUMENT_SCHEMA_ID,
  ASSET_MANIFEST_SCHEMA_ID,
  type AssetDocument,
  type AssetSemanticKind,
} from "@pinkaphant/kolmo/authoring";
import { installKhrRuntimeApi } from "../src/core/runtimeApi";
import { loadWorldAssetDocument, sceneAssetKey } from "../src/core/worldAssetLoader";
import { useSceneStore } from "../src/core/sceneStore";
import { useEditorStore } from "../src/ecs/world";

ensureHeadlessFileReader();

function documentFor(id: string, kind: AssetSemanticKind, uri: string, digest: string, byteLength: number): AssetDocument {
  return {
    schema: ASSET_DOCUMENT_SCHEMA_ID,
    schemaVersion: 1,
    manifest: {
      schema: ASSET_MANIFEST_SCHEMA_ID,
      schemaVersion: 1,
      id,
      revision: 1,
      kind,
      capabilities: kind === "vehicle.land" ? ["drivable"] : [],
      maker: { id: "world.tests", version: "1.0.0" },
      compiler: { id: "world.tests", version: "1.0.0" },
      engine: { name: "@pinkaphant/kolmo", minVersion: "0.25.9" },
      source: { recipe: {}, blobs: [] },
      artifacts: { glb: { uri, digest, byteLength, mediaType: "model/gltf-binary" } },
      validation: { status: "passed", issues: [] },
    },
  };
}

test("save, serialize, fresh runtime, verified resolution, and respawn preserve the complete scene", async () => {
  const root = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const cube = new THREE.Mesh(geometry, material);
  cube.name = "RoundTripCube";
  root.add(cube);
  const glb = await exportKhrGlb(root, []);
  geometry.dispose();
  material.dispose();
  const digest = `sha256:${createHash("sha256").update(new Uint8Array(glb)).digest("hex")}`;
  const vehicleDocument = documentFor("vehicle.roundtrip", "vehicle.land", "https://assets.example/vehicle.glb", digest, glb.byteLength);
  const assemblyDocument = documentFor("prop.roundtrip", "prop", "https://assets.example/prop.glb", digest, glb.byteLength);

  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const requested: string[] = [];
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true });
  globalThis.fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    return new Response(Buffer.from(glb), { status: 200, headers: { "Content-Type": "model/gltf-binary" } });
  };
  const uninstall = installKhrRuntimeApi();
  try {
    useEditorStore.getState().registerImportedWorldAsset(await loadWorldAssetDocument(vehicleDocument));
    useEditorStore.getState().registerImportedWorldAsset(await loadWorldAssetDocument(assemblyDocument));
    useEditorStore.getState().placeCustomAssemblyAt(4, 2, -3, 0);
    const saved = window.KHR3!.exportScene();
    assert.deepEqual(JSON.parse(saved).entities.map((entity: { id: string }) => entity.id), ["entity.1", "entity.2"]);

    useSceneStore.getState().reset();
    assert.deepEqual(useSceneStore.getState().assets, {});
    requested.length = 0;
    await window.KHR3!.importScene(saved);
    assert.equal(window.KHR3!.exportScene(), saved);
    assert.deepEqual(requested, ["https://assets.example/vehicle.glb", "https://assets.example/prop.glb"]);
    assert.ok(useSceneStore.getState().assets[sceneAssetKey(vehicleDocument)]?.bundle.scene.getObjectByName("RoundTripCube"));

    const spawned = window.KHR3!.spawnAsset(sceneAssetKey(assemblyDocument));
    assert.equal(spawned, "entity.3");
    assert.equal(window.KHR3!.getState().sceneEntityCount, 3);

    const invalid = JSON.parse(saved) as ReturnType<typeof JSON.parse>;
    invalid.assets[0].manifest.artifacts.glb.digest = `sha256:${"b".repeat(64)}`;
    const beforeFailure = window.KHR3!.exportScene();
    await assert.rejects(() => window.KHR3!.importScene(JSON.stringify(invalid)), /SHA-256 digest mismatch/);
    assert.equal(window.KHR3!.exportScene(), beforeFailure);
    assert.equal(window.KHR3!.getState().sceneEntityCount, 3);
  } finally {
    useSceneStore.getState().reset();
    uninstall();
    Object.defineProperty(globalThis, "window", { value: previousWindow, configurable: true, writable: true });
    globalThis.fetch = previousFetch;
  }
});

test("embedded raw GLB documents reload without network or a previous registry", async () => {
  const root = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial();
  root.add(new THREE.Mesh(geometry, material));
  const glb = await exportKhrGlb(root, []);
  geometry.dispose();
  material.dispose();
  const digest = `sha256:${createHash("sha256").update(new Uint8Array(glb)).digest("hex")}`;
  const document = documentFor("prop.embedded", "prop", "embedded:prop.embedded", digest, glb.byteLength);
  document.manifest.source.recipe.embeddedGlbBase64 = Buffer.from(glb).toString("base64");
  const loaded = await loadWorldAssetDocument(document);
  try {
    assert.ok(loaded.bundle.scene);
    assert.equal(loaded.document?.manifest.artifacts.glb.uri, "embedded:prop.embedded");
  } finally {
    loaded.dispose();
  }
});
