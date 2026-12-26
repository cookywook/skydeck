import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AppBskyFeedDefs, AtpAgent, ModerationOpts } from '@atproto/api'
import {
  Arrivals,
  appendPage,
  cutAtGap,
  fetchColumn,
  mergePage,
  olderCursor,
  pollInterval,
  type ColumnConfig,
  itemId,
  keepFresh,
  type Entry,
} from './lib/columns'
import type { Account as AccountOf, Accounts as AccountsOf } from './lib/accounts'
import { showAlert } from './lib/alerts'
import { playChime } from './lib/chime'
import { Poller, watchWake, type PollState } from './lib/poller'
import type { AccountOverrides } from './lib/moderation'
import type { SpoilerShield } from './lib/spoilers'
import { statusMessage, type SessionManager } from './lib/session'
import type { MediaView } from './components/Lightbox'

export type Session = SessionManager<AtpAgent>

export type Account = AccountOf<AtpAgent>
export type Accounts = AccountsOf<AtpAgent>

export interface AppContext {
  /** The account in use here: inside a column, that column's; elsewhere, the main one. */
  session: Session
  accountDid: string
  /** Every account in the deck, the main one first. */
  signedIn: readonly Account[]
  compose(replyTo?: AppBskyFeedDefs.PostView): void
  quote(post: AppBskyFeedDefs.PostView): void
  openThread(uri: string): void
  /** Shows someone's profile; takes a DID or handle. */
  openProfile(actor: string): void
  viewMedia(media: MediaView): void
  /** The person's Bluesky moderation settings: what to hide, warn about or cover. */
  moderation: ModerationOpts
  /** Mutes and blocks made in this window, applied before Bluesky's next answer reflects them. */
  accounts: AccountOverrides
  setAccount(did: string, change: { muted?: boolean; blocking?: string }): void
  /** Posts deleted in this window, by URI, by any account. Bluesky can go on returning one for a few seconds. */
  deleted: ReadonlySet<string>
  postDeleted(uri: string): void
  /** The languages feed and search columns show, as base codes ("en"); empty shows every language. */
  languages: readonly string[]
  /** Spoiler shields still running: posts on these topics are folded everywhere. */
  spoilers: readonly SpoilerShield[]
}

export const Ctx = createContext<AppContext | null>(null)

export function useApp(): AppContext {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('App context missing')
  return ctx
}

/** The accounts in the deck, re-rendering when one is added or removed or its status changes. */
export function useAccounts(accounts: Accounts): readonly Account[] {
  useSyncExternalStore(accounts.subscribe, () => accounts.version)
  return accounts.list
}

const TICK_MS = 5_000
let tickNow = Date.now()
let tickTimer: ReturnType<typeof setInterval> | undefined
const tickListeners = new Set<() => void>()

function subscribeTick(fn: () => void) {
  if (!tickTimer) {
    tickNow = Date.now()
    tickTimer = setInterval(() => {
      tickNow = Date.now()
      for (const l of tickListeners) l()
    }, TICK_MS)
  }
  tickListeners.add(fn)
  return () => {
    tickListeners.delete(fn)
    if (!tickListeners.size) {
      clearInterval(tickTimer)
      tickTimer = undefined
    }
  }
}

/**
 * The current time, re-rendering every few seconds so relative times ("12s ago") stay current.
 * One shared timer serves every caller, and only the small components that show a time use it,
 * so a tick does not re-render the posts themselves.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribeTick, () => tickNow)
}

/** `alertAs` names the account in desktop alerts, when there is more than one. */
export function useColumn(session: Session, config: ColumnConfig, alertAs?: string) {
  const [items, setItems] = useState<Entry[]>([])
  const [poll, setPoll] = useState<PollState>({ loading: true })
  const [loadingMore, setLoadingMore] = useState(false)
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set())
  const poller = useRef<Poller | null>(null)
  // Naming the account does not change what is fetched; `session` already says whose it is.
  const source = JSON.stringify({ ...config, account: undefined })
  const alertName = useRef(alertAs)
  alertName.current = alertAs

  useEffect(() => {
    let live = true
    setItems([])
    setFresh(new Set())
    // Only notifications announce arrivals; a busy timeline would never stop.
    const arrivals = config.kind === 'notifications' ? new Arrivals() : null
    const p = new Poller(async () => {
      await session.ensure()
      let page
      try {
        page = await fetchColumn(session.agent, config)
      } catch (e) {
        // A request that failed because the login could not be renewed just then carries
        // Bluesky's "token has expired", which reads as a sign-out; say what is happening.
        if (session.status === 'offline') throw new Error(statusMessage(session.status))
        throw e
      }
      session.noteSuccess()
      if (!live) return
      const added = arrivals?.note(page.items) ?? []
      if (added.length) {
        setFresh((old) => new Set([...old, ...added]))
        playChime()
        const ids = new Set(added)
        showAlert(page.items.filter((i) => ids.has(itemId(i))), alertName.current)
      }
      // A feed ranks its posts however it likes, so a page of unfamiliar posts is not a gap there.
      setItems((old) => mergePage(page, old, { newestFirst: config.kind !== 'feed' }))
    }, pollInterval(config))
    p.onChange = (s) => live && setPoll(s)
    p.start()
    poller.current = p
    const offWake = watchWake(() => p.poke())
    const offSession = session.subscribe(() => {
      // A lapsed login is asked about too, so the column says that rather than showing Bluesky's raw error.
      if (session.status === 'ok' || session.status === 'expired') p.poke()
    })
    return () => {
      live = false
      p.stop()
      offWake()
      offSession()
    }
    // `source` captures every field of `config`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, source])

  // Items that fall off the end of the list take their highlight with them.
  useEffect(() => setFresh((old) => keepFresh(old, items)), [items])

  // Where the list ends decides what "Load older" fetches, so trimming the list or
  // reaching the last page can never leave a hole or start again from the top.
  const cursor = olderCursor(items)
  const loadMore = async () => {
    if (loadingMore || !cursor) return
    setLoadingMore(true)
    try {
      const page = await fetchColumn(session.agent, config, cursor)
      setItems((old) => appendPage(old, page))
    } catch {
      // The header already shows connection problems; the button stays for a retry.
    } finally {
      setLoadingMore(false)
    }
  }

  return {
    items,
    fresh,
    poll,
    loadingMore,
    hasMore: !!cursor,
    loadMore,
    /** Drops what is below a gap, so the missing posts are what loads next. */
    fillGap: (key: string) => setItems((old) => cutAtGap(old, key)),
    refresh: () => poller.current?.poke(),
  }
}
