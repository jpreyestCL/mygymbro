#!/usr/bin/env node
/* openGym MCP server — stdio transport. The LLM client (Claude Desktop, Cursor, …) spawns
   this process locally, talks JSON-RPC over stdin/stdout, tears it down when the session ends.
   No extra container, no new outbound network — your data stays in a folder you control.

   The same tools are also served over HTTP by the api at /api/mcp, behind OAuth, for Claude and
   ChatGPT connectors — see http.js. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createServer } from './register.js'
import { init, getUser, source, REMOTE } from './state.js'

const server = createServer()

// Fail fast on bad config so a misnamed OPENGYM_DATA doesn't silently answer every call with
// the no-state sentinel. Every tool is registered regardless, so the LLM sees the full list at
// handshake even when state didn't resolve.
try {
  await init()
  const u = getUser()
  console.error(`[opengym-mcp] serving profile ${u.name} (${u.id}) from ${REMOTE ? 'remote ' : ''}${source()}`)
} catch (e) {
  console.error(`[opengym-mcp] ${e.message}`)
  // Don't exit — keep the tool listings up so the user sees a useful error after fixing their
  // env and restarting.
}

const transport = new StdioServerTransport()
await server.connect(transport)
// Process stays alive serving JSON-RPC over stdio until the LLM client disconnects.
