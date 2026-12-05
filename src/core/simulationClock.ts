/** Shared fixed-step clock for water forces and all rendered water uniforms. */
export const FIXED_SIMULATION_DT = 1 / 60;
export const MAX_SIMULATION_SUBSTEPS = 8;

export class FixedSimulationClock {
  time = 0;
  accumulator = 0;
  frameStartTime = 0;
  frameSteps = 0;

  resetAccumulator(): void {
    this.accumulator = 0;
    this.frameSteps = 0;
    this.frameStartTime = this.time;
  }

  advance(frameDt: number): number {
    this.frameStartTime = this.time;
    if (!Number.isFinite(frameDt) || frameDt <= 0) {
      this.frameSteps = 0;
      return 0;
    }
    this.accumulator += Math.min(frameDt, 0.25);
    const available = Math.floor((this.accumulator + 1e-12) / FIXED_SIMULATION_DT);
    this.frameSteps = Math.min(available, MAX_SIMULATION_SUBSTEPS);
    this.accumulator -= this.frameSteps * FIXED_SIMULATION_DT;
    if (this.frameSteps === MAX_SIMULATION_SUBSTEPS && this.accumulator >= FIXED_SIMULATION_DT) {
      // Bounded catch-up after a long stall; never inject a giant physics delta.
      this.accumulator %= FIXED_SIMULATION_DT;
    }
    this.time += this.frameSteps * FIXED_SIMULATION_DT;
    return this.frameSteps;
  }

  stepTime(index: number): number {
    return this.frameStartTime + (index + 1) * FIXED_SIMULATION_DT;
  }
}

export const worldSimulationClock = new FixedSimulationClock();
