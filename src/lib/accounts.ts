import type { ColumnConfig } from './columns'
import { SESSION_KEY, SessionStore, type AgentLike, type SessionManager } from './session'

/** Which account a column belongs to. The handle is only for naming it when it is not signed in here. */
export interface AccountRef {
  did: string
  handle: string
}

/** One Bluesky account this browser holds a login for, or did until it lapsed. */
export interface Account<A extends AgentLike = AgentLike> {
  readonly did: string
  /** Where its login is stored. */
  readonly key: string
  readonly session: SessionManager<A>
}

type Entry = AccountRef & { key: string }
type AccountStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const ACCOUNTS_KEY = 'skydeck.accounts'

function memoryStorage(): AccountStorage {
  const data = new Map<string, string>()
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

/**
 * The accounts signed in here, each with its own SessionManager and its own place in storage, so
 * one account's login lapsing or being renewed never touches another's.
 *
 * The first account keeps the storage key skydeck used when it held only one login. An existing
 * sign-in therefore carries over as it is, including for a window still running the older version.
 *
 * The list is stored apart from the logins, so an account whose login has lapsed is still
 * remembered after a reload and can say so, rather than its columns quietly changing account.
 */
export class Accounts<A extends AgentLike> {
  /** In the order they were added. The first is the main account. Replaced, never changed in place. */
  list: readonly Account<A>[] = []
  /** Goes up whenever the list or any account's status changes. */
  version = 0

  private listeners = new Set<() => void>()
  private unsubscribe = new Map<Account<A>, () => void>()

  constructor(
    private storage: AccountStorage,
    private makeSession: (store: SessionStore) => SessionManager<A>,
  ) {
    this.setList(this.read().map((e) => this.build(e)))
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  find(did: string | undefined): Account<A> | undefined {
    return this.list.find((a) => a.did === did)
  }

  /** The handle to offer when nobody is signed in. */
  lastHandle(): string {
    return this.list[0]?.session.handle ?? new SessionStore(this.storage).lastHandle()
  }

  async start(): Promise<void> {
    await Promise.all(this.list.map((a) => a.session.start()))
  }

  /**
   * Signs in to an account, adding it or renewing the login of one already here.
   *
   * `instead` is the account the person was asked to sign in to. If it is the only one and they
   * chose a different account, they are switching, not adding, so it is forgotten.
   */
  async signIn(identifier: string, password: string, instead?: Account<A>): Promise<Account<A>> {
    // Which account this is, and so where its login belongs, is only known once Bluesky has answered.
    const scratch = new SessionStore(memoryStorage())
    await this.makeSession(scratch).login(identifier, password)
    const tokens = scratch.load()
    if (!tokens) throw new Error('Bluesky did not return a login.')

    const known = this.find(tokens.did)
    if (known) {
      new SessionStore(this.storage, known.key).save(tokens)
      await known.session.syncFromStore()
      return known
    }

    const key = this.list.length ? `${SESSION_KEY}.${tokens.did}` : SESSION_KEY
    new SessionStore(this.storage, key).save(tokens)
    const account = this.build({ did: tokens.did, handle: tokens.handle, key })
    // Listed only once this window has its login going, so that other windows do not
    // pick the account up and renew the same login at the same moment.
    await account.session.start()
    const kept = this.list.filter((a) => a.did !== tokens.did && !(a === instead && this.list.length === 1))
    this.setList([...kept, account])
    this.write()
    return account
  }

  async signOut(account: Account<A>): Promise<void> {
    const done = account.session.logout()
    this.setList(this.list.filter((a) => a !== account))
    this.write()
    await done
  }

  /** Another window changed what is stored under `key` (null when storage was cleared). */
  async storageChanged(key: string | null): Promise<void> {
    if (key !== null && key !== ACCOUNTS_KEY && !key.startsWith(SESSION_KEY)) return
    const had = new Set(this.list)
    const next = this.read().map((e) => this.list.find((a) => a.did === e.did && a.key === e.key) ?? this.build(e))
    if (next.length !== this.list.length || next.some((a, i) => a !== this.list[i])) this.setList(next)
    await Promise.all(
      next.map((a) =>
        !had.has(a) ? a.session.start() : key === null || key === a.key ? a.session.syncFromStore() : undefined,
      ),
    )
  }

  private build({ handle, key, did }: Entry): Account<A> {
    return { did, key, session: this.makeSession(new SessionStore(this.storage, key, handle)) }
  }

  private setList(list: Account<A>[]) {
    for (const [account, stop] of this.unsubscribe) {
      if (list.includes(account)) continue
      stop()
      this.unsubscribe.delete(account)
    }
    for (const account of list) {
      if (!this.unsubscribe.has(account)) this.unsubscribe.set(account, account.session.subscribe(() => this.changed()))
    }
    this.list = list
    this.changed()
  }

  private changed() {
    this.version++
    for (const fn of this.listeners) fn()
  }

  private read(): Entry[] {
    let entries: Entry[] = []
    try {
      const data: unknown = JSON.parse(this.storage.getItem(ACCOUNTS_KEY) ?? '[]')
      if (Array.isArray(data)) {
        entries = data.filter(
          (e) => typeof e?.did === 'string' && typeof e.handle === 'string' && String(e.key).startsWith(SESSION_KEY),
        )
      }
    } catch {
      // An unreadable list falls back to the original login below.
    }
    // A login from before there was a list, or made by a window still running that version.
    const original = new SessionStore(this.storage).load()
    if (original && !entries.some((e) => e.key === SESSION_KEY && e.did === original.did)) {
      entries = [
        { did: original.did, handle: original.handle, key: SESSION_KEY },
        ...entries.filter((e) => e.key !== SESSION_KEY && e.did !== original.did),
      ]
    }
    return entries
  }

  private write() {
    const entries: Entry[] = this.list.map((a) => ({ did: a.did, handle: a.session.handle, key: a.key }))
    this.storage.setItem(ACCOUNTS_KEY, JSON.stringify(entries))
  }
}

/** Reads the account a stored or imported column names, if it names one. */
export function parseAccountRef(value: unknown): AccountRef | undefined {
  const v = value as Partial<AccountRef> | null | undefined
  return typeof v?.did === 'string' && typeof v.handle === 'string' ? { did: v.did, handle: v.handle } : undefined
}

/**
 * Says which account each column belongs to once there is more than one, so that signing out of
 * the main account cannot make its columns show someone else's. With a single account its columns
 * are left unnamed, and follow whoever is signed in. Returns `columns` itself when nothing changes.
 */
export function assignColumns(columns: ColumnConfig[], signedIn: readonly AccountRef[]): ColumnConfig[] {
  const [main, ...others] = signedIn
  if (!main) return columns
  const next = columns.map((c) => {
    if (others.length) return c.account ? c : { ...c, account: { did: main.did, handle: main.handle } }
    if (c.account?.did !== main.did) return c
    const { account: _, ...rest } = c
    return rest as ColumnConfig
  })
  return next.some((c, i) => c !== columns[i]) ? next : columns
}
