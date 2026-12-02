import test from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  auditUrbanJointMotion,
  defaultCubicWaveRoot,
  discoverUrbanArticulatedAssets,
  inspectUrbanAsset,
} from "../src/integration/urbanArticulated/audit";

await RAPIER.init({});
const root = defaultCubicWaveRoot();

test("discovers the 146-asset queue and every declared articulation without substituting mechanism tests", () => {
  const discovery = discoverUrbanArticulatedAssets(root);
  assert.equal(discovery.queueAssetCount, 146);
  assert.equal(discovery.articulatedAssetCount, 41);
  assert.equal(discovery.declaredJointCount, 174);
  assert.equal(new Set(discovery.entries.map((entry) => entry.id)).size, 41);
  assert.deepEqual(
    discovery.nonArticulatedIds.filter((id) => id.includes("escalator")),
    ["c12_escalator_3x9", "c12_escalator_3x9_landing", "c12_escalator_3x9_balustrade"],
  );
});

test("all 174 declared joints resolve to named KHR bodies, colliders, finite physics, limits, and drives", async () => {
  const discovery = discoverUrbanArticulatedAssets(root);
  const failures = [];
  for (const entry of discovery.entries) {
    const inspection = await inspectUrbanAsset(entry, root);
    failures.push(...inspection.failures);
    assert.equal(inspection.structure.filter((joint) => joint.jointName !== "<asset>").length, entry.joints.length);
    assert.equal(inspection.structureResources.geometriesMaterialsTextures, inspection.structureResources.disposedResources);
  }
  assert.deepEqual(failures, [], `Unresolved or invalid declared joints:\n${failures.map((failure) => JSON.stringify(failure)).join("\n")}`);
});

test("every declared joint moves to measured open and closed coordinates and cleans up", async (context) => {
  const discovery = discoverUrbanArticulatedAssets(root);
  for (const entry of discovery.entries) {
    await context.test(entry.id, async () => {
      const failures = [];
      for (const jointName of entry.joints) {
        const motion = await auditUrbanJointMotion(entry, jointName, { cubicWaveRoot: root });
        failures.push(...motion.failures);
        assert.equal(motion.resources.bodiesAfterDispose, 0, `${jointName} leaked bodies`);
        assert.equal(motion.resources.collidersAfterDispose, 0, `${jointName} leaked colliders`);
        assert.equal(motion.resources.jointsAfterDispose, 0, `${jointName} leaked Rapier joints`);
        assert.equal(
          motion.resources.disposedResources,
          motion.resources.geometriesMaterialsTextures,
          `${jointName} leaked rendering resources`,
        );
      }
      assert.deepEqual(
        failures,
        [],
        `Unresolved, nonmoving, unreturned, or limit-violating real joints:\n${failures.map((failure) => JSON.stringify(failure)).join("\n")}`,
      );
    });
  }
});
