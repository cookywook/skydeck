import { parseAccountRef } from './accounts'
import type { ColumnConfig } from './columns'
import type { SpoilerShield } from './spoilers'

const KEY = 'skydeck.columns'

const POPULAR_WITH_FRIENDS = 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.generator/with-friends'

export function defaultColumns(): ColumnConfig[] {
  return [
    { id: 'home', kind: 'home', title: 'Home' },
    { id: 'notifications', kind: 'notifications', title: 'Notifications' },
    { id: 'with-friends', kind: 'feed', title: 'Popular With Friends', feed: POPULAR_WITH_FRIENDS },
  ]
}

export function loadColumns(storage: Pick<Storage, 'getItem'>): ColumnConfig[] {
  try {
    const raw = storage.getItem(KEY)
    if (raw) return parseColumns(raw)
  } catch {
    // Fall through to the defaults.
  }
  return defaultColumns()
}

export function saveColumns(storage: Pick<Storage, 'setItem'>, columns: ColumnConfig[]) {
  storage.setItem(KEY, JSON.stringify(columns))
}

/** Validates an exported settings file (or stored value) and returns its columns. */
export function parseColumns(json: string): ColumnConfig[] {
  const data: unknown = JSON.parse(json)
  const list = Array.isArray(data) ? data : (data as { columns?: unknown })?.columns
  if (!Array.isArray(list)) throw new Error('No columns found in that file.')
  const ids = new Set<string>()
  const columns = list.map((c: Record<string, unknown> | null, i): ColumnConfig => {
    if (!c || typeof c !== 'object') throw new Error(`Column ${i + 1} is not valid.`)
    // Columns are told apart by id, so a repeated one gets its own.
    let id = typeof c.id === 'string' && c.id ? c.id : `col-${i}`
    while (ids.has(id)) id = `${id}-${i}`
    ids.add(id)
    const title = typeof c.title === 'string' ? c.title : String(c.kind)
    switch (c.kind) {
      case 'home':
      case 'notifications':
        return { id, kind: c.kind, title }
      case 'feed':
        if (typeof c.feed === 'string') return { id, kind: 'feed', title, feed: c.feed }
        break
      case 'list':
        if (typeof c.list === 'string') return { id, kind: 'list', title, list: c.list }
        break
      case 'search':
        if (typeof c.query === 'string') return { id, kind: 'search', title, query: c.query }
        break
    }
    throw new Error(`Column ${i + 1} is not valid.`)
  })
  // Files from before there could be several accounts do not name one.
  return columns.map((c, i) => {
    const account = parseAccountRef(list[i].account)
    return account ? { ...c, account } : c
  })
}

export function exportColumns(
  columns: ColumnConfig[],
  languages: readonly string[] = [],
  spoilers: readonly SpoilerShield[] = [],
): string {
  return JSON.stringify({ app: 'skydeck', version: 1, columns, languages, spoilers }, null, 2)
}

export function newId(): string {
  return Math.random().toString(36).slice(2, 10)
}

const API_KEY = 'skydeck.anthropicKey'

/** The Anthropic API key used to write alt text, or '' when none is saved. */
export function loadApiKey(storage: Pick<Storage, 'getItem'>): string {
  try {
    return storage.getItem(API_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveApiKey(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string) {
  if (key) storage.setItem(API_KEY, key)
  else storage.removeItem(API_KEY)
}
