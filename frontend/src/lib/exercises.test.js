import { describe, it, expect } from 'vitest'
import { EXDB, EXIDX, exOr } from './exercises.js'
import { EXDB as DATASET } from './exercises-data.js'
import { matchesQuery } from './exercise-search.js'

describe('fork additions to the catalogue', () => {
  it('extends the dataset without dropping or renaming any of its exercises', () => {
    expect(EXDB.length).toBeGreaterThan(DATASET.length)
    expect(EXDB.slice(0, DATASET.length)).toEqual(DATASET)
  })
  it('never reuses an id', () => {
    expect(new Set(EXDB.map(e => e.id)).size).toBe(EXDB.length)
  })
  it('has the hip thrust machine, resolvable and findable', () => {
    const ex = exOr('f0001')
    expect(ex.missing).toBeUndefined()
    expect(EXIDX.f0001).toBe(ex)
    expect(ex).toMatchObject({ bp: 'upper legs', eq: 'leverage machine', tg: 'glutes' })
    for (const q of ['hip thrust', 'booty builder', 'thrust machine']) {
      expect(EXDB.filter(e => matchesQuery(e, q)).map(e => e.id)).toContain('f0001')
    }
  })
  it('has the plate-loaded squat machine, resolvable and findable', () => {
    const ex = exOr('f0002')
    expect(ex.missing).toBeUndefined()
    expect(ex).toMatchObject({ bp: 'upper legs', eq: 'leverage machine', tg: 'quads' })
    for (const q of ['lever squat', 'squat machine', 'sl7034', 'v-squat']) {
      expect(EXDB.filter(e => matchesQuery(e, q)).map(e => e.id)).toContain('f0002')
    }
  })
})

describe('media for the fork additions', () => {
  it('ships its own files and does not point at the upstream CDN', async () => {
    const { imgSrc, gifSrc } = await import('./exercises.js')
    const { existsSync } = await import('node:fs')
    const media = new URL('../../../media/', import.meta.url)
    const own = EXDB.filter(e => e.own)
    expect(own.map(e => e.id)).toEqual(['f0001', 'f0002'])
    for (const ex of own) {
      expect(imgSrc(ex)).toBe(`/img/${ex.id}.jpg`)
      expect(gifSrc(ex)).toBe(`/gif/${ex.id}.gif`)
      expect(existsSync(new URL(`img/${ex.id}.jpg`, media))).toBe(true)
      expect(existsSync(new URL(`gif/${ex.id}.gif`, media))).toBe(true)
    }
  })
})
