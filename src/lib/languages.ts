import type { AppBskyFeedDefs } from '@atproto/api'
import { detectAll } from 'tinyld/light'
import type { ColumnConfig, Item } from './columns'

const KEY = 'skydeck.languages'

/** Offered in the language dialog; any other code can be typed in. */
export const COMMON_LANGUAGES = [
  'en', 'es', 'pt', 'ja', 'de', 'fr', 'it', 'nl', 'ko', 'zh', 'ru', 'uk', 'pl', 'tr', 'ar', 'hi', 'id', 'sv', 'fi', 'ca', 'cy', 'ga',
]

/** The part of a language tag that names the language: "en-GB" and "en" both count as English. */
export function baseLanguage(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0]
}

/** A language's name in English, falling back to its code. */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en-GB'], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

/** Language filters apply to feeds and searches; Home, lists and Notifications come from chosen people. */
export function filtersLanguages(c: ColumnConfig): boolean {
  return c.kind === 'feed' || c.kind === 'search'
}

/**
 * How sure the detector must be before an untagged post is hidden. Short English posts score well
 * under this (often as Dutch or Polish), while a sentence in Turkish, Spanish or Japanese scores near 1.
 */
const SURE = 0.5

/** Detected languages are kept per post: a column is redrawn on every poll, and the text never changes. */
const guesses = new Map<string, string | null>()

/**
 * The language a post's text is clearly in, or null when the detector is not sure. Used only for
 * posts that do not say their language, which is common for posts made by automated sharing tools.
 */
export function guessLanguage(text: string): string | null {
  const top = text.trim() ? detectAll(text)[0] : undefined
  return top && top.accuracy >= SURE ? top.lang : null
}

function guessFor(post: AppBskyFeedDefs.PostView): string | null {
  let guess = guesses.get(post.uri)
  if (guess === undefined) {
    const text = (post.record as { text?: unknown }).text
    guess = typeof text === 'string' ? guessLanguage(text) : null
    if (guesses.size > 5000) guesses.clear()
    guesses.set(post.uri, guess)
  }
  return guess
}

/**
 * Whether a post is in one of the chosen languages. No choice shows everything. A post that does not
 * say its language is hidden only when its text is clearly in another one, so a short or mixed post
 * that the detector cannot place is still shown.
 */
export function inLanguages(post: AppBskyFeedDefs.PostView, chosen: readonly string[]): boolean {
  if (!chosen.length) return true
  const langs = (post.record as { langs?: unknown }).langs
  if (!Array.isArray(langs) || !langs.length) {
    const guess = guessFor(post)
    return !guess || chosen.includes(guess)
  }
  return langs.some((l) => typeof l === 'string' && chosen.includes(baseLanguage(l)))
}

/** The column's items without posts in other languages. Gaps, marks and notifications stay. */
export function filterLanguages<T extends { kind: string }>(entries: T[], chosen: readonly string[]): T[] {
  if (!chosen.length) return entries
  return entries.filter((e) => e.kind !== 'post' || inLanguages((e as unknown as Extract<Item, { kind: 'post' }>).post, chosen))
}

/** Tidies a list of language codes: lower case, base language only, no repeats or blanks. */
export function cleanLanguages(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const l of list) {
    if (typeof l !== 'string') continue
    const code = baseLanguage(l)
    if (/^[a-z]{2,3}$/.test(code) && !out.includes(code)) out.push(code)
  }
  return out
}

export function loadLanguages(storage: Pick<Storage, 'getItem'>): string[] {
  try {
    return cleanLanguages(JSON.parse(storage.getItem(KEY) ?? '[]'))
  } catch {
    return []
  }
}

export function saveLanguages(storage: Pick<Storage, 'setItem' | 'removeItem'>, langs: readonly string[]) {
  if (langs.length) storage.setItem(KEY, JSON.stringify(langs))
  else storage.removeItem(KEY)
}

/** The languages in an exported settings file, or undefined when it has none (older files, bare lists). */
export function exportedLanguages(json: string): string[] | undefined {
  try {
    const data = JSON.parse(json) as { languages?: unknown }
    return data && !Array.isArray(data) && Array.isArray(data.languages) ? cleanLanguages(data.languages) : undefined
  } catch {
    return undefined
  }
}
