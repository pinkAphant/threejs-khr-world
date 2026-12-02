import { expect, test } from '@playwright/test';

interface WheelDebug {
  name: string;
  rayHit: boolean;
  compressionM: number;
  slipStrength: number;
}
interface VehicleDebug {
  speedKmh: number;
  engineRPM: number;
  chassisClearanceM: number;
  frameSteps: number;
  wheels: WheelDebug[];
}

test('math car proves contact and equilibrium across frame schedules', async ({ page }) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  for (const cpuRate of [1, 4]) {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.KHR3?.ready));
    await page.evaluate(() => {
      window.KHR3!.setMode('highway');
      window.KHR3!.setTool('play');
    });
    await page.waitForFunction(() => {
      const debug = (window as unknown as { __KHR3_VEHICLE_DEBUG__?: VehicleDebug }).__KHR3_VEHICLE_DEBUG__;
      return debug?.wheels.length === 4 && debug.wheels.every((wheel) => wheel.rayHit);
    });

    const settled = await page.evaluate(() => (window as unknown as { __KHR3_VEHICLE_DEBUG__: VehicleDebug }).__KHR3_VEHICLE_DEBUG__);
    console.log('settled vehicle debug', JSON.stringify(settled));
    expect(settled.wheels).toHaveLength(4);
    for (const wheel of settled.wheels) {
      expect(wheel.rayHit).toBe(true);
      expect(wheel.compressionM).toBeGreaterThanOrEqual(0);
      expect(wheel.compressionM).toBeLessThan(0.241);
      expect(Number.isFinite(wheel.slipStrength)).toBe(true);
    }
    expect(Number.isFinite(settled.chassisClearanceM)).toBe(true);
    expect(settled.frameSteps).toBeGreaterThan(0);

    await page.keyboard.down('w');
    await page.waitForTimeout(10_000);
    await page.keyboard.up('w');
    const driven = await page.evaluate(() => (window as unknown as { __KHR3_VEHICLE_DEBUG__: VehicleDebug }).__KHR3_VEHICLE_DEBUG__);
    expect(driven.speedKmh).toBeGreaterThan(1);
    expect(driven.speedKmh).toBeLessThan(200);
    expect(driven.engineRPM).toBeLessThanOrEqual(7850);

    await page.waitForTimeout(3_000);
    const coasting = await page.evaluate(() => (window as unknown as { __KHR3_VEHICLE_DEBUG__: VehicleDebug }).__KHR3_VEHICLE_DEBUG__);
    expect(Number.isFinite(coasting.speedKmh)).toBe(true);
    expect(coasting.speedKmh).toBeLessThan(200);
    for (const wheel of coasting.wheels) expect(Number.isFinite(wheel.compressionM)).toBe(true);
    console.log(`vehicle schedule x${cpuRate}`, JSON.stringify({ settled, driven, coasting }));
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }

  expect(pageErrors).toEqual([]);
});
