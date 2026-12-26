import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppBskyFeedDefs, ModerationOpts } from '@atproto/api'
import { Column, SignedOutColumn } from './components/Column'
import { AddColumn, Composer, Languages, Login, Spoilers } from './components/Dialogs'
import { Settings } from './components/Settings'
import { Lightbox, type MediaView } from './components/Lightbox'
import { Ctx, useAccounts, type Account, type Accounts, type AppContext, type Session } from './hooks'
import { assignColumns } from './lib/accounts'
import type { ColumnConfig } from './lib/columns'
import { alertsEnabled, setAlertSpoilers, setAlertsEnabled } from './lib/alerts'
import { isMuted, setMuted } from './lib/chime'
import { defaultModerationOpts, loadModerationOpts, type AccountOverrides } from './lib/moderation'
import { exportedLanguages, loadLanguages, saveLanguages } from './lib/languages'
import { needsSignIn, statusMessage } from './lib/session'
import { activeShields, exportedShields, loadShields, nextEnd, saveShields, type SpoilerShield } from './lib/spoilers'
import { exportColumns, loadColumns, newId, parseColumns, saveApiKey, saveColumns } from './lib/settings'

const MODERATION_REFRESH_MS = 30 * 60_000

/** `from` is the account whose column the reply or quote was started in. */
type Draft = { id: string; from?: string; replyTo?: AppBskyFeedDefs.PostView; quote?: AppBskyFeedDefs.PostView }

