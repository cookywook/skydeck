import { describe, expect, it } from 'vitest'
import type { AppBskyFeedDefs } from '@atproto/api'
import type { Entry } from './columns'
import { cleanLanguages, exportedLanguages, filterLanguages, inLanguages, loadLanguages, saveLanguages } from './languages'
import { exportColumns } from './settings'

const post = (langs?: unknown) =>
  ({ uri: `at://x/${String(langs)}`, record: { text: 'hi', ...(langs !== undefined && { langs }) } }) as unknown as AppBskyFeedDefs.PostView

describe('inLanguages', () => {
  it('shows everything when no language is chosen', () => {
    expect(inLanguages(post(['ja']), [])).toBe(true)
  })

  it('matches on the base language, whatever the region or case', () => {
    expect(inLanguages(post(['en-GB']), ['en'])).toBe(true)
    expect(inLanguages(post(['PT-br']), ['pt'])).toBe(true)
    expect(inLanguages(post(['ja']), ['en'])).toBe(false)
  })

  it('shows a post in several languages when any of them is chosen', () => {
    expect(inLanguages(post(['ja', 'en']), ['en'])).toBe(true)
  })

  it('shows posts that do not say their language', () => {
    expect(inLanguages(post(), ['en'])).toBe(true)
    expect(inLanguages(post([]), ['en'])).toBe(true)
  })
})

describe('filterLanguages', () => {
  it('drops posts in other languages but keeps marks, gaps and notifications', () => {
    const entries: Entry[] = [
      { kind: 'post', key: 'a', post: post(['ja']) },
      { kind: 'post', key: 'b', post: post(['en']) },
      { kind: 'gap', key: 'g' },
      { kind: 'notif', key: 'n', reason: 'follow', authors: [], indexedAt: '' },
      { kind: 'mark', key: 'm', cursor: 'c' },
    ]
    expect(filterLanguages(entries, ['en']).map((e) => e.key)).toEqual(['b', 'g', 'n', 'm'])
  })
})

describe('storing the choice', () => {
  it('tidies codes and drops nonsense', () => {
    expect(cleanLanguages(['en-GB', 'EN', 'fr', '', 7, 'not a language'])).toEqual(['en', 'fr'])
  })

  it('round-trips through storage, and forgets an empty choice', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }
    saveLanguages(storage, ['en', 'cy'])
    expect(loadLanguages(storage)).toEqual(['en', 'cy'])
    saveLanguages(storage, [])
    expect(store.size).toBe(0)
    expect(loadLanguages(storage)).toEqual([])
  })

  it('goes with the columns in an exported file', () => {
    expect(exportedLanguages(exportColumns([], ['de']))).toEqual(['de'])
  })

  it('leaves the choice alone for files from before language filters', () => {
    expect(exportedLanguages(JSON.stringify({ app: 'skydeck', version: 1, columns: [] }))).toBeUndefined()
    expect(exportedLanguages('[]')).toBeUndefined()
  })
})
