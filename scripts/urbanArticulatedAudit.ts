import fs from "node:fs";
import path from "node:path";
import RAPIER from "@dimforge/rapier3d-compat";
import {
  URBAN_AUDIT_DELIVERY_RELATIVE,
  defaultCubicWaveRoot,
  runUrbanArticulatedAudit,
  type UrbanAuditReport,
} from "../src/integration/urbanArticulated/audit";

function textReceipt(report: UrbanAuditReport): string {
  const { totals } = report;
  const attemptedEndpoints = report.assets.reduce((sum, asset) => sum + asset.motion.reduce(
    (inner, joint) => inner + Number(joint.open !== null) + Number(joint.closed !== null),
    0,
  ), 0);
  const lines = [
    `Urban real-KHR articulation audit: ${totals.failureCount === 0 ? "PASS" : "FAIL"}`,
    `Generated: ${report.generatedAt}`,
    "Scope: generic joint motion only; no player traversal, automatic sensor sequence, or full mechanism sequence is claimed.",
    "",
    `Queue assets: ${totals.queueAssets}; articulated assets: ${totals.articulatedAssets}; declared joints: ${totals.declaredJoints}`,
    `Assets pass/fail: ${totals.assetPassCount}/${totals.assetFailCount}`,
    `Structural joints pass/fail: ${totals.structuralJointPassCount}/${totals.structuralJointFailCount}`,
    `Motion joints pass/fail: ${totals.motionJointPassCount}/${totals.motionJointFailCount}`,
    `Endpoints pass/fail/attempted: ${totals.endpointPassCount}/${totals.endpointFailCount}/${attemptedEndpoints}`,
    `Failures: ${totals.failureCount}`,
    `Rapier: ${totals.rapierSteps} steps, ${totals.simulatedSec.toFixed(3)} simulated seconds at ${report.configuration.timestepSec} s/step`,
    `Wall time: ${(totals.wallMs / 1000).toFixed(3)} seconds`,
    `Geometry/material/texture resources disposed: ${totals.disposedResources}/${totals.resources}`,
    "Physics cleanup is recorded per joint as bodies/colliders/joints before and after disposal.",
    "",
    "Per asset:",
  ];
  for (const asset of report.assets) {
    const motionPass = asset.motion.filter((joint) => joint.failures.length === 0).length;
    const structuralPass = asset.structure.filter((joint) => joint.jointName !== "<asset>" && joint.failures.length === 0).length;
    lines.push(
      `${asset.failures.length === 0 ? "PASS" : "FAIL"} ${asset.id}: declared=${asset.declaredJointCount} structure=${structuralPass}/${asset.declaredJointCount} motion=${motionPass}/${asset.motion.length} bodies=${asset.loadedBodyCount} colliders=${asset.loadedColliderCount} wall=${(asset.wallMs / 1000).toFixed(3)}s`,
    );
  }
  lines.push("", "Failures:");
  if (report.failures.length === 0) lines.push("none");
  for (const failure of report.failures) {
    lines.push(
      `${failure.assetId} ${failure.jointName ?? "<asset>"} [${failure.phase}/${failure.code}] ${failure.message}${failure.measurements ? ` ${JSON.stringify(failure.measurements)}` : ""}`,
    );
  }
  lines.push("", "Remaining limits:");
  for (const note of report.scope.notes) lines.push(`- ${note}`);
  lines.push(`- Targets use max(0.01, 3% of authored span) tolerance and ${report.configuration.stableFramesRequired} stable frames; original limits and drive gains are unchanged.`);
  return `${lines.join("\n")}\n`;
}

await RAPIER.init({});
const cubicWaveRoot = defaultCubicWaveRoot();
const report = await runUrbanArticulatedAudit({
  cubicWaveRoot,
  onAssetComplete: (asset, completed, total) => {
    const motionPass = asset.motion.filter((joint) => joint.failures.length === 0).length;
    console.log(
      `[${completed}/${total}] ${asset.failures.length === 0 ? "PASS" : "FAIL"} ${asset.id} motion=${motionPass}/${asset.motion.length} failures=${asset.failures.length} wall=${(asset.wallMs / 1000).toFixed(2)}s`,
    );
  },
});
const outputDir = path.join(cubicWaveRoot, URBAN_AUDIT_DELIVERY_RELATIVE);
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
fs.writeFileSync(path.join(outputDir, "report.txt"), textReceipt(report));
console.log(JSON.stringify({ outputDir, totals: report.totals }, null, 2));
if (report.totals.failureCount > 0) process.exitCode = 1;
