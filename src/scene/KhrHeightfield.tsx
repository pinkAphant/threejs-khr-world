import React, { useEffect, useRef } from "react";
import {
  RigidBody,
  useRapier,
  type RapierCollider,
  type RapierRigidBody,
  type RigidBodyProps,
} from "@react-three/rapier";
import { KhrValidationError } from "@khr3/core";
import { assignRef } from "@khr3/core/react";
import {
  KHR_HEIGHTFIELD_FLAGS,
  transposeHeightfieldForRapier,
  type HeightfieldLayout,
} from "@khr3/world/terrain";

export interface KhrHeightfieldProps extends Omit<RigidBodyProps, "type" | "colliders" | "ref"> {
  readonly ref?: React.Ref<RapierRigidBody>;
  readonly colliderRef?: React.Ref<RapierCollider>;
  readonly heights: Float32Array;
  readonly segments: number | readonly [nrows: number, ncols: number];
  readonly size: readonly [sizeX: number, sizeZ: number];
  readonly layout?: HeightfieldLayout;
  readonly friction?: number;
  readonly restitution?: number;
  readonly collisionGroups?: number;
  readonly solverGroups?: number;
  readonly version?: number;
}

export function KhrHeightfield({
  ref,
  colliderRef,
  heights,
  segments,
  size,
  layout = "rapier-column-major",
  friction = 0.85,
  restitution = 0.05,
  collisionGroups,
  solverGroups,
  version = 0,
  children,
  ...rbProps
}: KhrHeightfieldProps): React.JSX.Element {
  const { rapier, world } = useRapier();
  const rbRef = useRef<RapierRigidBody | null>(null);
  const nrows = typeof segments === "number" ? segments : segments[0];
  const ncols = typeof segments === "number" ? segments : segments[1];
  const [sizeX, sizeZ] = size;

  const assignRb = (rb: RapierRigidBody | null) => {
    rbRef.current = rb;
    assignRef(ref, rb);
  };

  useEffect(() => {
    const rb = rbRef.current;
    if (!rb || world.getRigidBody(rb.handle) !== rb) return;
    const colHeights =
      layout === "row-major" ? transposeHeightfieldForRapier(heights, nrows, ncols) : heights;
    const expected = (nrows + 1) * (ncols + 1);
    if (colHeights.length !== expected) {
      throw new KhrValidationError(
        `KhrHeightfield: expected ${expected} samples for ${nrows}x${ncols} cells, got ${colHeights.length}`,
      );
    }
    const desc = rapier.ColliderDesc.heightfield(
      nrows,
      ncols,
      colHeights,
      { x: sizeX, y: 1, z: sizeZ },
      KHR_HEIGHTFIELD_FLAGS,
    );
    desc.setFriction(friction);
    desc.setRestitution(restitution);
    if (collisionGroups !== undefined) desc.setCollisionGroups(collisionGroups);
    if (solverGroups !== undefined || collisionGroups !== undefined) {
      desc.setSolverGroups(solverGroups ?? collisionGroups!);
    }
    const col = world.createCollider(desc, rb);
    assignRef(colliderRef, col);
    return () => {
      assignRef(colliderRef, null);
      if (world.getCollider(col.handle) === col) {
        world.removeCollider(col, false);
      }
    };
  }, [
    rapier,
    world,
    heights,
    nrows,
    ncols,
    sizeX,
    sizeZ,
    layout,
    friction,
    restitution,
    collisionGroups,
    solverGroups,
    version,
    colliderRef,
  ]);

  return (
    <RigidBody ref={assignRb} type="fixed" colliders={false} {...rbProps}>
      {children}
    </RigidBody>
  );
}
