// Exercises that arrive from the server instead of with the app. See registerCatalogue in
// exercises.js for why; this half is where they come from and where they are kept.
import { registerCatalogue } from './exercises.js'
import { api } from './api.js'

const KEY = 'gym_catalogue'

/** Before the first render: what the server sent last time, so a gym without signal has it too. */
export function restoreCatalogue() {
  try { return registerCatalogue(JSON.parse(localStorage.getItem(KEY))) } catch { return false }
}

/** Ask again. True when something new came in. Offline or an older server: keep what there is. */
export async function refreshCatalogue() {
  try {
    const { exercises } = await api('/api/exercises')
    if (!Array.isArray(exercises)) return false
    const changed = registerCatalogue(exercises)
    localStorage.setItem(KEY, JSON.stringify(exercises))
    return changed
  } catch { return false }
}
