import type { AppBskyFeedDefs } from '@atproto/api'

const KEY = 'skydeck.spoilers'

/**
 * A topic to keep out of sight for a while, such as a film that has just come out. Posts that mention
 * any of its words are folded behind a warning everywhere in the app until the end date passes.
 */
export interface SpoilerShield {
  id: string
  /** Shown on folded posts: "Possible spoiler: Avengers: Doomsday". */
  topic: string
  /** Words and phrases that give a post away. The topic itself always counts as one. */
  words: string[]
  /** When the shield stops, in milliseconds since 1970. */
  until: number
}

/** Lower case, with accents and punctuation dropped, so "Doomsday!" and "DOOMSDAY" read the same. */
function normalise(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Tests whether a post's text mentions any of the words. Matching is on whole words, so "Thor"
 * does not catch "author", and a phrase also matches run together as a hashtag
 * ("Avengers Doomsday" catches #AvengersDoomsday).
 */
export function mentions(text: string, words: readonly string[]): boolean {
  const spaced = ` ${normalise(text)} `
  const joined = spaced.replace(/ /g, '')
  return words.some((w) => {
    const word = normalise(w)
    if (!word) return false
    if (spaced.includes(` ${word} `)) return true
    // Run-together forms are only checked for phrases: a single short word inside a longer one
    // ("end" in "weekend") would hide far too much.
    return word.includes(' ') && joined.includes(word.replace(/ /g, ''))
  })
}

/** Every piece of text a reader would see in a post: its words, image descriptions, link cards and any quoted post. */
export function postText(post: AppBskyFeedDefs.PostView): string {
  const parts: string[] = []
  const record = post.record as { text?: unknown; facets?: { features?: { tag?: unknown }[] }[] }
  if (typeof record.text === 'string') parts.push(record.text)
  for (const facet of record.facets ?? []) for (const f of facet.features ?? []) if (typeof f.tag === 'string') parts.push(f.tag)
  collectEmbed(post.embed, parts)
  return parts.join('\n')
}

function collectEmbed(embed: unknown, parts: string[]) {
  if (!embed || typeof embed !== 'object') return
  const e = embed as Record<string, unknown>
  for (const img of (e.images as { alt?: unknown }[] | undefined) ?? []) if (typeof img.alt === 'string') parts.push(img.alt)
  const external = e.external as { title?: unknown; description?: unknown } | undefined
  if (external) for (const t of [external.title, external.description]) if (typeof t === 'string') parts.push(t)
  if (typeof e.alt === 'string') parts.push(e.alt)
  // A quoted post (app.bsky.embed.record#view) carries its text in `value`, and may have embeds of its own.
  const record = e.record as Record<string, unknown> | undefined
  if (record) {
    const inner = (record.record as Record<string, unknown> | undefined) ?? record
    const value = inner.value as { text?: unknown } | undefined
    if (value && typeof value.text === 'string') parts.push(value.text)
    for (const nested of (inner.embeds as unknown[] | undefined) ?? []) collectEmbed(nested, parts)
  }
  if (e.media) collectEmbed(e.media, parts)
}

/** The shields still running at `now`. */
export function activeShields(shields: readonly SpoilerShield[], now: number): SpoilerShield[] {
  return shields.filter((s) => s.until > now)
}

/** When the next running shield ends, so the app knows when to let its posts back in. */
export function nextEnd(shields: readonly SpoilerShield[], now: number): number | undefined {
  const ends = activeShields(shields, now).map((s) => s.until)
  return ends.length ? Math.min(...ends) : undefined
}

/** The topic a post may spoil, from the shields given (which should already be the running ones), if any. */
export function spoilerTopic(post: AppBskyFeedDefs.PostView, shields: readonly SpoilerShield[]): string | undefined {
  if (!shields.length) return undefined
  const text = postText(post)
  return shields.find((s) => mentions(text, [s.topic, ...s.words]))?.topic
}

/** Splits what was typed into the words box: one word or phrase per comma or line. */
export function splitWords(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[,\n]/)) {
    const w = part.trim().replace(/^#/, '')
    if (w && !out.some((o) => o.toLowerCase() === w.toLowerCase())) out.push(w)
  }
  return out
}

/** Keeps only well-formed shields that have not ended, from storage or an imported file. */
export function cleanShields(list: unknown, now = Date.now()): SpoilerShield[] {
  if (!Array.isArray(list)) return []
  const out: SpoilerShield[] = []
  for (const s of list) {
    if (!s || typeof s !== 'object') continue
    const { id, topic, words, until } = s as Record<string, unknown>
    if (typeof topic !== 'string' || !topic.trim() || typeof until !== 'number' || until <= now) continue
    out.push({
      id: typeof id === 'string' && id ? id : `spoiler-${out.length}`,
      topic: topic.trim(),
      words: Array.isArray(words) ? splitWords(words.filter((w) => typeof w === 'string').join(',')) : [],
      until,
    })
  }
  return out
}

export function loadShields(storage: Pick<Storage, 'getItem'>, now = Date.now()): SpoilerShield[] {
  try {
    return cleanShields(JSON.parse(storage.getItem(KEY) ?? '[]'), now)
  } catch {
    return []
  }
}

export function saveShields(storage: Pick<Storage, 'setItem' | 'removeItem'>, shields: readonly SpoilerShield[]) {
  if (shields.length) storage.setItem(KEY, JSON.stringify(shields))
  else storage.removeItem(KEY)
}

/** The shields in an exported settings file, or undefined when it has none (files from before shields existed). */
export function exportedShields(json: string, now = Date.now()): SpoilerShield[] | undefined {
  try {
    const data = JSON.parse(json) as { spoilers?: unknown }
    return data && !Array.isArray(data) && Array.isArray(data.spoilers) ? cleanShields(data.spoilers, now) : undefined
  } catch {
    return undefined
  }
}
