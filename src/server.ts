import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { app } from "./app.tsx";
import { phoneReady } from "./config.ts";
import { openLine } from "./engine/runner.ts";
import type { RelayMessage } from "./phone/relay.ts";
import { socketSignedByTwilio } from "./phone/twilio.ts";
import { openVerifyLine } from "./phone/verify.ts";

const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

/** Twilio connects here for the words of a live call. */
function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
  const path = request.url ?? "";
  const [, kind, id] = /^\/relay\/(call|verify)\/([\w-]+)$/.exec(path) ?? [];
  const signature = request.headers["x-twilio-signature"];
  if (!kind || !id || !phoneReady() || !socketSignedByTwilio(typeof signature === "string" ? signature : undefined, path)) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  sockets.handleUpgrade(request, socket, head, (line) => {
    const send = (message: object) => {
      if (line.readyState === line.OPEN) line.send(JSON.stringify(message));
    };
    const session = kind === "call" ? openLine(id, send) : openVerifyLine(id, send);
    if (!session) return line.close(1008);
    line.on("error", (error) => console.error(`line ${id}:`, error.message));
    line.on("message", (data) => {
      try {
        session.handle(JSON.parse(data.toString()) as RelayMessage);
      } catch (error) {
        console.error(`line ${id}: could not handle a message:`, error);
      }
    });
  });
}

export function listen(port: number, onReady: (port: number) => void): Server {
  const server = serve({ fetch: app.fetch, port }, (info) => onReady(info.port)) as Server;
  server.on("upgrade", upgrade);
  return server;
}
