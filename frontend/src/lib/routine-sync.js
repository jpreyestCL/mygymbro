// Apply only the routine and date changes the device has not yet seen. Other local
// changes, including an active workout, stay in the local profile.
export function applyRoutineSync(state, patch) {
  if (!patch || (state._mcpRoutineRevision || 0) >= patch.revision) return false
  const known = Number.isSafeInteger(state._mcpRoutineRevision) ? state._mcpRoutineRevision : 0
  state.routines ||= []
  state.dayPlan ||= {}
  for (const { id, value, revision } of patch.routines) {
    if (revision <= known) continue
    const index = state.routines.findIndex(r => r.id === id)
    if (index < 0 && value) state.routines.push(value)
    else if (index >= 0 && value) state.routines[index] = value
    else if (index >= 0) state.routines.splice(index, 1)
  }
  for (const { date, value, revision } of patch.days) {
    if (revision <= known) continue
    if (value != null) state.dayPlan[date] = value
    else delete state.dayPlan[date]
  }
  state._mcpRoutineRevision = patch.revision
  return true
}
