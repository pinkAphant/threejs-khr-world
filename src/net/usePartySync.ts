import { useEffect, useRef } from "react";
import type { MapOp, NetMessage } from "../types/protocol";
import { isValidNetMessage } from "../types/validation";
import { clearAllPeers, removePeer, upsertPeer, useEditorStore } from "../ecs/world";

const COOP_ENABLED = import.meta.env.VITE_COOP === "1";

export interface PartySyncHandle {
  sendPose: (p: [number, number, number], ry: number) => void;
}

export function usePartySync(roomId = "kolmogorov-main") {
  const wsRef = useRef<WebSocket | null>(null);
  const selfIdRef = useRef<string>("");
  const pendingOpsRef = useRef<MapOp[]>([]);
  const revisionRef = useRef(0);

  const setNetSendOp = useEditorStore((s) => s.setNetSendOp);
  const setPeerCount = useEditorStore((s) => s.setPeerCount);
  const setWsConnected = useEditorStore((s) => s.setWsConnected);
  const applySnapshot = useEditorStore((s) => s.applySnapshot);
  const pushOp = useEditorStore((s) => s.pushOp);

  useEffect(() => {
    if (!COOP_ENABLED) {
      setNetSendOp(() => undefined);
      setWsConnected(false);
      return () => setNetSendOp(null);
    }
    let disposed = false;
    let reconnectTimer: number | null = null;
    let snapshotReceived = false;
    const activePeers = new Set<string>();

    const sendPending = () => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || !snapshotReceived) return;
      for (const op of pendingOpsRef.current) {
        ws.send(JSON.stringify({ type: "op", op } satisfies NetMessage));
      }
    };

    const sendOp = (op: MapOp) => {
      if (!pendingOpsRef.current.some((pending) => pending.id === op.id)) {
        pendingOpsRef.current.push(op);
      }
      sendPending();
    };
    setNetSendOp(sendOp);

    const scheduleReconnect = (delay = 2500) => {
      if (disposed || reconnectTimer !== null) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void probeAndConnect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      snapshotReceived = false;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${protocol}//${window.location.host}/ws/map-room/${encodeURIComponent(roomId)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (disposed) return;
        // No operation is flushed until the authoritative snapshot has arrived.
      });

      ws.addEventListener("message", (ev) => {
        if (typeof ev.data !== "string" || ev.data.length > 262_144) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!isValidNetMessage(parsed)) return;
        const msg = parsed;

        if (msg.type === "snapshot") {
          selfIdRef.current = msg.selfId;
          revisionRef.current = msg.revision;
          const snapshotIds = new Set(msg.ops.map((op) => op.id));
          applySnapshot(msg.seed, msg.mode, msg.ops);
          pendingOpsRef.current = pendingOpsRef.current.filter((op) => !snapshotIds.has(op.id));
          for (const op of pendingOpsRef.current) pushOp(op, true);
          snapshotReceived = true;
          setWsConnected(true);
          sendPending();

          clearAllPeers();
          activePeers.clear();
          for (const peer of msg.peers) {
            activePeers.add(peer.id);
            if (peer.id !== msg.selfId) upsertPeer(peer.id, peer.p, peer.ry);
          }
          setPeerCount(Math.max(1, activePeers.size));
        } else if (msg.type === "ack") {
          revisionRef.current = Math.max(revisionRef.current, msg.revision);
          pendingOpsRef.current = pendingOpsRef.current.filter((op) => op.id !== msg.opId);
        } else if (msg.type === "peer-join") {
          activePeers.add(msg.id);
          if (msg.id !== selfIdRef.current) upsertPeer(msg.id, msg.p, msg.ry);
          setPeerCount(Math.max(1, activePeers.size));
        } else if (msg.type === "peer-leave") {
          activePeers.delete(msg.id);
          removePeer(msg.id);
          setPeerCount(Math.max(1, activePeers.size));
        } else if (msg.type === "pose") {
          if (msg.id !== selfIdRef.current) upsertPeer(msg.id, msg.p, msg.ry);
        } else if (msg.type === "op") {
          if (msg.revision !== undefined) {
            if (msg.revision <= revisionRef.current) return;
            revisionRef.current = msg.revision;
          }
          pushOp(msg.op, true);
        }
      });

      ws.addEventListener("close", () => {
        if (disposed) return;
        snapshotReceived = false;
        setWsConnected(false);
        scheduleReconnect();
      });
    };

    const probeAndConnect = async () => {
      if (disposed) return;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 1400);
      try {
        const response = await fetch("/api/health", {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok || !contentType.includes("application/json")) {
          scheduleReconnect(30_000);
          return;
        }
        const health: unknown = await response.json();
        if (!health || typeof health !== "object" || !("status" in health) || health.status !== "ok") {
          scheduleReconnect(30_000);
          return;
        }
        connect();
      } catch {
        scheduleReconnect(30_000);
      } finally {
        window.clearTimeout(timeout);
      }
    };

    void probeAndConnect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      setNetSendOp(null);
      setWsConnected(false);
      clearAllPeers();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [roomId, applySnapshot, pushOp, setNetSendOp, setPeerCount, setWsConnected]);

  const handleRef = useRef<PartySyncHandle>({
    sendPose: (p, ry) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const msg: NetMessage = { type: "pose", id: selfIdRef.current, p, ry };
        ws.send(JSON.stringify(msg));
      }
    },
  });

  return handleRef;
}
