import type { AtpPersistSessionHandler, AtpSessionData, AtpSessionEvent } from '@atproto/api'

export type SessionStatus = 'loading' | 'signed-out' | 'ok' | 'offline' | 'expired'

/** The parts of AtpAgent the session manager relies on (narrow so tests can fake it). */
export interface AgentLike {
  login(opts: { identifier: string; password: string }): Promise<unknown>
  resumeSession(session: AtpSessionData): Promise<unknown>
  logout?(): Promise<unknown>
}

/** Where the first account's login is stored. Further accounts add their DID to it (see accounts.ts). */
export const SESSION_KEY = 'skydeck.session'

/**
 * How long a window whose renewal was rejected waits for a newer login to appear
 * in storage. When two windows renew at once Bluesky accepts only the first, and
 * the loser can hear "rejected" before the winner has saved what it was given.
 */
const RECOVER_GRACE_MS = 3_000
const RECOVER_POLL_MS = 100
const HANDLE_KEY = 'skydeck.handle'

export class SessionStore {
  constructor(
    private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    private key = SESSION_KEY,
    /** The handle this account was last known by. */
    private knownHandle?: string,
  ) {}

  load(): AtpSessionData | null {
    try {
      const raw = this.storage.getItem(this.key)
      return raw ? (JSON.parse(raw) as AtpSessionData) : null
    } catch {
      return null
    }
  }

  save(session: AtpSessionData) {
    this.storage.setItem(this.key, JSON.stringify(session))
    this.storage.setItem(HANDLE_KEY, session.handle)
  }

  clear() {
    this.storage.removeItem(this.key)
  }

  lastHandle(): string {
    return this.knownHandle ?? this.storage.getItem(HANDLE_KEY) ?? ''
  }
}

/**
 * Owns one account's Bluesky login for this browser profile.
 *
 * Refresh tokens are single-use, so a copy of the app that was asleep or in
 * another window can wake up holding one that has already been spent. When a
 * refresh is rejected we therefore re-read the stored session before giving
 * up, and if there is nothing newer we say so (`expired`) instead of carrying
 * on with stale columns.
 */
export class SessionManager<A extends AgentLike> {
  readonly agent: A
  status: SessionStatus = 'loading'

  private held: AtpSessionData | null = null
  private recovering = false
  private loggingOut = false
  private sawNetworkError = false
  private resuming: Promise<void> | null = null
  private listeners = new Set<() => void>()

  constructor(
    private store: SessionStore,
    makeAgent: (persist: AtpPersistSessionHandler) => A,
    /**
     * Hands the agent tokens another window has already renewed, without contacting the server.
     * Without it every change is resumed, which renews the login again.
     */
    private adopt?: (agent: A, session: AtpSessionData) => void,
    private recoverGraceMs = RECOVER_GRACE_MS,
  ) {
    this.agent = makeAgent((evt, session) => this.onPersist(evt, session))
  }

  get handle(): string {
    return this.held?.handle ?? this.store.lastHandle()
  }

