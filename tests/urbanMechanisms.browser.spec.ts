import { expect, test, type Page } from "@playwright/test";

type Vec3 = [number, number, number];

interface BodySnapshot {
  position: Vec3;
  velocity: Vec3;
  mass: number;
}

interface UrbanSnapshot {
  frames: number;
  player: BodySnapshot & { grounded: boolean };
  elevatorLuggage: BodySnapshot;
  escalatorLuggage: BodySnapshot;
  elevator: {
    phase: string;
    currentFloor: number | null;
    liftCoordinate: number;
  };
  escalator: {
    direction: string;
    riders: Array<{ id: string; distance: number; atLowerEnd: boolean; atUpperEnd: boolean }>;
  };
  drawbridge: {
    state: string;
    trafficBlocked: boolean;
    deckTraversable: boolean;
    leaves: Record<string, number>;
  };
}

interface UrbanDebug {
  ready: boolean;
  snapshot: () => UrbanSnapshot;
  control: (name: string) => boolean;
  placePlayer: (position: Vec3) => void;
  placeEscalatorLuggage: (position: Vec3) => void;
}

declare global {
  interface Window {
    __URBAN_MECHANISMS__?: UrbanDebug;
  }
}

async function openScene(page: Page): Promise<void> {
  await page.goto("/urban-mechanisms.html");
  await page.waitForFunction(() => window.__URBAN_MECHANISMS__?.ready === true, undefined, { timeout: 90_000 });
}

async function snapshot(page: Page): Promise<UrbanSnapshot> {
  return page.evaluate(() => window.__URBAN_MECHANISMS__!.snapshot());
}

test("standalone scene loads real KHR assemblies and a live Ecctrl body", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openScene(page);
  const initial = await snapshot(page);
  expect(initial.frames).toBeGreaterThan(0);
  expect(initial.player.position.every(Number.isFinite)).toBe(true);
  expect(initial.elevatorLuggage.position.every(Number.isFinite)).toBe(true);
  expect(initial.escalatorLuggage.position.every(Number.isFinite)).toBe(true);
  expect(initial.player.mass).toBeCloseTo(75, 5);
  expect(initial.elevatorLuggage.mass).toBeCloseTo(25, 5);
  expect(initial.escalatorLuggage.mass).toBeCloseTo(25, 5);
  expect(initial.elevator.phase).toBeTruthy();
  expect(initial.drawbridge.state).toBeTruthy();
  expect(errors).toEqual([]);
});

test("real Ecctrl and dynamic luggage ride the elevator to floor two", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openScene(page);
  const initial = await snapshot(page);
  expect(await page.evaluate(() => window.__URBAN_MECHANISMS__!.control("cab_floor_2"))).toBe(true);
  await page.waitForFunction(() => {
    const state = window.__URBAN_MECHANISMS__!.snapshot();
    return state.elevator.currentFloor === 2 && state.elevator.phase === "open";
  }, undefined, { timeout: 120_000 });
  await page.waitForFunction((start) => {
    const state = window.__URBAN_MECHANISMS__!.snapshot();
    return Math.abs(state.player.position[1] - start.player[1] - 6) < 0.3
      && Math.abs(state.elevatorLuggage.position[1] - start.luggage[1] - 6) < 0.3
      && Math.abs(state.player.velocity[1]) < 0.15
      && Math.abs(state.elevatorLuggage.velocity[1]) < 0.15;
  }, {
    player: initial.player.position,
    luggage: initial.elevatorLuggage.position,
  }, { timeout: 30_000 });
  const arrived = await snapshot(page);
  expect(arrived.player.position[1]).toBeGreaterThan(initial.player.position[1] + 5.7);
  expect(arrived.elevatorLuggage.position[1]).toBeGreaterThan(initial.elevatorLuggage.position[1] + 5.7);
  expect(errors).toEqual([]);
});

test("real Ecctrl and dynamic luggage complete supported escalator rides", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openScene(page);
  await page.evaluate(() => {
    const debug = window.__URBAN_MECHANISMS__!;
    debug.placePlayer([4.7, 0.92, -6.15]);
    debug.placeEscalatorLuggage([5.35, 0.52, -6.15]);
    debug.control("escalator_direction_up");
  });
  await page.waitForFunction(() => {
    const state = window.__URBAN_MECHANISMS__!.snapshot();
    return state.player.position[2] > 2.15 && state.escalatorLuggage.position[2] > 2.15
      && Math.abs(state.player.position[1] - 3.92) < 0.3
      && Math.abs(state.escalatorLuggage.position[1] - 3.52) < 0.3;
  }, undefined, { timeout: 90_000 });

  await page.evaluate(() => {
    const debug = window.__URBAN_MECHANISMS__!;
    debug.placePlayer([4.7, 3.92, 2.15]);
    debug.placeEscalatorLuggage([5.35, 3.52, 2.15]);
    debug.control("escalator_direction_down");
  });
  await page.waitForFunction(() => {
    const state = window.__URBAN_MECHANISMS__!.snapshot();
    return state.player.position[2] < -6.2 && state.escalatorLuggage.position[2] < -6.2
      && Math.abs(state.player.position[1] - 0.92) < 0.3
      && Math.abs(state.escalatorLuggage.position[1] - 0.52) < 0.3;
  }, undefined, { timeout: 90_000 });
  expect(errors).toEqual([]);
});

test("mesh command path moves real drawbridge joints without opening traffic", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openScene(page);
  expect(await page.evaluate(() => window.__URBAN_MECHANISMS__!.control("drawbridge_toggle"))).toBe(true);
  await page.waitForFunction(() => {
    const state = window.__URBAN_MECHANISMS__!.snapshot().drawbridge;
    return state.state === "opening" && Object.values(state.leaves).every((value) => value > 0.05);
  }, undefined, { timeout: 60_000 });
  const moving = (await snapshot(page)).drawbridge;
  expect(moving.trafficBlocked).toBe(true);
  expect(moving.deckTraversable).toBe(false);
  expect(errors).toEqual([]);
});
