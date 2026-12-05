import { buildKolmogorovWorld } from './kolmogorov';
import type { MapOp, MapTopology } from '../types/protocol';

export interface ChunkWorkerRequest {
  readonly id: number;
  readonly seed: string;
  readonly mode: MapTopology;
  readonly ops: readonly MapOp[];
  readonly activeChunkZ: number;
}

self.onmessage = (event: MessageEvent<ChunkWorkerRequest>) => {
  const { id, seed, mode, ops, activeChunkZ } = event.data;
  try {
    const world = buildKolmogorovWorld(seed, mode, ops, activeChunkZ);
    const transfer = world.chunks.flatMap((chunk) => [
      chunk.heights.buffer,
      chunk.rapierHeights.buffer,
      chunk.normals.buffer,
      chunk.roadMask.buffer,
      chunk.biomeData.buffer,
    ]);
    self.postMessage({ id, chunks: world.chunks }, { transfer: transfer as Transferable[] });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
