import { createHash, randomUUID } from 'node:crypto'
import { allExercises, isCardio } from '../../frontend/src/lib/exercises.js'
import { effectiveRoutine } from '../../frontend/src/lib/history.js'
import { baseUnit, convert } from '../../frontend/src/lib/units.js'
import { applyRoutineSync } from '../../frontend/src/lib/routine-sync.js'

function fail(code, message) {
  throw Object.assign(new Error(message), { code })
}

// Reconcile an older device with the current versions of the affected entries.
// Sending the current versions also honors edits and deletions made since creation.
export function mergeRoutineWrites(incoming, current) {
  const writes = current?._mcpRoutineWrites || []
  const seen = incoming._mcpRoutineRevision
  const revision = Number.isSafeInteger(seen) && seen >= 0 && seen <= writes.length ? seen : 0
  delete incoming._mcpRoutineWrites
  delete incoming._mcpRoutineRevision
  if (!writes.length) return null
  incoming._mcpRoutineRevision = revision
  incoming._mcpRoutineWrites = writes
  if (revision === writes.length) return null

  const routines = new Map()
  const days = new Map()
  for (const { id, date, revision: version } of writes.slice(revision)) {
    routines.set(id, { id, revision: version, value: current.routines?.find(r => r.id === id) || null })
    if (date) {
      const value = current.dayPlan?.[date] ?? null
      days.set(date, { date, revision: version, value })
      // The next routine for this date may have been assigned manually after the
      // MCP creation. Include it so the incoming state cannot leave a dangling ID.
      const assigned = current.routines?.find(r => r.id === value)
      if (assigned) routines.set(assigned.id, { id: assigned.id, revision: version, value: assigned })
    }
  }
  const patch = { revision: writes.length, routines: [...routines.values()], days: [...days.values()] }
  applyRoutineSync(incoming, patch)
  incoming._ts = Math.max(Date.now(), Number(current._ts) || 0, Number(incoming._ts) || 0) + 1
  return patch
}

export function createMcpRoutine(state, args, clientId, origin) {
  const writes = state._mcpRoutineWrites || []
  const { request_id, date, replace_routine_id, exercises, name } = args
  const signature = createHash('sha256').update(JSON.stringify(args)).digest('hex')
  const existing = writes.find(w => w.clientId === clientId && w.requestId === request_id)

  const response = (routine, scheduledDate) => ({
    routine_id: routine.id,
    name: routine.name,
    exercise_count: routine.ex.length,
    scheduled_date: scheduledDate && state.dayPlan?.[scheduledDate] === routine.id ? scheduledDate : null,
    routine_url: origin + '/#/plan/r/' + routine.id,
    workout_url: origin + '/#/workout',
  })

  if (existing) {
    if (existing.signature !== signature) fail('REQUEST_ID_REUSED', 'Use a new request_id for a different routine.')
    const routine = state.routines?.find(r => r.id === existing.id)
    if (!routine) fail('ROUTINE_REMOVED', 'This request already created a routine that has since been deleted.')
    return { created: false, result: response(routine, existing.date) }
  }

  if (!date && replace_routine_id) fail('DATE_REQUIRED', 'Replacing a routine requires a schedule date.')
  const routines = state.routines || []
  const dayPlan = state.dayPlan || {}
  if (date) {
    const planned = effectiveRoutine({ routines, dayPlan, week: state.week || {} }, date)
    const current = dayPlan[date] === 'rest' ? 'rest' : planned?.id
    if (current !== replace_routine_id) {
      const label = planned?.name || (current === 'rest' ? 'a rest-day override' : 'no routine')
      fail('PLAN_CONFLICT', `This date has ${label}. Current plan ID: ${current ?? 'none'}. Ask before replacing it and use the current ID in replace_routine_id after the user agrees.`)
    }
  }

  const catalog = new Map(allExercises(state).map(ex => [ex.id, ex]))
  const seen = new Set()
  const ex = exercises.map(({ exercise_id: id, mode, sets, reps, seconds, minutes, speed_kmh, weight, weight_unit, rest_seconds }) => {
    const definition = catalog.get(id)
    if (!definition) fail('UNKNOWN_EXERCISE', `Unknown exercise ${id}. Use search_exercises to find its ID.`)
    if (seen.has(id)) fail('DUPLICATE_EXERCISE', `Exercise ${id} can appear only once per routine.`)
    seen.add(id)
    if (isCardio(definition) !== (mode === 'cardio')) fail('INVALID_MODE', `Exercise ${definition.n} requires ${isCardio(definition) ? 'cardio' : 'reps or time'} mode.`)
    const load = weight === undefined ? {} : { weight: convert(weight, weight_unit, baseUnit(state)) }
    const target = mode === 'cardio' ? { min: minutes, speed: speed_kmh ?? 0 }
      : mode === 'time' ? { sec: seconds, ...load } : { reps, ...load }
    return { id, mode, sets, ...target, ...(rest_seconds === undefined ? {} : { restSec: rest_seconds }) }
  })

  const routine = { id: randomUUID(), name, emoji: 'figureStrength', prog: 'off', prescribed: true, ex }
  const revision = writes.length + 1
  state.routines = [...routines, routine]
  if (date) state.dayPlan = { ...dayPlan, [date]: routine.id }
  state._mcpRoutineRevision = revision
  state._mcpRoutineWrites = [...writes, { id: routine.id, date, revision, requestId: request_id, clientId, signature }]
  state._ts = Math.max(Date.now(), Number(state._ts) || 0) + 1
  return { created: true, result: response(routine, date) }
}