/** Keeps one account's moderation settings loaded. They are changed in Bluesky's own app, so they are re-read now and then. */
function ModerationLoader({ session, onLoad }: { session: Session; onLoad(opts: ModerationOpts): void }) {
  const ready = session.status === 'ok'
  const loaded = useRef(onLoad)
  loaded.current = onLoad
  useEffect(() => {
    if (!ready) return
    let live = true
    const load = () =>
      loadModerationOpts(session.agent)
        .then((opts) => live && loaded.current(opts))
        // Until they load, the cautious defaults stay in place.
        .catch(() => {})
    void load()
    const timer = setInterval(load, MODERATION_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [session, ready])
  return null
}

export function App({ accounts }: { accounts: Accounts }) {
  const signedIn = useAccounts(accounts)
  const [columns, setColumns] = useState<ColumnConfig[]>(() => loadColumns(localStorage))
  // More than one when a post is waiting in the corner for its video while another is written.
  const [drafts, setDrafts] = useState<readonly Draft[]>([])
  const write = (draft: Omit<Draft, 'id'>) => setDrafts((all) => [...all, { ...draft, id: newId() }])
  const [adding, setAdding] = useState(false)
  const [choosingLanguages, setChoosingLanguages] = useState(false)
  const [languages, setLanguages] = useState<string[]>(() => loadLanguages(localStorage))
  const [choosingSpoilers, setChoosingSpoilers] = useState(false)
  const [shields, setShields] = useState<SpoilerShield[]>(() => loadShields(localStorage))
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [muted, setMutedState] = useState(isMuted)
  const [alerts, setAlertsState] = useState(alertsEnabled)
  const [media, setMedia] = useState<MediaView | null>(null)
  // Each account has its own moderation settings, mutes and blocks, kept here by DID.
  const [moderation, setModeration] = useState<ReadonlyMap<string, ModerationOpts>>(() => new Map())
  const [overrides, setOverrides] = useState<ReadonlyMap<string, AccountOverrides>>(() => new Map())
  // Not kept per account: a deleted post is gone from every column.
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set())
  /** Signing in to one more account; the handle is filled in when it is known. */
  const [addingAccount, setAddingAccount] = useState<{ handle: string } | null>(null)
  /** Accounts whose sign-in prompt was put off. A banner stays for them. */
  const [putOff, setPutOff] = useState<readonly string[]>([])

  useEffect(() => saveColumns(localStorage, columns), [columns])
  useEffect(() => saveLanguages(localStorage, languages), [languages])
  useEffect(() => {
    saveShields(localStorage, shields)
    setAlertSpoilers(shields)
  }, [shields])

  // A shield ends by itself: at its end date it is dropped, and the posts it held back come out.
  useEffect(() => {
    const end = nextEnd(shields, Date.now())
    if (end === undefined) return
    // Timers longer than about 24 days overflow, so a long shield is checked again later instead.
    const timer = setTimeout(() => setShields((s) => activeShields(s, Date.now())), Math.min(end - Date.now(), 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [shields])

  // Another window of the app signed in, out, or renewed a login.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => void accounts.storageChanged(e.key)
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [accounts])

  // Runs for imported columns too, which may not name an account.
  useEffect(
    () => setColumns((cols) => assignColumns(cols, signedIn.map((a) => ({ did: a.did, handle: a.session.handle })))),
    [signedIn, columns],
  )

  // Once an account is signed in again, a later lapse asks afresh.
  const working = signedIn.filter((a) => a.session.status === 'ok').map((a) => a.did).join()
  useEffect(() => setPutOff((dids) => dids.filter((d) => !working.split(',').includes(d))), [working])

  // What each account's columns see. Everything inside a column acts as that column's account.
  const contexts = useMemo(
    () =>
      new Map(
        signedIn.map(({ did: me, session }): [string, AppContext] => [
          me,
          {
            session,
            accountDid: me,
            signedIn,
            compose: (replyTo) => write({ from: me, replyTo }),
            quote: (quote) => write({ from: me, quote }),
            // Each column supplies its own; outside a column there is nowhere to show a thread.
            openThread: () => {},
            openProfile: () => {},
            viewMedia: setMedia,
            moderation: moderation.get(me) ?? defaultModerationOpts(me),
            accounts: overrides.get(me) ?? new Map(),
            setAccount: (did, change) =>
              setOverrides((old) => {
                const mine = old.get(me)
                return new Map(old).set(me, new Map(mine).set(did, { ...mine?.get(did), ...change }))
              }),
            deleted,
            postDeleted: (uri) => setDeleted((old) => new Set(old).add(uri)),
            languages,
            spoilers: shields,
          },
        ]),
      ),
    [signedIn, moderation, overrides, deleted, languages, shields],
  )

  const [main] = signedIn
  if (!main || signedIn.every((a) => a.session.status === 'signed-out')) {
    return <Login accounts={accounts} account={main} handle={accounts.lastHandle()} />
  }
  // One account being slow to connect does not hold up the others.
  if (signedIn.every((a) => a.session.status === 'loading')) return <p className="splash muted">Connecting…</p>

  const several = signedIn.length > 1
  const lapsed = signedIn.filter(needsSignIn)
  const asking = lapsed.find((a) => !putOff.includes(a.did))
  const offline = signedIn.filter((a) => a.session.status === 'offline')

  const move = (index: number, delta: -1 | 1) =>
    setColumns((cols) => {
      const to = index + delta
      if (to < 0 || to >= cols.length) return cols
      const next = [...cols]
      ;[next[index], next[to]] = [next[to], next[index]]
      return next
    })

  // Signing out of the last account also forgets the Anthropic key, so it is not left behind on a shared computer.
  const signOut = (account: Account) => {
    if (!several) {
      saveApiKey(localStorage, '')
      setSettingsOpen(false)
    }
    void accounts.signOut(account)
  }

  const setColumnAccount = (id: string, did: string) => {
    const account = accounts.find(did)
    if (!account) return
    setColumns((cols) => cols.map((c) => (c.id === id ? { ...c, account: { did, handle: account.session.handle } } : c)))
  }

  const download = () => {
    const url = URL.createObjectURL(new Blob([exportColumns(columns, languages, shields)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'skydeck-columns.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const importFile = async (file: File): Promise<string> => {
    try {
      const text = await file.text()
      setColumns(parseColumns(text))
      // Files exported before language filters existed leave the current choice alone.
      const langs = exportedLanguages(text)
      if (langs) setLanguages(langs)
      const spoilers = exportedShields(text)
      if (spoilers) setShields(spoilers)
      return ''
    } catch (e) {
      return e instanceof Error ? e.message : 'Could not read that file.'
    }
  }

  const toggleAlerts = async (want: boolean): Promise<string> => {
    const on = await setAlertsEnabled(want)
    setAlertsState(on)
    return want && !on ? 'Your browser is blocking notifications for this site. Allow them in its site settings, then try again.' : ''
  }

  return (
    <Ctx.Provider value={contexts.get(main.did)!}>
      {signedIn.map((a) => (
        <ModerationLoader
          key={a.did}
          session={a.session}
          onLoad={(opts) => setModeration((old) => new Map(old).set(a.did, opts))}
        />
      ))}
      <div className="app">
        <nav className="sidebar">
          <button type="button" className="primary" title="New post" aria-label="New post" onClick={() => write({})}>
            ✎
          </button>
          <button type="button" title="Add column" aria-label="Add column" onClick={() => setAdding(true)}>
            ＋
          </button>
          <span className="spacer" />
          <button type="button" title="Settings" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
            ⚙
          </button>
        </nav>
        <main>
          {offline.length > 0 && (
            <div className="banner" role="alert">
              {statusMessage('offline')}
            </div>
          )}
          {lapsed
            .filter((a) => a !== asking)
            .map((a) => (
              <div key={a.did} className="banner" role="alert">
                @{a.session.handle} needs signing in again. Its columns have stopped updating.{' '}
                <button type="button" onClick={() => setPutOff((dids) => dids.filter((d) => d !== a.did))}>
                  Sign in
                </button>
              </div>
            ))}
          <div className="columns">
            {columns.map((c, i) => {
              const did = c.account?.did ?? main.did
              const context = contexts.get(did)
              // A column moved to another account starts afresh, closing any thread left open in it.
              const key = `${c.id} ${did}`
              const props = {
                config: c,
                onAccount: (to: string) => setColumnAccount(c.id, to),
                onRemove: () => setColumns((cols) => cols.filter((x) => x.id !== c.id)),
              }
              return context ? (
                <Ctx.Provider key={key} value={context}>
                  <Column {...props} onMove={(d) => move(i, d)} />
                </Ctx.Provider>
              ) : (
                <SignedOutColumn
                  key={key}
                  {...props}
                  account={c.account!}
                  onSignIn={() => setAddingAccount({ handle: c.account!.handle })}
                />
              )
            })}
            {columns.length === 0 && <p className="splash muted">No columns. Add one with ＋.</p>}
          </div>
        </main>
        {media && <Lightbox media={media} onClose={() => setMedia(null)} />}
        <div id="waiting-posts" />
        {drafts.map(({ id, ...draft }) => (
          <Composer key={id} {...draft} onClose={() => setDrafts((all) => all.filter((d) => d.id !== id))} />
        ))}
        {adding && <AddColumn onAdd={(c) => setColumns((cols) => [...cols, c])} onClose={() => setAdding(false)} />}
        {settingsOpen && (
          <Settings
            accounts={signedIn}
            onAddAccount={() => setAddingAccount({ handle: '' })}
            sound={!muted}
            onSound={(on) => {
              setMuted(!on)
              setMutedState(!on)
            }}
            alerts={alerts}
            onAlerts={toggleAlerts}
            languages={languages}
            onLanguages={() => setChoosingLanguages(true)}
            shields={shields}
            onSpoilers={() => setChoosingSpoilers(true)}
            onExport={download}
            onImport={importFile}
            onSignOut={signOut}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {choosingLanguages && (
          <Languages chosen={languages} onSave={setLanguages} onClose={() => setChoosingLanguages(false)} />
        )}
        {choosingSpoilers && (
          <Spoilers shields={shields} onSave={setShields} onClose={() => setChoosingSpoilers(false)} />
        )}
        {asking && (
          <Login
            key={asking.did}
            accounts={accounts}
            account={asking}
            handle={asking.session.handle}
            expired
            onClose={several ? () => setPutOff((dids) => [...dids, asking.did]) : undefined}
            onSignOut={several ? () => signOut(asking) : undefined}
          />
        )}
        {addingAccount && !asking && (
          <Login accounts={accounts} handle={addingAccount.handle} onClose={() => setAddingAccount(null)} />
        )}
      </div>
    </Ctx.Provider>
  )
}
