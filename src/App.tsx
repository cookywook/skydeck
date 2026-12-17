import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppBskyFeedDefs } from '@atproto/api'
import { Column } from './components/Column'
import { AddColumn, Composer, Languages, Login, Spoilers } from './components/Dialogs'
import { Lightbox, type MediaView } from './components/Lightbox'
import { Ctx, useSessionStatus, type Session } from './hooks'
import type { ColumnConfig } from './lib/columns'
import { alertsEnabled, alertsSupported, setAlertSpoilers, setAlertsEnabled } from './lib/alerts'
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
  const [notice, setNotice] = useState('')
  const [muted, setMutedState] = useState(isMuted)
  const [alerts, setAlertsState] = useState(alertsEnabled)
  const [media, setMedia] = useState<MediaView | null>(null)
  const [moderation, setModeration] = useState(() => defaultModerationOpts(session.did))
  const [accounts, setAccounts] = useState<AccountOverrides>(() => new Map())
  const fileInput = useRef<HTMLInputElement>(null)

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

  const importFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const text = await file.text()
      setColumns(parseColumns(text))
      // Files exported before language filters existed leave the current choice alone.
      const langs = exportedLanguages(text)
      if (langs) setLanguages(langs)
      const spoilers = exportedShields(text)
      if (spoilers) setShields(spoilers)
      setNotice('')
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Could not read that file.')
    }
  }

  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <nav className="sidebar">
          <button type="button" className="primary" title="New post" onClick={() => setDraft({})}>
            ✎
          </button>
          <button type="button" title="Add column" onClick={() => setAdding(true)}>
            ＋
          </button>
          <button
            type="button"
            title={muted ? 'Notification sound is off' : 'Notification sound is on'}
            aria-pressed={!muted}
            className={muted ? 'dim' : ''}
            onClick={() => {
              setMuted(!muted)
              setMutedState(!muted)
            }}
          >
            {muted ? '🔕' : '🔔'}
          </button>
          <button
            type="button"
            title={languages.length ? `Feeds and searches show: ${languages.join(', ')}` : 'Feeds and searches show every language'}
            aria-label="Languages"
            className={languages.length ? '' : 'dim'}
            onClick={() => setChoosingLanguages(true)}
          >
            🌐
          </button>
          <button
            type="button"
            title={
              shields.length
                ? `Hiding spoilers for: ${shields.map((s) => s.topic).join(', ')}`
                : 'Hide spoilers for a topic'
            }
            aria-label="Spoilers"
            className={shields.length ? '' : 'dim'}
            onClick={() => setChoosingSpoilers(true)}
          >
            🛡
          </button>
          {alertsSupported() && (
            <button
              type="button"
              title={alerts ? 'Desktop alerts are on' : 'Desktop alerts are off'}
              aria-pressed={alerts}
              className={alerts ? '' : 'dim'}
              onClick={async () => {
                const on = await setAlertsEnabled(!alerts)
                setAlertsState(on)
                if (!alerts && !on)
                  setNotice('Your browser is blocking notifications for this site. Allow them in its site settings, then try again.')
                else setNotice('')
              }}
            >
              💬
            </button>
          )}
          <span className="spacer" />
          <button type="button" title="Export columns to a file" onClick={download}>
            ⤓
          </button>
          <button type="button" title="Import columns from a file" onClick={() => fileInput.current?.click()}>
            ⤒
          </button>
          <button type="button" title={`Sign out @${session.handle}`} onClick={signOut}>
            ⏻
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              void importFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </nav>
        <main>
          {(status === 'offline' || notice) && (
            <div className="banner" role="alert">
              {notice || statusMessage(status)}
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
