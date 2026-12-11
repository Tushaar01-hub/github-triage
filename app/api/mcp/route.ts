import { createHash, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpHandler } from "mcp-handler";
import type { z } from "zod";
import { readToolSpecs } from "../../../lib/tools";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function isAuthorized(request: Request): boolean {
  const expectedKey = process.env.MCP_API_KEY?.trim();
  if (!expectedKey) {
    // Fail closed if MCP_API_KEY is not configured.
    return false;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const providedToken = authHeader.slice("Bearer ".length).trim();
  if (!providedToken) {
    return false;
  }

  return timingSafeEqual(sha256(providedToken), sha256(expectedKey));
}

function registerReadTool<T extends Record<string, unknown>>(
  server: McpServer,
  name: string,
  spec: {
    description: string;
    inputSchema: z.ZodObject<z.ZodRawShape>;
    execute: (args: T) => Promise<unknown>;
  },
): void {
  server.registerTool(
    name,
    {
      description: spec.description,
      inputSchema: spec.inputSchema,
    },
    async (args) => {
      const result = await spec.execute(args as T);
      const isError = typeof result === "object" && result !== null && "error" in result;
      return {
        isError,
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
      };
    },
  );
}

const mcpHandler = createMcpHandler(
  (server) => {
    // Least privilege: expose ONLY the 4 read-only tools over MCP.
    // Write operations (apply_label, post_comment) are never exposed via MCP.
    registerReadTool(server, "list_issues", readToolSpecs.list_issues);
    registerReadTool(server, "get_issue_details", readToolSpecs.get_issue_details);
    registerReadTool(server, "search_issues", readToolSpecs.search_issues);
    registerReadTool(server, "list_repo_labels", readToolSpecs.list_repo_labels);
  },
  {
    serverInfo: {
      name: "github-triage-mcp",
      version: "1.0.0",
    },
  },
  {
    // basePath "/api" maps Streamable HTTP to /api/mcp (matching this route's path)
    // and disableSse keeps the handler stateless for Vercel serverless deployments.
    basePath: "/api",
    disableSse: true,
  },
);

async function handleMcpRequest(request: Request): Promise<Response> {
  if (!isAuthorized(request)) {
    return Response.json(
      { error: "Unauthorized: valid Bearer MCP_API_KEY required." },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  }

  return mcpHandler(request);
}

export const GET = handleMcpRequest;
export const POST = handleMcpRequest;
