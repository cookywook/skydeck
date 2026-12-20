import { useEffect, useMemo, useState } from 'react'
import type { AppBskyFeedDefs } from '@atproto/api'
import { Column } from './components/Column'
import { AddColumn, Composer, Languages, Login, Spoilers } from './components/Dialogs'
import { Settings } from './components/Settings'
import { Lightbox, type MediaView } from './components/Lightbox'
import { Ctx, useSessionStatus, type Session } from './hooks'
import type { ColumnConfig } from './lib/columns'
import { alertsEnabled, setAlertSpoilers, setAlertsEnabled } from './lib/alerts'
import { isMuted, setMuted } from './lib/chime'
import { defaultModerationOpts, loadModerationOpts, type AccountOverrides } from './lib/moderation'
import { exportedLanguages, loadLanguages, saveLanguages } from './lib/languages'
import { statusMessage } from './lib/session'
import { activeShields, exportedShields, loadShields, nextEnd, saveShields, type SpoilerShield } from './lib/spoilers'
import { exportColumns, loadColumns, parseColumns, saveApiKey, saveColumns } from './lib/settings'

const MODERATION_REFRESH_MS = 30 * 60_000

type Draft = { replyTo?: AppBskyFeedDefs.PostView; quote?: AppBskyFeedDefs.PostView }

export function App({ session }: { session: Session }) {
  const status = useSessionStatus(session)
  const [columns, setColumns] = useState<ColumnConfig[]>(() => loadColumns(localStorage))
  const [draft, setDraft] = useState<Draft | null>(null)
  const [adding, setAdding] = useState(false)
  const [choosingLanguages, setChoosingLanguages] = useState(false)
  const [languages, setLanguages] = useState<string[]>(() => loadLanguages(localStorage))
  const [choosingSpoilers, setChoosingSpoilers] = useState(false)
  const [shields, setShields] = useState<SpoilerShield[]>(() => loadShields(localStorage))
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [muted, setMutedState] = useState(isMuted)
  const [alerts, setAlertsState] = useState(alertsEnabled)
  const [media, setMedia] = useState<MediaView | null>(null)
  const [moderation, setModeration] = useState(() => defaultModerationOpts(session.did))
  const [accounts, setAccounts] = useState<AccountOverrides>(() => new Map())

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

  // Moderation settings are changed in Bluesky's own app, so they are re-read now and then.
  useEffect(() => {
    if (status !== 'ok') return
    let live = true
    const load = () =>
      loadModerationOpts(session.agent)
        .then((opts) => live && setModeration(opts))
        // Until they load, the cautious defaults stay in place.
        .catch(() => {})
    void load()
    const timer = setInterval(load, MODERATION_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [session, status])

  // Another window of the app signed in, out, or renewed the login.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'skydeck.session') void session.syncFromStore()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [session])

  const ctx = useMemo(
    () => ({
      session,
      compose: (replyTo?: AppBskyFeedDefs.PostView) => setDraft({ replyTo }),
      quote: (quote: AppBskyFeedDefs.PostView) => setDraft({ quote }),
      // Each column supplies its own; outside a column there is nowhere to show a thread.
      openThread: () => {},
      openProfile: () => {},
      viewMedia: setMedia,
      moderation,
      accounts,
      setAccount: (did: string, change: { muted?: boolean; blocking?: string }) =>
        setAccounts((old) => new Map(old).set(did, { ...old.get(did), ...change })),
      languages,
      spoilers: shields,
    }),
    [session, moderation, accounts, languages, shields],
  )

  if (status === 'loading') return <p className="splash muted">Connecting…</p>
  if (status === 'signed-out') return <Login session={session} />

  const move = (index: number, delta: -1 | 1) =>
    setColumns((cols) => {
      const to = index + delta
      if (to < 0 || to >= cols.length) return cols
      const next = [...cols]
      ;[next[index], next[to]] = [next[to], next[index]]
      return next
    })

  // Signing out also forgets the Anthropic key, so it is not left behind on a shared computer.
  const signOut = () => {
    saveApiKey(localStorage, '')
    setSettingsOpen(false)
    void session.logout()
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
    <Ctx.Provider value={ctx}>
      <div className="app">
        <nav className="sidebar">
          <button type="button" className="primary" aria-label="New post" onClick={() => setDraft({})}>
            <span aria-hidden="true">✎</span>
            <small aria-hidden="true">Post</small>
          </button>
          <button type="button" aria-label="Add column" onClick={() => setAdding(true)}>
            <span aria-hidden="true">＋</span>
            <small aria-hidden="true">Column</small>
          </button>
          <span className="spacer" />
          <button type="button" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
            <span aria-hidden="true">⚙</span>
            <small aria-hidden="true">Settings</small>
          </button>
        </nav>
        <main>
          {status === 'offline' && (
            <div className="banner" role="alert">
              {statusMessage(status)}
            </div>
          )}
          <div className="columns">
            {columns.map((c, i) => (
              <Column
                key={c.id}
                config={c}
                onMove={(d) => move(i, d)}
                onRemove={() => setColumns((cols) => cols.filter((x) => x.id !== c.id))}
              />
            ))}
            {columns.length === 0 && <p className="splash muted">No columns. Add one with ＋.</p>}
          </div>
        </main>
        {media && <Lightbox media={media} onClose={() => setMedia(null)} />}
        {draft && <Composer replyTo={draft.replyTo} quote={draft.quote} onClose={() => setDraft(null)} />}
        {adding && <AddColumn onAdd={(c) => setColumns((cols) => [...cols, c])} onClose={() => setAdding(false)} />}
        {settingsOpen && (
          <Settings
            handle={session.handle}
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
        {status === 'expired' && <Login session={session} expired />}
      </div>
    </Ctx.Provider>
  )
}
