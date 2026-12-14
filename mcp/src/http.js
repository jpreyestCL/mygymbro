/* openGym MCP server — Streamable HTTP transport, for Claude and ChatGPT connectors.
 *
 * Mounted by the api at /api/mcp, behind the OAuth token check in api/server.js. By the time a
 * request reaches handleMcpRequest the caller is known: the api has verified the bearer token,
 * resolved whose profile it was issued for and read that profile's state. This module only
 * speaks MCP.
 *
 * Stateless on purpose: a fresh server and transport per request, no MCP session id, JSON
 * responses rather than an SSE stream. Reads use the request snapshot. A routine write is
 * delegated to the API, which checks permission and saves against the latest profile.
 *
 * Web-standard Request/Response in and out, so the api can stay framework-free and this file
 * has no idea it is behind Node's http module.
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createServer } from './register.js'
import { withProfile } from './state.js'
export { createMcpRoutine, mergeRoutineWrites } from './routine-writes.js'

/**
 * Answer one MCP request for one profile.
 *
 * @param {Request} request   the HTTP request, body unread
 * @param {{ user: { id: string, name?: string, created?: string|null }, state: object|null }} profile
 * @returns {Promise<Response>}
 */
export async function handleMcpRequest(request, profile) {
  const server = createServer({ saveRoutine: profile.saveRoutine })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,   // stateless: see the header comment
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    // The tool handlers run inside this call, so they read this request's profile and no one
    // else's — see withProfile in state.js.
    return await withProfile(profile, () => transport.handleRequest(request))
  } finally {
    // Closing after the response is built: with JSON responses the body is already complete.
    transport.close().catch(() => {})
    server.close().catch(() => {})
  }
}
