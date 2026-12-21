/** Minimal stand-in for the backend's frontend socket + subscribe endpoint. */
import { WebSocketServer, type WebSocket } from "ws";
import { createServer, type Server } from "http";

export function fakeBackend(port = 0) {
  const frames: any[] = [];
  const sockets = new Set<WebSocket>();
  let status = "RUNNING";
  let failing = 0, hang = false;
  const http: Server = createServer((req, res) => {
    const base = String(req.headers["x-api-key"]).startsWith("dst_") ? "/dst/v1" : "/api/v1";
    if (req.method === "POST" && req.url === `${base}/todos/todo-1/subscribe`) {
      if (hang) return; // never answers: client-side timeouts must cut it
      if (failing > 0 && failing--) return res.writeHead(503).end();
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ status }));
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ server: http, handleProtocols: (p) => [...p][0] });
  wss.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("message", (d) => frames.push(JSON.parse(d.toString())));
  });
  return {
    frames,
    setStatus: (s: string) => { status = s; },
    /** Next `n` subscribes answer 503 (backend restarting). */
    failSubscribes: (n: number) => { failing = n; },
    hangSubscribes: (on = true) => { hang = on; },
    broadcast: (m: any) => sockets.forEach((s) => s.send(JSON.stringify(m))),
    dropAll: () => sockets.forEach((s) => s.terminate()),
    listen: () => new Promise<string>((r) => http.listen(port, "127.0.0.1", () => r(`http://127.0.0.1:${(http.address() as any).port}`))),
    close: () => new Promise<void>((r) => { sockets.forEach((s) => s.terminate()); wss.close(); http.closeAllConnections(); http.close(() => r()); }),
  };
}
