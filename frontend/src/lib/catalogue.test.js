// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BODYPARTS, EXDB, EXIDX, allExercises, exOr, gifSrc, registerCatalogue } from './exercises.js'

const api = vi.fn()
vi.mock('./api.js', () => ({ api: (...a) => api(...a) }))
const { refreshCatalogue, restoreCatalogue } = await import('./catalogue.js')

const machine = (id, over = {}) => ({
  id, n: 'test machine ' + id, bp: 'back', eq: 'leverage machine', tg: 'lats', mg: 'biceps',
  sm: ['biceps'], st: ['Pull.'], img: id + '.jpg', gif: id + '.gif', own: true, ...over,
})
const size = EXDB.length
beforeEach(() => { localStorage.clear(); api.mockReset() })
afterEach(() => { EXDB.splice(size).forEach(e => delete EXIDX[e.id]) })

describe('exercises from the server', () => {
  it('appear in every reader of the catalogue, with their own media', () => {
    expect(registerCatalogue([machine('f9001')])).toBe(true)
    expect(exOr('f9001').missing).toBeUndefined()
    expect(allExercises({}).at(-1).id).toBe('f9001')
    expect(gifSrc(EXIDX.f9001)).toBe('/gif/f9001.gif')
  })
  it('are added once, and say so', () => {
    registerCatalogue([machine('f9001')])
    expect(registerCatalogue([machine('f9001')])).toBe(false)
    expect(EXDB).toHaveLength(size + 1)
  })
  it('correct an entry in place, so nothing holds a stale copy', () => {
    registerCatalogue([machine('f9001')])
    const held = EXIDX.f9001
    expect(registerCatalogue([machine('f9001', { n: 'better name' })])).toBe(true)
    expect(held.n).toBe('better name')
    expect(EXDB).toHaveLength(size + 1)
  })
  it('the bundled ones already match what the server sends', () => {
    expect(registerCatalogue(EXDB.filter(e => e.own).map(e => ({ ...e })))).toBe(false)
  })
  it('never touch the dataset or accept an entry that would break a list', () => {
    const before = EXIDX['0001'].n
    registerCatalogue([machine('0001'), machine('c1'), machine('f9002', { tg: undefined }),
      machine('f9003', { bp: 'nowhere' }), machine('f9004', { st: null }), null, 'x'])
    expect(EXIDX['0001'].n).toBe(before)
    expect(EXDB).toHaveLength(size)
    expect(BODYPARTS).not.toContain('nowhere')
    for (const bad of [null, undefined, {}, 'x']) expect(registerCatalogue(bad)).toBe(false)
  })
  it('survive a restart without signal', async () => {
    api.mockResolvedValue({ exercises: [machine('f9001')] })
    expect(await refreshCatalogue()).toBe(true)
    EXDB.splice(size).forEach(e => delete EXIDX[e.id])          // a fresh launch
    expect(restoreCatalogue()).toBe(true)
    expect(EXIDX.f9001.n).toBe('test machine f9001')
    api.mockRejectedValue(new Error('offline'))
    expect(await refreshCatalogue()).toBe(false)
    expect(EXIDX.f9001).toBeDefined()
  })
  it('an older server without the route changes nothing', async () => {
    api.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
    expect(await refreshCatalogue()).toBe(false)
    expect(restoreCatalogue()).toBe(false)
  })
})
