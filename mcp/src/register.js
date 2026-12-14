/* Put the eight tools on an McpServer. Shared by the two transports — stdio (index.js), where
   one process serves one profile, and HTTP (http.js), where one process serves everyone and
   each request carries its own profile — so the tool surface cannot drift between them. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS } from './tools.js'
import { refresh } from './state.js'

export const SERVER_INFO = { name: 'opengym', version: '0.2.0' }

// Read by the client at handshake and shown to the model. Short on purpose: the per-tool
// descriptions carry the detail, this only says what kind of server it is.
export const INSTRUCTIONS =
  'Read-only access to one person’s gym log in My Gym Bro (openGym): routines, the weekly ' +
  'plan, finished workouts, body-weight entries, estimated one-rep maxes and per-muscle ' +
  'training balance. Every weight is already in the profile’s own unit, which each ' +
  'result names. Nothing here can change their data.'

export function createServer() {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS })
  for (const t of TOOLS) {
    server.registerTool(
      t.name,
      {
        description: t.description,
        inputSchema: t.schema,
        // Every tool only reads. Saying so lets a client skip its "allow this action?" prompt,
        // which for a connector the person just approved would be noise on every question.
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (params) => {
        try {
          // Remote mode refreshes here rather than inside the handlers, which keeps all eight of
          // them synchronous. Local and per-request modes are a no-op here.
          await refresh()
          const result = t.handler(params || {})
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
        } catch (err) {
          const code = err.code || 'ERROR'
          return {
            isError: true,
            content: [{ type: 'text', text: `${code}: ${err.message}` }]
          }
        }
      }
    )
  }
  return server
}
