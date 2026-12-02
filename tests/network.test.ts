import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import WebSocket from "ws";

const root = path.resolve(import.meta.dirname, "..");
const port = 31987;
const base = `http://127.0.0.1:${port}`;
const wsUrl = `ws://127.0.0.1:${port}/ws/map-room/test-room`;

interface Client {
  ws: WebSocket;
  messages: any[];
  waitFor: (predicate: (message: any) => boolean) => Promise<any>;
}

async function waitHealth(): Promise<void> {
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
  throw new Error("Co-op test server did not start");
}

function connect(): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const messages: any[] = [];
    const waiters: Array<{ predicate: (message: any) => boolean; resolve: (message: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }> = [];
    const client: Client = {
      ws,
      messages,
      waitFor: (predicate) => new Promise((resolveMessage, rejectMessage) => {
        const existing = messages.find(predicate);
        if (existing) return resolveMessage(existing);
        const timer = setTimeout(() => rejectMessage(new Error("Timed out waiting for network message")), 4000);
        waiters.push({ predicate, resolve: resolveMessage, reject: rejectMessage, timer });
      }),
    };
    ws.on("message", (raw) => {
      const message = JSON.parse(String(raw));
      messages.push(message);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(message)) {
          clearTimeout(waiters[i].timer);
          waiters[i].resolve(message);
          waiters.splice(i, 1);
        }
      }
    });
    ws.once("open", () => resolve(client));
    ws.once("error", reject);
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGTERM");
  });
}

test("two real clients converge, deduplicate, reject malformed data, and reconnect", async () => {
  const child = spawn(path.join(root, "node_modules", ".bin", "tsx"), ["server.ts"], {
    cwd: root,
    env: { ...process.env, NODE_ENV: "production", PORT: String(port) },
    stdio: "ignore",
  });
  const clients: WebSocket[] = [];
  try {
    await waitHealth();
    const a = await connect();
    const b = await connect();
    clients.push(a.ws, b.ws);
    await a.waitFor((m) => m.type === "snapshot");
    await b.waitFor((m) => m.type === "snapshot");

    const op = {
      id: "network-road-1", t: "spline", closed: false, halfWidth: 3, snap: "free",
      points: [{ x: 0, z: 0 }, { x: 30, z: 40 }, { x: 60, z: 80 }],
    };
    a.ws.send(JSON.stringify({ type: "op", op }));
    const ack = await a.waitFor((m) => m.type === "ack" && m.opId === op.id);
    assert.equal(ack.revision, 1);
    const broadcast = await b.waitFor((m) => m.type === "op" && m.op.id === op.id);
    assert.equal(broadcast.revision, 1);

    a.ws.send(JSON.stringify({ type: "op", op }));
    const duplicateAck = await a.waitFor((m) => m.type === "ack" && m.opId === op.id && m !== ack);
    assert.equal(duplicateAck.revision, 1);

    b.ws.send(JSON.stringify({ type: "op", op: { ...op, id: "malformed-road", points: [{ x: null, z: 0 }] } }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const roomAfterBad = await (await fetch(`${base}/api/rooms/test-room`)).json();
    assert.equal(roomAfterBad.opCount, 1);
    assert.equal(roomAfterBad.revision, 1);

    a.ws.close();
    const c = await connect();
    clients.push(c.ws);
    const snapshot = await c.waitFor((m) => m.type === "snapshot");
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.ops.length, 1);
    assert.equal(snapshot.ops[0].id, op.id);
  } finally {
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.close();
    }
    await stop(child);
  }
});
