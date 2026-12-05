import { useEffect, useRef, useState } from 'react';
import { buildKolmogorovWorld } from '../core/kolmogorov';
import type { MapOp, MapTopology } from '../types/protocol';

type BuiltWorld = ReturnType<typeof buildKolmogorovWorld>;
interface Cache {
  seed: string;
  mode: MapTopology;
  ops: readonly MapOp[];
  activeChunkZ: number;
  built: BuiltWorld;
}

export function useKolmogorovWorld(
  seed: string,
  mode: MapTopology,
  ops: readonly MapOp[],
  activeChunkZ: number,
): BuiltWorld {
  const cacheRef = useRef<Cache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = {
      seed,
      mode,
      ops,
      activeChunkZ,
      built: buildKolmogorovWorld(seed, mode, ops, activeChunkZ),
    };
  }
  const [built, setBuilt] = useState(cacheRef.current.built);
  const requestRef = useRef(0);

  useEffect(() => {
    const cache = cacheRef.current!;
    if (cache.seed === seed && cache.mode === mode && cache.ops === ops && cache.activeChunkZ === activeChunkZ) return;
    const previous = cache.seed === seed && cache.mode === mode && cache.ops === ops ? cache.built : undefined;
    const request = ++requestRef.current;

    if (mode !== 'highway') {
      const next = buildKolmogorovWorld(seed, mode, ops, activeChunkZ);
      cacheRef.current = { seed, mode, ops, activeChunkZ, built: next };
      setBuilt(next);
      return;
    }

    const deferred = buildKolmogorovWorld(seed, mode, ops, activeChunkZ, undefined, previous, true);
    const optimistic = { ...deferred, chunks: previous?.chunks ?? [] };
    cacheRef.current = { seed, mode, ops, activeChunkZ, built: optimistic };
    setBuilt(optimistic);

    const worker = new Worker(new URL('../core/chunkWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<{ id: number; chunks?: BuiltWorld['chunks']; error?: string }>) => {
      if (event.data.id !== requestRef.current) return;
      if (event.data.error || !event.data.chunks) {
        const fallback = buildKolmogorovWorld(seed, mode, ops, activeChunkZ, undefined, previous);
        cacheRef.current = { seed, mode, ops, activeChunkZ, built: fallback };
        setBuilt(fallback);
        return;
      }
      const current = cacheRef.current!;
      const previousByKey = new Map(current.built.chunks.map((chunk) => [chunk.key, chunk]));
      const next = {
        ...current.built,
        chunks: event.data.chunks.map((chunk) => previousByKey.get(chunk.key) ?? chunk),
      };
      cacheRef.current = { seed, mode, ops, activeChunkZ, built: next };
      setBuilt(next);
    };
    worker.onerror = () => {
      if (requestRef.current !== request) return;
      const fallback = buildKolmogorovWorld(seed, mode, ops, activeChunkZ, undefined, previous);
      cacheRef.current = { seed, mode, ops, activeChunkZ, built: fallback };
      setBuilt(fallback);
    };
    worker.postMessage({ id: request, seed, mode, ops, activeChunkZ });
    return () => worker.terminate();
  }, [seed, mode, ops, activeChunkZ]);

  return built;
}
