import { describe, expect, it } from 'vitest'
import type { AppBskyFeedDefs } from '@atproto/api'
import type { Entry } from './columns'
import { cleanLanguages, exportedLanguages, filterLanguages, inLanguages, loadLanguages, saveLanguages } from './languages'
import { exportColumns } from './settings'

let serial = 0
const post = (langs?: unknown, text = 'hi') =>
  ({ uri: `at://x/${++serial}`, record: { text, ...(langs !== undefined && { langs }) } }) as unknown as AppBskyFeedDefs.PostView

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

  it('shows posts that do not say their language when their text could be in it', () => {
    expect(inLanguages(post(), ['en'])).toBe(true)
    expect(inLanguages(post([]), ['en'])).toBe(true)
    // Short English the detector cannot place stays.
    for (const text of ['Monzo app is down again?', 'great news for monzo', 'Monzo is hiring engineers in London'])
      expect(inLanguages(post(undefined, text), ['en'])).toBe(true)
  })

  it('hides a post that does not say its language when its text is clearly another one', () => {
    const turkish = 'Monzo, 9,4 milyar dolar değerleme üzerinden 500 milyon dolar yatırım aldı'
    expect(inLanguages(post(undefined, turkish), ['en'])).toBe(false)
    expect(inLanguages(post(undefined, turkish), ['en', 'tr'])).toBe(true)
    expect(inLanguages(post(undefined, 'Just switched to Monzo and honestly the app is so much better than my old bank'), ['en'])).toBe(true)
  })

  it('trusts the language a post says it is in', () => {
    expect(inLanguages(post(['en'], 'Monzo zebrało 500 milionów dolarów od inwestorów'), ['en'])).toBe(true)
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
