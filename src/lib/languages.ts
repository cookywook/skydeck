import type { AppBskyFeedDefs } from '@atproto/api'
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

/** Language filters apply to feeds and searches; Home and Notifications come from people you chose. */
export function filtersLanguages(c: ColumnConfig): boolean {
  return c.kind === 'feed' || c.kind === 'search'
}

/**
 * Whether a post is in one of the chosen languages. No choice shows everything, and so does a
 * post that does not say its language, since many apps leave it out and hiding those would hide too much.
 */
export function inLanguages(post: AppBskyFeedDefs.PostView, chosen: readonly string[]): boolean {
  if (!chosen.length) return true
  const langs = (post.record as { langs?: unknown }).langs
  if (!Array.isArray(langs) || !langs.length) return true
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
