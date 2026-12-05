import { DurableObject } from "cloudflare:workers";
import type { MapOp, MapTopology, NetMessage } from "../src/types/protocol";
import { isValidNetMessage } from "../src/types/validation";

const MAX_PLAYERS = 8;
const MAX_OPS = 4096;
const MAX_SEEN = 8192;
const MAX_MESSAGE_BYTES = 262_144;

interface PeerAttachment {
  id: string;
  p: [number, number, number];
  ry: number;
  windowStart: number;
  messageCount: number;
  violations: number;
}

export interface WorldWorkerEnv {
  MAP_ROOM: DurableObjectNamespace<MapRoomDO>;
  ASSETS: Fetcher;
}

export class MapRoomDO extends DurableObject<WorldWorkerEnv> {
  private seed = "K7M9P2QR";
  private mode: MapTopology = "island";
  private ops: MapOp[] = [];
  private revision = 0;
  private seenOpIds = new Set<string>();

  constructor(ctx: DurableObjectState, env: WorldWorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get<{
        seed: string;
        mode: MapTopology;
        ops: MapOp[];
        revision: number;
        seen: string[];
      }>("room_state");
      if (saved) {
        this.seed = saved.seed;
        this.mode = saved.mode;
        this.ops = saved.ops;
        this.revision = saved.revision;
        this.seenOpIds = new Set(saved.seen);
      }
    });
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put("room_state", {
      seed: this.seed,
      mode: this.mode,
      ops: this.ops,
      revision: this.revision,
      seen: Array.from(this.seenOpIds),
    });
  }

  private rememberOp(id: string): void {
    this.seenOpIds.delete(id);
    this.seenOpIds.add(id);
    while (this.seenOpIds.size > MAX_SEEN) {
      const oldest = this.seenOpIds.values().next().value;
      if (typeof oldest !== "string") break;
      this.seenOpIds.delete(oldest);
    }
  }

  private broadcast(msg: NetMessage, excludeWs?: WebSocket): void {
    const payload = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws !== excludeWs) {
        try {
          ws.send(payload);
        } catch {
          // Closed socket will be cleaned up on close/error
        }
      }
    }
  }

  private listPeers(): Array<{ id: string; p: [number, number, number]; ry: number }> {
    const peers: Array<{ id: string; p: [number, number, number]; ry: number }> = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as PeerAttachment | null;
      if (att) peers.push({ id: att.id, p: att.p, ry: att.ry });
    }
    return peers;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const sockets = this.ctx.getWebSockets();
      if (sockets.length >= MAX_PLAYERS) {
        return new Response("ROOM_FULL_MAX_8", { status: 429 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const randomBytes = new Uint8Array(4);
      crypto.getRandomValues(randomBytes);
      const peerId = Array.from(randomBytes, (b) => b.toString(16).padStart(2, "0")).join("");
      const attachment: PeerAttachment = {
        id: peerId,
        p: [0, 6, 0],
        ry: 0,
        windowStart: Date.now(),
        messageCount: 0,
        violations: 0,
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(attachment);

      const snapshot: NetMessage = {
        type: "snapshot",
        selfId: peerId,
        seed: this.seed,
        mode: this.mode,
        revision: this.revision,
        ops: this.ops,
        peers: this.listPeers(),
      };
      server.send(JSON.stringify(snapshot));
      this.broadcast({ type: "peer-join", id: peerId, p: attachment.p, ry: attachment.ry }, server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/state") {
      return Response.json({
        seed: this.seed,
        mode: this.mode,
        revision: this.revision,
        opCount: this.ops.length,
        peerCount: this.ctx.getWebSockets().length,
        maxPlayers: MAX_PLAYERS,
      });
    }

    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as PeerAttachment | null;
    if (!att) {
      ws.close(4003, "MISSING_SESSION");
      return;
    }

    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    if (text.length > MAX_MESSAGE_BYTES) {
      ws.close(4009, "MESSAGE_TOO_LARGE");
      return;
    }

    const now = Date.now();
    if (now - att.windowStart > 10_000) {
      att.windowStart = now;
      att.messageCount = 0;
    }
    att.messageCount += 1;
    if (att.messageCount > 600) {
      ws.close(4029, "RATE_LIMIT");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      att.violations += 1;
      ws.serializeAttachment(att);
      if (att.violations >= 5) ws.close(4003, "MALFORMED_MESSAGES");
      return;
    }
    if (!isValidNetMessage(parsed)) {
      att.violations += 1;
      ws.serializeAttachment(att);
      if (att.violations >= 5) ws.close(4003, "MALFORMED_MESSAGES");
      return;
    }

    if (parsed.type === "pose") {
      att.p = parsed.p;
      att.ry = parsed.ry;
      ws.serializeAttachment(att);
      this.broadcast({ type: "pose", id: att.id, p: att.p, ry: att.ry }, ws);
      return;
    }

    if (parsed.type !== "op") {
      ws.serializeAttachment(att);
      return;
    }

    ws.serializeAttachment(att);
    const op = parsed.op;
    if (this.seenOpIds.has(op.id)) {
      ws.send(JSON.stringify({ type: "ack", opId: op.id, revision: this.revision } satisfies NetMessage));
      return;
    }
    this.rememberOp(op.id);

    if (op.t === "reset") {
      this.seed = op.seed;
      this.mode = op.mode;
      this.ops = [];
      this.seenOpIds.clear();
      this.rememberOp(op.id);
    } else if (op.t === "undo") {
      this.ops = this.ops.filter((existing) => existing.id !== op.targetOpId);
    } else {
      if (op.t === "road" && this.ops.length > 0) {
        const last = this.ops[this.ops.length - 1]!;
        if (last.t === "road" && last.i === op.i) this.ops[this.ops.length - 1] = op;
        else this.ops.push(op);
      } else {
        this.ops.push(op);
      }
      if (this.ops.length > MAX_OPS) {
        const removed = this.ops.shift();
        if (removed) this.seenOpIds.delete(removed.id);
      }
    }

    this.revision += 1;
    await this.persist();
    ws.send(JSON.stringify({ type: "ack", opId: op.id, revision: this.revision } satisfies NetMessage));
    this.broadcast({ type: "op", op, revision: this.revision }, ws);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as PeerAttachment | null;
    if (att) {
      this.broadcast({ type: "peer-leave", id: att.id }, ws);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as PeerAttachment | null;
    if (att) {
      this.broadcast({ type: "peer-leave", id: att.id }, ws);
    }
  }
}
