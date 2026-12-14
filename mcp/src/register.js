/* Read tools are shared by both transports. Routine creation needs the hosted API. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS } from './tools.js'
import { WHOOP_TOOLS } from './whoop.js'
import { createRoutine, searchExercises } from './routines.js'
import { refresh } from './state.js'

export const SERVER_INFO = { name: 'opengym', version: '0.4.0' }

// Read by the client at handshake and shown to the model. Short on purpose: the per-tool
// descriptions carry the detail, this only says what kind of server it is.
export const INSTRUCTIONS =
  'Read access to one person’s gym log in My Gym Bro (openGym): routines, the weekly ' +
  'plan, finished workouts, body-weight entries, estimated one-rep maxes and per-muscle ' +
  'training balance. Every weight is already in the profile’s own unit, which each ' +
  'result names. When they have connected WHOOP, the whoop_* tools add recovery, HRV, sleep ' +
  'and strain, and training_vs_recovery lines both up by day.'

export function createServer({ saveRoutine } = {}) {
  const instructions = INSTRUCTIONS + (saveRoutine
    ? ' Routine creation requires a separate permission in My Gym Bro. Use it only when the user asks to save a routine.'
    : ' This connection is read-only.')
  const server = new McpServer(SERVER_INFO, { instructions })
  const tools = [...TOOLS, ...WHOOP_TOOLS, searchExercises]
  if (saveRoutine) tools.push({ ...createRoutine, handler: saveRoutine })
  for (const t of tools) {
    server.registerTool(
      t.name,
      {
        description: t.description,
        inputSchema: t.schema,
        annotations: t.annotations || {
          readOnlyHint: true, destructiveHint: false, idempotentHint: true,
          openWorldHint: t.name.startsWith('whoop_') || t.name === 'training_vs_recovery',
        },
      },
      async (params) => {
        try {
          // Remote mode refreshes here rather than inside the handlers, which keeps the gym-log
          // ones synchronous. Local and per-request modes are a no-op here. The WHOOP handlers
          // are async (they call WHOOP), so the result is awaited either way.
          await refresh()
          const result = await t.handler(params || {})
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
