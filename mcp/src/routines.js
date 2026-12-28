import { z } from 'zod'
import { getState } from './state.js'
import { allExercises, isCardio } from '../../frontend/src/lib/exercises.js'
import { matchesQuery, queryWords, rankByUsage } from '../../frontend/src/lib/exercise-search.js'
import { baseUnit, unitForEx } from '../../frontend/src/lib/units.js'

const id = z.string().trim().min(1).max(120)
const integer = (min, max) => z.number().int().min(min).max(max)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}, 'Use a real calendar date in YYYY-MM-DD format')
const common = {
  exercise_id: id.describe('Exact ID from search_exercises'),
  sets: integer(1, 20),
  rest_seconds: integer(0, 600).optional(),
}
const load = {
  weight: z.number().finite().min(0).max(1500).optional().describe('Planned load, or omit to use the profile’s existing working weight'),
  weight_unit: z.enum(['kg', 'lb']).optional().describe('Required when weight is supplied'),
}
const exercise = z.discriminatedUnion('mode', [
  z.object({ ...common, ...load, mode: z.literal('reps'), reps: integer(1, 200) }).strict(),
  z.object({ ...common, ...load, mode: z.literal('time'), seconds: integer(1, 1800) }).strict(),
  z.object({ ...common, mode: z.literal('cardio'), minutes: integer(1, 240),
    speed_kmh: z.number().finite().min(0).max(100).optional() }).strict(),
]).refine(e => (e.weight === undefined) === (e.weight_unit === undefined),
  'Supply weight and weight_unit together')

export const searchExercises = {
  name: 'search_exercises',
  description: 'Search the My Gym Bro catalog, including the user’s custom exercises. Use the returned IDs when proposing or creating a routine. Search terms use the names in the catalog, usually English.',
  schema: {
    query: z.string().trim().max(120).optional(),
    body_part: z.string().trim().max(60).optional(),
    equipment: z.string().trim().max(60).optional(),
    limit: integer(1, 30).default(12),
  },
  handler: ({ query, body_part, equipment, limit }) => {
    const S = getState() || {}
    const words = queryWords(query)
    const usage = Object.create(null)
    for (const r of S.routines || []) for (const e of r.ex || []) usage[e.id] = (usage[e.id] || 0) + 1
    for (const w of S.workouts || []) for (const e of w.entries || []) usage[e.id] = (usage[e.id] || 0) + 1
    const matches = allExercises(S).filter(e => matchesQuery(e, words) &&
      (!body_part || e.bp?.toLowerCase() === body_part.toLowerCase()) &&
      (!equipment || e.eq?.toLowerCase() === equipment.toLowerCase()))
    return {
      unit: baseUnit(S),
      total_matches: matches.length,
      exercises: rankByUsage(matches, usage).slice(0, limit).map(e => ({
        id: e.id, name: e.n, body_part: e.bp, target: e.tg, equipment: e.eq,
        modes: isCardio(e) ? ['cardio'] : ['reps', 'time'],
        weight_unit: unitForEx(S, e.id),
      })),
    }
  },
}

export const createRoutine = {
  name: 'create_routine',
  description: 'Save a routine only when the user explicitly asks to save or schedule it. For a recommendation, read the schedule, recent workouts and, if connected, WHOOP recovery and sleep. Use exercise IDs from search_exercises. To schedule for today, pass the user’s local calendar date. If a date is already planned, show the conflict and ask before replacing it. This never starts or logs a workout. To retry the same write, reuse its request_id and inputs.',
  schema: {
    // guid, not uuid: zod 4's uuid also checks the version digits, and models make these up.
    request_id: z.guid().describe('A new UUID for this request. Reuse it for retries of the same write.'),
    name: z.string().trim().min(1).max(80),
    exercises: z.array(exercise).min(1).max(20),
    date: date.optional().describe('Local calendar date for a one-off schedule. Omit to save to the routine list only.'),
    replace_routine_id: id.optional().describe('Use only after explicit approval to replace the current plan. Pass its routine ID or "rest" for a rest-day override.'),
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
}
