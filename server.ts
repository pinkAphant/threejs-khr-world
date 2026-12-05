import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import type { MapOp, MapTopology, NetMessage } from "./src/types/protocol";
import { isValidNetMessage } from "./src/types/validation";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === "production";
const MAX_PLAYERS = 8;
const MAX_OPS = 4096;
const MAX_SEEN = 8192;
const MAX_MESSAGE_BYTES = 262_144;

interface PeerSession {
  id: string;
  ws: WebSocket;
  p: [number, number, number];
  ry: number;
  windowStart: number;
  messageCount: number;
  violations: number;
}

interface RoomState {
  seed: string;
  mode: MapTopology;
  ops: MapOp[];
  revision: number;
  seenOpIds: Set<string>;
  peers: Map<string, PeerSession>;
}

const rooms = new Map<string, RoomState>();

function getOrCreateRoom(roomId: string): RoomState {
  let room = rooms.get(roomId);
  if (!room) {
    room = { seed: "K7M9P2QR", mode: "island", ops: [], revision: 0, seenOpIds: new Set(), peers: new Map() };
    rooms.set(roomId, room);
  }
  return room;
}

function rememberOp(room: RoomState, id: string) {
  room.seenOpIds.delete(id);
  room.seenOpIds.add(id);
  while (room.seenOpIds.size > MAX_SEEN) {
    const oldest = room.seenOpIds.values().next().value;
    if (typeof oldest !== "string") break;
    room.seenOpIds.delete(oldest);
  }
}

function broadcastRoom(room: RoomState, msg: NetMessage, excludeId?: string) {
  const payload = JSON.stringify(msg);
  for (const peer of room.peers.values()) {
    if (peer.id !== excludeId && peer.ws.readyState === WebSocket.OPEN) peer.ws.send(payload);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "256kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", rooms: rooms.size });
  });

  app.get("/api/rooms/:room", (req, res) => {
    const room = getOrCreateRoom(req.params.room);
    res.json({
      room: req.params.room,
      seed: room.seed,
      mode: room.mode,
      revision: room.revision,
      opCount: room.ops.length,
      peerCount: room.peers.size,
      maxPlayers: MAX_PLAYERS,
    });
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  httpServer.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    const match = url.pathname.match(/^\/(?:ws|parties)\/map-room\/([a-zA-Z0-9_-]+)$/);
    if (!match) return;
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, match[1]));
  });

  wss.on("connection", (ws: WebSocket, roomId: string) => {
    const room = getOrCreateRoom(roomId);
    if (room.peers.size >= MAX_PLAYERS) {
      ws.close(4008, "ROOM_FULL_MAX_8");
      return;
    }

    const peerId = crypto.randomBytes(4).toString("hex");
    const now = Date.now();
    const session: PeerSession = {
      id: peerId, ws, p: [0, 6, 0], ry: 0,
      windowStart: now, messageCount: 0, violations: 0,
    };
    room.peers.set(peerId, session);

    const snapshot: NetMessage = {
      type: "snapshot",
      selfId: peerId,
      seed: room.seed,
      mode: room.mode,
      revision: room.revision,
      ops: room.ops,
      peers: Array.from(room.peers.values()).map((p) => ({ id: p.id, p: p.p, ry: p.ry })),
    };
    ws.send(JSON.stringify(snapshot));
    broadcastRoom(room, { type: "peer-join", id: peerId, p: session.p, ry: session.ry }, peerId);

    ws.on("message", (raw) => {
      const size = typeof raw === "string" ? Buffer.byteLength(raw) : raw instanceof Buffer ? raw.byteLength : MAX_MESSAGE_BYTES + 1;
      if (size > MAX_MESSAGE_BYTES) {
        ws.close(4009, "MESSAGE_TOO_LARGE");
        return;
      }
      const timestamp = Date.now();
      if (timestamp - session.windowStart > 10_000) {
        session.windowStart = timestamp;
        session.messageCount = 0;
      }
      session.messageCount++;
      if (session.messageCount > 600) {
        ws.close(4029, "RATE_LIMIT");
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        session.violations++;
        if (session.violations >= 5) ws.close(4003, "MALFORMED_MESSAGES");
        return;
      }
      if (!isValidNetMessage(parsed)) {
        session.violations++;
        if (session.violations >= 5) ws.close(4003, "MALFORMED_MESSAGES");
        return;
      }
      const msg = parsed;

      if (msg.type === "pose") {
        session.p = msg.p;
        session.ry = msg.ry;
        broadcastRoom(room, { type: "pose", id: peerId, p: session.p, ry: session.ry }, peerId);
        return;
      }
      if (msg.type !== "op") return;
      const op = msg.op;

      if (room.seenOpIds.has(op.id)) {
        const ack: NetMessage = { type: "ack", opId: op.id, revision: room.revision };
        ws.send(JSON.stringify(ack));
        return;
      }
      rememberOp(room, op.id);

      if (op.t === "reset") {
        room.seed = op.seed;
        room.mode = op.mode;
        room.ops = [];
        room.seenOpIds.clear();
        rememberOp(room, op.id);
      } else if (op.t === "undo") {
        room.ops = room.ops.filter((existing) => existing.id !== op.targetOpId);
      } else {
        if (op.t === "road" && room.ops.length > 0) {
          const last = room.ops[room.ops.length - 1];
          if (last.t === "road" && last.i === op.i) room.ops[room.ops.length - 1] = op;
          else room.ops.push(op);
        } else {
          room.ops.push(op);
        }
        if (room.ops.length > MAX_OPS) {
          const removed = room.ops.shift();
          if (removed) room.seenOpIds.delete(removed.id);
        }
      }

      room.revision++;
      const ack: NetMessage = { type: "ack", opId: op.id, revision: room.revision };
      ws.send(JSON.stringify(ack));
      broadcastRoom(room, { type: "op", op, revision: room.revision }, peerId);
    });

    ws.on("close", () => {
      room.peers.delete(peerId);
      broadcastRoom(room, { type: "peer-leave", id: peerId });
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*all", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`[khr3-world] Server + Co-op MapRoom listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
