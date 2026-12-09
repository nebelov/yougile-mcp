import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerAllTools } from "./tools/index.js";
import { createServer, IncomingMessage, ServerResponse } from "node:http";

// Bind address: loopback by default; then foreign Host/Origin headers are rejected (DNS rebinding).
// Any other bind (e.g. MCP_HTTP_HOST=0.0.0.0) exposes the YouGile account, so it refuses to start
// without MCP_HTTP_TOKEN (clients send Authorization: Bearer <token>).
const BIND_HOST = process.env.MCP_HTTP_HOST || "127.0.0.1";
const HTTP_TOKEN = process.env.MCP_HTTP_TOKEN;
const LOOPBACK_BIND = ["127.0.0.1", "localhost", "::1"].includes(BIND_HOST);
const LOCAL_RE = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:(\d+))?$/;
// Port must match exactly; a header without a port is accepted only for the default port 80.
const isLocal = (v: string, port: number) => {
  const m = LOCAL_RE.exec(v);
  return !!m && (m[4] === undefined ? port === 80 : Number(m[4]) === port);
};

export async function startHttpServer(server: McpServer, port: number) {
  if (!LOOPBACK_BIND && !HTTP_TOKEN) {
    console.error(`Refusing to listen on ${BIND_HOST}: set MCP_HTTP_TOKEN or bind to 127.0.0.1.`);
    process.exit(1);
  }
  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (LOOPBACK_BIND && (!isLocal(req.headers.host || "", port) || (req.headers.origin && !isLocal(req.headers.origin, port)))) {
      res.writeHead(403);
      res.end();
      return;
    }

    // CORS
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.url === "/mcp" || req.url?.startsWith("/mcp?")) {
      if (HTTP_TOKEN && req.headers.authorization !== `Bearer ${HTTP_TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      // SDK requires a fresh transport per stateless request
      const reqServer = new McpServer({ name: "yougile-mcp", version: "1.0.0" });
      registerAllTools(reqServer);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await reqServer.connect(transport);
      try {
        await transport.handleRequest(req, res);
      } finally {
        await transport.close();
        await reqServer.close();
      }
    } else if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", tools: Object.keys((server as unknown as { _registeredTools: object })._registeredTools ?? {}).length }));
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found. Use POST /mcp for MCP protocol." }));
    }
  });

  httpServer.listen(port, BIND_HOST, () => {
    console.error(`YouGile MCP server (HTTP) running at http://${BIND_HOST}:${port}/mcp${HTTP_TOKEN ? " (token required)" : ""}`);
    console.error(`Health check: http://localhost:${port}/health`);
  });
}
