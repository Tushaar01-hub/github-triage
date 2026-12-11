import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { config as loadEnv } from "dotenv";

// Load .env.local first (matching Next.js precedence), then fall back to .env.
loadEnv({ path: ".env.local" });
loadEnv();

function resolveRepo(): { owner: string; repo: string; slug: string } {
  const slug = (process.argv[2]?.trim() || process.env.DEFAULT_REPO?.trim() || "");
  if (!slug) {
    throw new Error(
      "Missing target repository. Run: npm run mcp:check -- owner/repo (or set DEFAULT_REPO in .env.local).",
    );
  }
  const match = /^([^/\s]+)\/([^/\s]+)$/.exec(slug);
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Invalid repository format "${slug}". Expected "owner/repo".`);
  }
  return { owner: match[1], repo: match[2], slug };
}

async function main(): Promise<void> {
  const mcpUrl = process.env.MCP_SERVER_URL?.trim() || "http://localhost:3000/api/mcp";
  const apiKey = process.env.MCP_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("MCP_API_KEY is not set. Add MCP_API_KEY to .env.local or .env.");
  }

  const { owner, repo, slug } = resolveRepo();

  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    },
  });

  const client = new Client({ name: "mcp-check-client", version: "1.0.0" });
  // Cast aligns @modelcontextprotocol/sdk's transport with exactOptionalPropertyTypes: true.
  await client.connect(transport as Parameters<Client["connect"]>[0]);

  try {
    console.log(`Connected to MCP server at ${mcpUrl}`);

    const { tools } = await client.listTools();
    console.log(`\n=== MCP Tools (${tools.length}) ===`);
    for (const toolItem of tools) {
      console.log(`- ${toolItem.name}: ${toolItem.description ?? "(no description)"}`);
    }

    console.log(`\n=== Calling list_repo_labels for ${slug} ===`);
    const callResult = await client.callTool({
      name: "list_repo_labels",
      arguments: { owner, repo },
    });

    console.log(JSON.stringify(callResult, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n[Error] ${message}`);
  process.exitCode = 1;
});
