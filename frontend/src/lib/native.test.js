import { afterEach, describe, expect, it, vi } from 'vitest'

// Two ways this file has silently switched every native feature off, pinned here because a
// browser can reproduce neither:
//
// 1. Reading Capacitor.Plugins[name] without ever calling registerPlugin(): that map is filled
//    BY registerPlugin, so it was always empty and Health looked "unavailable".
// 2. Resolving a promise with a plugin proxy. The proxy answers every property with a callable,
//    `then` included, so `await`ing it adopts it as a thenable and hangs forever.
//
// The fake proxy below reproduces (2) faithfully: like the real one, it has a `then`.

const fakeProxy = impl => new Proxy({}, {
  get: (_, prop) => prop in impl ? impl[prop] : (() => new Promise(() => {})),
})

const load = async ({ mobile = true, headers = ['Health', 'RestTimer'], impl = {} } = {}) => {
  vi.resetModules()
  vi.doMock('./mobile.js', () => ({ MOBILE: mobile }))
  const registerPlugin = vi.fn(() => fakeProxy(impl))
  vi.doMock('@capacitor/core', () => ({ registerPlugin }))
  globalThis.Capacitor = { PluginHeaders: headers.map(name => ({ name, methods: [] })) }
  return { mod: await import('./native.js'), registerPlugin }
}

afterEach(() => { delete globalThis.Capacitor; vi.doUnmock('@capacitor/core'); vi.resetModules() })

// A hang shows up as a test timeout; this turns it into a readable failure.
const settle = (p, ms = 200) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('hung: thenable adopted')), ms))])

describe('native bridge', () => {
  it('registers the plugin and reaches it without hanging on the thenable proxy', async () => {
    const { mod, registerPlugin } = await load({ impl: { isAvailable: async () => ({ available: true, workouts: 'authorized' }) } })
    expect(await settle(mod.healthAvailable())).toBe(true)
    expect(await settle(mod.healthWorkoutStatus())).toBe('authorized')
    // Registered once, however many calls go through it: a second registerPlugin warns.
    expect(registerPlugin).toHaveBeenCalledTimes(1)
    expect(registerPlugin).toHaveBeenCalledWith('Health')
  })

  it('reports unavailable when the native side announced no such plugin', async () => {
    const { mod, registerPlugin } = await load({ headers: [] })
    expect(await settle(mod.healthAvailable())).toBe(false)
    expect(await settle(mod.healthWorkoutStatus())).toBe('unavailable')
    expect(await settle(mod.healthSaveWorkouts([{ id: 'a' }]))).toBeNull()
    expect(registerPlugin).not.toHaveBeenCalled()
  })

  it('is inert outside the mobile build', async () => {
    const { mod, registerPlugin } = await load({ mobile: false })
    expect(await settle(mod.healthAvailable())).toBe(false)
    mod.restActivityStart(90)
    expect(registerPlugin).not.toHaveBeenCalled()
  })

  it('asks for workout permission separately from body weight', async () => {
    const requestAuthorization = vi.fn(async opts => opts?.workouts ? { granted: true, workouts: 'authorized' } : { granted: true })
    const { mod } = await load({ impl: { requestAuthorization } })
    expect(await settle(mod.healthAuthorizeWorkouts())).toBe('authorized')
    expect(requestAuthorization).toHaveBeenLastCalledWith({ workouts: true })
    expect(await settle(mod.healthAuthorize())).toBe(true)
    expect(requestAuthorization).toHaveBeenLastCalledWith()
  })

  it('reports the real status, not "unavailable", when the permission request itself fails', async () => {
    const { mod } = await load({ impl: {
      requestAuthorization: async () => { throw new Error('transient') },
      isAvailable: async () => ({ available: true, workouts: 'notDetermined' }),
    } })
    expect(await settle(mod.healthAuthorizeWorkouts())).toBe('notDetermined')
  })

  it('deletes by id as strings and never throws', async () => {
    const deleteWorkouts = vi.fn(async ({ ids }) => ({ deleted: ids.length }))
    const { mod } = await load({ impl: { deleteWorkouts } })
    expect(await settle(mod.healthDeleteWorkouts([42, 'b', '', null]))).toBe(2)
    expect(deleteWorkouts).toHaveBeenCalledWith({ ids: ['42', 'b'] })
    expect(await settle(mod.healthDeleteWorkouts([]))).toBe(0)

    const { mod: failing } = await load({ impl: { deleteWorkouts: async () => { throw new Error('boom') } } })
    expect(await settle(failing.healthDeleteWorkouts(['a']))).toBe(0)
  })

  it('passes workouts through and never throws on a native failure', async () => {
    const saveWorkouts = vi.fn(async ({ workouts }) => ({ denied: false, results: workouts.map(w => ({ id: w.id, status: 'saved' })) }))
    const { mod } = await load({ impl: { saveWorkouts } })
    expect(await settle(mod.healthSaveWorkouts([{ id: 'a' }]))).toEqual({ denied: false, results: [{ id: 'a', status: 'saved' }] })
    expect(await settle(mod.healthSaveWorkouts([]))).toBeNull()

    const { mod: failing } = await load({ impl: { saveWorkouts: async () => { throw new Error('boom') } } })
    expect(await settle(failing.healthSaveWorkouts([{ id: 'a' }]))).toBeNull()
  })

  it('delivers rest-timer calls in the order they were made', async () => {
    const calls = []
    const impl = {
      start: async () => { await new Promise(r => setTimeout(r, 20)); calls.push('start') },
      stop: async () => { calls.push('stop') },
    }
    const { mod } = await load({ impl })
    mod.restActivityStart(90)
    mod.restActivityStop()
    await new Promise(r => setTimeout(r, 80))
    expect(calls).toEqual(['start', 'stop'])
  })
})