  get did(): string | undefined {
    return this.held?.did
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  async start(): Promise<void> {
    const saved = this.store.load()
    if (!saved) return this.setStatus('signed-out')
    await this.resume(saved)
  }

  async login(identifier: string, password: string): Promise<void> {
    await this.agent.login({ identifier, password })
    // A successful login always fires 'create', which sets status to 'ok'.
  }

  async logout(): Promise<void> {
    this.store.clear()
    this.held = null
    this.setStatus('signed-out')
    // The agent reports its own sign-out as 'expired', which is not a login to recover.
    this.loggingOut = true
    try {
      await this.agent.logout?.()
    } catch {
      // The server-side session lapses on its own if this fails.
    } finally {
      this.loggingOut = false
    }
  }

  /** Call before a request: retries the login if we are offline, throws if signed out. */
  async ensure(): Promise<void> {
    if (this.status === 'ok') return
    // With several accounts the deck opens as soon as one is ready, so another's columns can ask early.
    if (this.status === 'loading' && this.resuming) await this.resuming
    if (this.status === 'offline') {
      const saved = this.store.load()
      if (saved) await this.resume(saved)
    }
    // resume() may have changed the status, which the compiler cannot see.
    const status = this.status as SessionStatus
    if (status !== 'ok') throw new Error(statusMessage(status))
  }

  /** A request succeeded, so the network is back even if no session event said so. */
  noteSuccess() {
    if (this.status === 'offline') this.setStatus('ok')
  }

  /** Another window changed the stored session: pick up its tokens or its sign-out. */
  async syncFromStore(): Promise<void> {
    const saved = this.store.load()
    if (!saved) {
      if (this.status !== 'signed-out' && this.status !== 'expired') {
        this.held = null
        this.setStatus('signed-out')
      }
      return
    }
    if (saved.refreshJwt === this.held?.refreshJwt) return
    // Resuming renews the login and stores new tokens, which the other window
    // would then see as a change of its own: two windows would renew forever.
    // So tokens for the account already in use here are simply taken over.
    const inUse = this.status === 'ok' || this.status === 'offline'
    if (this.adopt && inUse && !this.resuming && saved.did === this.held?.did) {
      this.held = saved
      this.adopt(this.agent, saved)
      // A request caught mid-renewal by the takeover fails as expired; the columns try again
      // now with the new tokens rather than showing that until their next turn.
      this.notify()
      return
    }
    await this.resume(saved)
  }

  private resume(session: AtpSessionData): Promise<void> {
    this.resuming ??= (async () => {
      this.held = session
      this.sawNetworkError = false
      try {
        await this.agent.resumeSession(session)
        if (this.status !== 'expired') this.setStatus('ok')
      } catch {
        // 'expired' and 'network-error' events have already set the status;
        // anything else (a failure with no event) is treated as offline.
        if (this.status === 'loading' || this.status === 'ok') this.setStatus('offline')
      } finally {
        this.resuming = null
      }
    })()
    return this.resuming
  }

  private onPersist(evt: AtpSessionEvent, session: AtpSessionData | undefined) {
    switch (evt) {
      case 'create':
      case 'update':
        if (session) {
          this.held = session
          this.store.save(session)
          this.setStatus('ok')
        }
        break
      case 'network-error':
        this.sawNetworkError = true
        this.setStatus('offline')
        break
      case 'expired':
        if (!this.loggingOut) void this.recover()
        break
      case 'create-failed':
        break
    }
  }

  private async recover(): Promise<void> {
    if (this.recovering) return
    this.recovering = true
    // Compared against the token that was turned down, not whatever is held by the time
    // the wait ends: another window's newer login may have been taken over meanwhile.
    const rejected = this.held?.refreshJwt
    try {
      const stored = await this.storedOtherThan(rejected)
      if (stored) {
        this.held = stored
        this.sawNetworkError = false
        try {
          await this.agent.resumeSession(stored)
          // Columns whose requests failed while the login was renewed try again now,
          // rather than showing the failure until their next turn.
          if (this.status === 'ok') this.notify()
          else this.setStatus('ok')
          return
        } catch {
          if (this.sawNetworkError) return // status is 'offline'; ensure() will retry
        }
      }
      // Clearing storage signs out every window, so this is only done once there is
      // nothing newer to try.
      this.store.clear()
      this.setStatus('expired')
    } finally {
      this.recovering = false
    }
  }

  /** A stored login other than `token`, waiting briefly for one; null if none appears or storage is cleared. */
  private async storedOtherThan(token: string | undefined): Promise<AtpSessionData | null> {
    const deadline = Date.now() + this.recoverGraceMs
    for (;;) {
      const stored = this.store.load()
      if (!stored) return null
      if (stored.refreshJwt !== token) return stored
      if (Date.now() >= deadline) return null
      await new Promise((r) => setTimeout(r, Math.min(RECOVER_POLL_MS, this.recoverGraceMs)))
    }
  }

  private notify() {
    for (const fn of this.listeners) fn()
  }

  private setStatus(status: SessionStatus) {
    if (status === this.status) return
    this.status = status
    this.notify()
  }
}

export function statusMessage(status: SessionStatus): string {
  switch (status) {
    case 'expired':
      return 'Your Bluesky login has expired. Sign in again.'
    case 'signed-out':
      return 'Signed out.'
    case 'offline':
      return 'Cannot reach Bluesky. Retrying.'
    case 'loading':
      return 'Connecting.'
    case 'ok':
      return ''
  }
}

/** An account in the deck whose login is gone, so nothing of its will update until someone signs in. */
export function needsSignIn(account: { session: { status: SessionStatus } }): boolean {
  return account.session.status === 'expired' || account.session.status === 'signed-out'
}
