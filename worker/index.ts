import { MapRoomDO, type WorldWorkerEnv } from "./MapRoomDO";

export { MapRoomDO };

function sanitizeRoomId(raw: string): string {
  const clean = raw.trim().replace(/[^a-zA-Z0-9_-]/g, "-");
  return clean.slice(0, 64) || "kolmogorov-main";
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: WorldWorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return withCors(new Response(null, { status: 204 }));
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return withCors(Response.json({ status: "ok" }));
    }

    const roomApiMatch = url.pathname.match(/^\/api\/rooms\/([a-zA-Z0-9_-]+)$/);
    if (roomApiMatch && request.method === "GET") {
      const roomId = sanitizeRoomId(roomApiMatch[1]!);
      const stub = env.MAP_ROOM.get(env.MAP_ROOM.idFromName(roomId));
      const stateRes = await stub.fetch("https://map-room.internal/state");
      const data = (await stateRes.json()) as Record<string, unknown>;
      return withCors(Response.json({ room: roomId, ...data }));
    }

    const wsMatch = url.pathname.match(/^\/(?:ws|parties)\/map-room\/([a-zA-Z0-9_-]+)$/);
    if (wsMatch) {
      const roomId = sanitizeRoomId(wsMatch[1]!);
      const stub = env.MAP_ROOM.get(env.MAP_ROOM.idFromName(roomId));
      return stub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
