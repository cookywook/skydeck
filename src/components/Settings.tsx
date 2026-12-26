import { useRef, useState, type ReactNode } from 'react'
import { Modal } from './Dialogs'
import type { Account } from '../hooks'
import { alertsSupported } from '../lib/alerts'
import { languageName } from '../lib/languages'
import { needsSignIn } from '../lib/session'
import { loadApiKey, saveApiKey } from '../lib/settings'
import type { SpoilerShield } from '../lib/spoilers'

interface SettingsProps {
  accounts: readonly Account[]
  onAddAccount(): void
  sound: boolean
  onSound(on: boolean): void
  alerts: boolean
  /** Resolves to a message when the browser would not allow alerts. */
  onAlerts(on: boolean): Promise<string>
  languages: readonly string[]
  onLanguages(): void
  shields: readonly SpoilerShield[]
  onSpoilers(): void
  onExport(): void
  /** Resolves to a message when the file could not be read. */
  onImport(file: File): Promise<string>
  onSignOut(account: Account): void
  onClose(): void
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  )
}

/**
 * Every option that is not about writing or adding a column, in one place with words beside it.
 * The sidebar used to hold a bare icon for each, and they were hard to tell apart.
 */
export function Settings(props: SettingsProps) {
  const { accounts, languages, shields } = props
  const [alertNote, setAlertNote] = useState('')
  const [importNote, setImportNote] = useState('')
  const [hasKey, setHasKey] = useState(() => !!loadApiKey(localStorage))
  const fileInput = useRef<HTMLInputElement>(null)

  return (
    <Modal title="Settings" onClose={props.onClose}>
      <Section title="Notifications">
        <label className="check">
          <input type="checkbox" checked={props.sound} onChange={(e) => props.onSound(e.target.checked)} />
          Play a sound for new notifications
        </label>
        {alertsSupported() && (
          <label className="check">
            <input
              type="checkbox"
              checked={props.alerts}
              onChange={async (e) => setAlertNote(await props.onAlerts(e.target.checked))}
            />
            Show desktop alerts
          </label>
        )}
        {alertNote && (
          <p className="error small" role="alert">
            {alertNote}
          </p>
        )}
      </Section>

      <Section title="Languages">
        <div className="setting-row">
          <p className="muted">
            {languages.length
              ? `Feeds and searches show ${languages.map(languageName).join(', ')}.`
              : 'Feeds and searches show every language.'}
          </p>
          <button type="button" onClick={props.onLanguages}>
            Choose…
          </button>
        </div>
      </Section>

      <Section title="Spoilers">
        <div className="setting-row">
          <p className="muted">
            {shields.length ? `Hiding spoilers for ${shields.map((s) => s.topic).join(', ')}.` : 'No spoilers hidden.'}
          </p>
          <button type="button" onClick={props.onSpoilers}>
            {shields.length ? 'Change…' : 'Hide spoilers…'}
          </button>
        </div>
      </Section>

      <Section title="Alt text">
        <div className="setting-row">
          <p className="muted">
            {hasKey
              ? 'Your Anthropic API key is kept in this browser, for writing alt text with ✨.'
              : 'Add an Anthropic API key from ✨ beside an image’s alt text in the composer.'}
          </p>
          {hasKey && (
            <button
              type="button"
              onClick={() => {
                saveApiKey(localStorage, '')
                setHasKey(false)
              }}
            >
              Forget key
            </button>
          )}
        </div>
      </Section>

      <Section title="Copy to another device">
        <p className="muted">Your columns, languages and spoiler shields, as a file.</p>
        <div className="buttons start">
          <button type="button" onClick={props.onExport}>
            Export to a file
          </button>
          <button type="button" onClick={() => fileInput.current?.click()}>
            Import from a file
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label="Settings file"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) setImportNote(await props.onImport(file))
          }}
        />
        {importNote && (
          <p className="error small" role="alert">
            {importNote}
          </p>
        )}
      </Section>

      <Section title={accounts.length > 1 ? 'Accounts' : 'Account'}>
        {accounts.map((a, i) => (
          <div key={a.did} className="setting-row">
            <p className="muted">
              {accounts.length === 1 ? 'Signed in as ' : ''}@{a.session.handle}
              {accounts.length > 1 && i === 0 && ' (new posts start here)'}
              {needsSignIn(a) && <span className="error"> · needs signing in again</span>}
            </p>
            <button
              type="button"
              aria-label={accounts.length > 1 ? `Sign out @${a.session.handle}` : undefined}
              onClick={() => props.onSignOut(a)}
            >
              Sign out
            </button>
          </div>
        ))}
        <div className="buttons start">
          <button type="button" onClick={props.onAddAccount}>
            Add another account…
          </button>
        </div>
      </Section>

      <div className="buttons">
        <button type="button" className="primary" onClick={props.onClose}>
          Done
        </button>
      </div>
    </Modal>
  )
}
