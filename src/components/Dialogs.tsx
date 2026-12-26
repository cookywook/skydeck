import { useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { RichText, type AppBskyActorDefs, type AppBskyFeedDefs } from '@atproto/api'
import { useApp, type Account, type Accounts } from '../hooks'
import { findList, myLists, parseFeedRef, parseListRef, type ColumnConfig, type ListChoice } from '../lib/columns'
import { MAX_IMAGES, postEmbed, prepareImage, type PreparedImage } from '../lib/images'
import { BLUESKY_SERVICE, serviceHost } from '../lib/service'
import { loadApiKey, newId, saveApiKey } from '../lib/settings'
import { cleanLanguages, COMMON_LANGUAGES, languageName } from '../lib/languages'
import { splitWords, type SpoilerShield } from '../lib/spoilers'
import { blockAccount, REPORT_DETAILS_MAX, REPORT_REASONS, reportPost, type ReportReason } from '../lib/report'
import { isVideo, VIDEO_ACCEPT, videoProblem } from '../lib/video'
import { Avatar, displayName } from './PostCard'
import { useVideoDraft, VideoAttachment, WaitingPost } from './VideoAttachment'

const MAX_GRAPHEMES = 300

const SELF_HOSTED_HELP = 'https://github.com/cookywook/skydeck#accounts-on-a-self-hosted-server'

function errorText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Something went wrong.'
}

const openModals: object[] = []

/** Escape calls `onClose` only for the topmost open dialog or preview. */
export function useEscape(onClose?: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const id = {}
    openModals.push(id)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openModals.at(-1) === id) close.current?.()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      openModals.splice(openModals.indexOf(id), 1)
      window.removeEventListener('keydown', onKey)
    }
  }, [])
}

interface ModalProps {
  title: string
  onClose?: () => void
  /** Files dropped onto the dialog. */
  onFiles?: (files: File[]) => void
  children: ReactNode
}

export function Modal({ title, onClose, onFiles, children }: ModalProps) {
  useEscape(onClose)
  const takesFiles = (e: DragEvent) => !!onFiles && e.dataTransfer.types.includes('Files')
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div
        className="modal"
        role="dialog"
        aria-label={title}
        onDragOver={(e) => takesFiles(e) && e.preventDefault()}
        onDrop={(e) => {
          if (!takesFiles(e)) return
          e.preventDefault()
          onFiles!([...e.dataTransfer.files])
        }}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

interface LoginProps {
  accounts: Accounts
  /** The account to sign in to again. */
  account?: Account
  /** A handle to start from. */
  handle?: string
  /** Its login lapsed while the deck was running. */
  expired?: boolean
  /** Offered when the deck is usable without this sign-in. */
  onClose?(): void
  /** Removes the account instead. */
  onSignOut?(): void
}

export function Login({ accounts, account, handle: known = '', expired, onClose, onSignOut }: LoginProps) {
  const [handle, setHandle] = useState(known)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await accounts.signIn(handle.trim().replace(/^@/, ''), password, account)
      // The prompt for a lapsed login goes by itself once that account is back; closing it means "not now".
      if (!expired) onClose?.()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const looksLikeAppPassword = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/.test(password)
  const onBluesky = __SKYDECK_SERVICE__ === BLUESKY_SERVICE
  // A self-hosted account is refused with the same message as a wrong password,
  // so after a failure say where this copy signs in, unless the handle is plainly Bluesky's.
  const mightBeSelfHosted = onBluesky && !!error && !/\.bsky\.social$/i.test(handle.trim())

  return (
    <Modal title={expired ? 'Sign in again' : 'Sign in to Bluesky'} onClose={busy ? undefined : onClose}>
      {expired && (
        <p className="error">
          {accounts.list.length > 1
            ? `The login for @${known} expired, so the columns have stopped updating for that account.`
            : 'Your Bluesky login expired, so the columns have stopped updating.'}
        </p>
      )}
      <form onSubmit={submit}>
        {!onBluesky && (
          <p className="muted small">
            Signs in to <strong>{serviceHost(__SKYDECK_SERVICE__)}</strong>.
          </p>
        )}
        <label>
          Handle
          <input
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="you.bsky.social"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        </label>
        <label>
          App password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="xxxx-xxxx-xxxx-xxxx"
            autoComplete="current-password"
            required
          />
        </label>
        <p className="muted small">
          Use an{' '}
          <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noreferrer noopener">
            app password
          </a>
          , not your main password. It is sent only to {onBluesky ? 'Bluesky' : 'that server'} and is not
          stored; this browser keeps the login token {onBluesky ? 'Bluesky' : 'it'} returns.
        </p>
        {password && !looksLikeAppPassword && (
          <p className="error small">That does not look like an app password (xxxx-xxxx-xxxx-xxxx).</p>
        )}
        {error && <p className="error">{error}</p>}
        {mightBeSelfHosted && (
          <p className="muted small">
            This copy of skydeck signs in only to accounts hosted by Bluesky. If yours is on another server,{' '}
            <a href={SELF_HOSTED_HELP} target="_blank" rel="noreferrer noopener">
              build a copy for that server
            </a>
            .
          </p>
        )}
        <div className="buttons">
          {onSignOut && (
            <button type="button" className="show-all" onClick={onSignOut} disabled={busy}>
              Sign out of this account
            </button>
          )}
          {onClose && (
            <button type="button" onClick={onClose} disabled={busy}>
              {expired ? 'Not now' : 'Cancel'}
            </button>
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

/** Chooses which account to act as. Draws nothing while there is only one. */
export function AccountPicker({ label, value, onChange, disabled }: {
  label: string
  value: string
  onChange(did: string): void
  disabled?: boolean
}) {
  const { signedIn } = useApp()
  if (signedIn.length < 2) return null
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {signedIn.map((a) => (
          <option key={a.did} value={a.did}>
            @{a.session.handle}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Which account a dialog acts as, starting from `initial` or the main account. */
function useChosenAccount(initial?: string) {
  const { signedIn } = useApp()
  const [did, setDid] = useState(initial)
  return [signedIn.find((a) => a.did === did) ?? signedIn[0], setDid] as const
}

/** How long the corner of the deck says that a waiting post has gone out. */
const POSTED_MS = 5_000

interface ComposerProps {
  /** The account to start from: for a reply or quote, the one whose column it was opened in. */
  from?: string
  replyTo?: AppBskyFeedDefs.PostView
  /** A post to quote: it is embedded below the new post's text. */
  quote?: AppBskyFeedDefs.PostView
  onClose(): void
}

function PostPreview({ post }: { post: AppBskyFeedDefs.PostView }) {
  return (
    <div className="quote">
      <div className="byline">
        <Avatar author={post.author} small />
        <strong>{displayName(post.author)}</strong>
        <span className="muted">@{post.author.handle}</span>
      </div>
      <div className="body muted">{(post.record as { text?: string }).text}</div>
    </div>
  )
}

const MAX_ALT = 2000

interface Attachment extends PreparedImage {
  id: string
  /** The position it was picked in; images finish preparing in any order. */
  order: number
  /** An object URL for the thumbnail. */
  url: string
  alt: string
}

export function Composer({ from, replyTo, quote, onClose }: ComposerProps) {
  const { signedIn } = useApp()
  const [account, setAccount] = useChosenAccount(from)
  const { session } = account
  const [text, setText] = useState('')
  const [images, setImages] = useState<Attachment[]>([])
  const [preparing, setPreparing] = useState(0)
  const [describing, setDescribing] = useState<string[]>([])
  const [apiKey, setApiKey] = useState(() => loadApiKey(localStorage))
  /** The image waiting on an API key before it can be described. */
  const [needsKey, setNeedsKey] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  /** Whether the key form is open to replace or remove a saved key. */
  const [editingKey, setEditingKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { video, ...videoDraft } = useVideoDraft(session.agent)
  /** Set to the posting account once Post is pressed with the video still on its way: the dialog closes and the post follows. */
  const [waitingAs, setWaitingAs] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const left = MAX_GRAPHEMES - new RichText({ text }).graphemeLength
  const slots = MAX_IMAGES - images.length - preparing
  // Counted outside React state so two pastes in quick succession cannot both claim the last slot.
  const claimed = useRef(0)
  const picked = useRef(0)
  const dirty = text.trim().length > 0 || images.length > 0 || preparing > 0 || !!video
  /** Closing by Escape, Cancel or a click outside asks first if there is something to lose. */
  const close = () => {
    if (!dirty || window.confirm('Discard this post?')) onClose()
  }
  // A quote, images or a video can go out with no text of their own, as in the Bluesky app.
  const hasContent = text.trim().length > 0 || !!quote || images.length > 0 || !!video
  // A video still on its way makes the post wait for it; one that failed has to be dealt with first.
  const canSend = !busy && !preparing && !describing.length && !video?.error && hasContent && left >= 0

  const urls = useRef<string[]>([])
  urls.current = images.map((img) => img.url)
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const attach = async (files: File[]) => {
    const wanted = files.filter((f) => f.type.startsWith('image/'))
    const videos = files.filter(isVideo)
    if (!wanted.length && !videos.length) return
    if (videos.length) {
      // Bluesky posts hold images or a video, never both.
      if (wanted.length || claimed.current) return setError('A post can have images or a video, not both.')
      if (video || videos.length > 1) return setError('A post can have only one video.')
      setError('')
      return videoDraft.add(videos[0])
    }
    if (video) return setError('A post can have images or a video, not both.')
    const free = Math.max(MAX_IMAGES - claimed.current, 0)
    setError(wanted.length > free ? `A post can have at most ${MAX_IMAGES} images.` : '')
    const taken = wanted.slice(0, free).map((file) => ({ file, order: picked.current++ }))
    claimed.current += taken.length
    setPreparing((n) => n + taken.length)
    await Promise.all(
      taken.map(async ({ file, order }) => {
        try {
          const prepared = await prepareImage(file)
          const url = URL.createObjectURL(prepared.blob)
          setImages((list) =>
            [...list, { ...prepared, id: newId(), order, url, alt: '' }].sort((a, b) => a.order - b.order),
          )
        } catch (err) {
          claimed.current--
          setError(errorText(err))
        } finally {
          setPreparing((n) => n - 1)
        }
      }),
    )
  }

  const remove = (id: string) => {
    const gone = images.find((img) => img.id === id)
    if (!gone) return
    claimed.current--
    URL.revokeObjectURL(gone.url)
    setImages((list) => list.filter((img) => img.id !== id))
  }

  const setAlt = (id: string, alt: string) =>
    setImages((list) => list.map((img) => (img.id === id ? { ...img, alt } : img)))

  const describe = async (id: string, key = apiKey) => {
    const img = images.find((i) => i.id === id)
    if (!img) return
    if (!key) {
      setNeedsKey(id)
      return
    }
    setError('')
    setDescribing((ids) => [...ids, id])
    try {
      // The Anthropic SDK is only loaded once someone asks for alt text.
      const { describeImage } = await import('../lib/alttext')
      // Typing is held to the limit by the box itself; a generated description has to be cut to it.
      setAlt(id, (await describeImage(key, img.blob, text)).slice(0, MAX_ALT))
    } catch (err) {
      if (err instanceof Error && err.name === 'BadKeyError') {
        saveApiKey(localStorage, '')
        setApiKey('')
        setNeedsKey(id)
      }
      setError(errorText(err))
    } finally {
      setDescribing((ids) => ids.filter((i) => i !== id))
    }
  }

  const saveKey = (e: FormEvent) => {
    e.preventDefault()
    const key = keyDraft.trim()
    if (!key) return
    saveApiKey(localStorage, key)
    setApiKey(key)
    setKeyDraft('')
    setNeedsKey(null)
    setEditingKey(false)
    if (needsKey) describe(needsKey, key)
  }

  const closeKeyForm = () => {
    setNeedsKey(null)
    setEditingKey(false)
    setKeyDraft('')
  }

  const removeKey = () => {
    saveApiKey(localStorage, '')
    setApiKey('')
    closeKeyForm()
  }

  const send = async () => {
    if (!canSend) return
    if (video && !video.blob) {
      // Held to this account even if the deck's main account changes meanwhile.
      setAccount(account.did)
      setError('')
      return setWaitingAs(account.did)
    }
    setBusy(true)
    setError('')
    try {
      // Says plainly when the chosen account needs signing in to again.
      await session.ensure()
      const rt = new RichText({ text: text.trim() })
      await rt.detectFacets(session.agent)
      const parent = replyTo && { uri: replyTo.uri, cid: replyTo.cid }
      // A reply to a reply keeps the original thread root.
      const root = (replyTo?.record as { reply?: { root?: { uri: string; cid: string } } } | undefined)?.reply?.root
      const uploaded = await Promise.all(
        images.map(async (img) => {
          const res = await session.agent.uploadBlob(img.blob, { encoding: img.blob.type })
          return { ...img, blob: res.data.blob }
        }),
      )
      await session.agent.post({
        text: rt.text,
        facets: rt.facets,
        reply: parent && { root: root ?? parent, parent },
        embed: postEmbed(uploaded, quote, video?.blob && { ...video, blob: video.blob }),
        langs: [navigator.language.split('-')[0]],
      })
      if (waitingAs) setSent(true)
      else onClose()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  // Signing the account out must not send the post from whichever account is left.
  const accountGone = !!waitingAs && waitingAs !== account.did
  const videoReady = !!video?.blob
  useEffect(() => {
    if (waitingAs && !accountGone && videoReady) void send()
  }, [waitingAs, accountGone, videoReady])

  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(onClose, POSTED_MS)
    return () => clearTimeout(timer)
  }, [sent])

  // Closing the page would lose the post, so the browser asks first.
  const unsent = !!waitingAs && !sent
  useEffect(() => {
    if (!unsent) return
    const ask = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [unsent])

  if (waitingAs && video) {
    const problem = accountGone ? 'The account it was for is no longer signed in here.' : video.error || error
    return (
      <WaitingPost
        video={video}
        text={text}
        from={signedIn.length > 1 && !accountGone ? session.handle : undefined}
        stage={sent ? 'sent' : busy ? 'sending' : 'waiting'}
        error={problem}
        onRetry={accountGone || videoProblem(video.file, video) ? undefined : video.error ? videoDraft.retry : send}
        onEdit={() => setWaitingAs(null)}
        onCancel={close}
      />
    )
  }

  return (
    <Modal
      title={replyTo ? 'Reply' : quote ? 'Quote post' : 'New post'}
      onClose={busy ? undefined : close}
      onFiles={busy ? undefined : attach}
    >
      <AccountPicker label={replyTo ? 'Reply as' : 'Post as'} value={account.did} onChange={setAccount} disabled={busy} />
      {replyTo && <PostPreview post={replyTo} />}
      <textarea
        autoFocus
        rows={6}
        value={text}
        placeholder={replyTo ? 'Write your reply' : quote ? 'Add a comment' : "What's up?"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && send()}
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (files.some((f) => f.type.startsWith('image/') || isVideo(f))) {
            e.preventDefault()
            attach(files)
          }
        }}
      />
      {(images.length > 0 || preparing > 0) && (
        <div className="attachments">
          {images.map((img) => (
            <div key={img.id} className="attachment">
              <div className="thumb">
                <img src={img.url} alt="" />
                <button type="button" title="Remove image" onClick={() => remove(img.id)} disabled={busy}>
                  ×
                </button>
              </div>
              <div className="alt">
                <textarea
                  rows={2}
                  value={img.alt}
                  onChange={(e) => setAlt(img.id, e.target.value)}
                  placeholder={describing.includes(img.id) ? 'Describing…' : 'Alt text'}
                  aria-label="Alt text"
                  maxLength={MAX_ALT}
                  disabled={busy || describing.includes(img.id)}
                />
                <button
                  type="button"
                  title="Write alt text with Claude"
                  onClick={() => describe(img.id)}
                  disabled={busy || describing.includes(img.id)}
                >
                  ✨
                </button>
              </div>
            </div>
          ))}
          {Array.from({ length: preparing }, (_, i) => (
            <div key={`preparing-${i}`} className="attachment">
              <div className="thumb muted">…</div>
            </div>
          ))}
        </div>
      )}
      {video && (
        <VideoAttachment
          video={video}
          maxAlt={MAX_ALT}
          disabled={busy}
          onAlt={videoDraft.setAlt}
          onRemove={videoDraft.remove}
          onRetry={videoDraft.retry}
        />
      )}
      {apiKey && !needsKey && !editingKey && (
        <p className="muted small">
          <button type="button" className="link" onClick={() => setEditingKey(true)}>
            Change API key
          </button>
        </p>
      )}
      {(needsKey || editingKey) && (
        <form className="api-key" onSubmit={saveKey}>
          <label>
            Anthropic API key
            <input
              type="password"
              autoFocus
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder="sk-ant-…"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="muted small">
            Alt text is written by Claude using your own{' '}
            <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer noopener">
              API key
            </a>
            , billed to you. The key stays in this browser, and images go straight to Anthropic.
          </p>
          <div className="buttons">
            {editingKey && apiKey && (
              <button type="button" onClick={removeKey}>
                Remove key
              </button>
            )}
            <button type="button" onClick={closeKeyForm}>
              {editingKey ? 'Cancel' : 'Not now'}
            </button>
            <button type="submit" className="primary" disabled={!keyDraft.trim()}>
              {needsKey ? 'Save and describe' : 'Save key'}
            </button>
          </div>
        </form>
      )}
      {quote && <PostPreview post={quote} />}
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        <input
          ref={picker}
          type="file"
          accept={`image/*,${VIDEO_ACCEPT}`}
          multiple
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className="add-image"
          onClick={() => picker.current?.click()}
          disabled={busy || slots <= 0 || !!video}
          title="Add images or a video (or paste or drop them)"
        >
          🖼 Image or video
        </button>
        <span className={left < 0 ? 'error' : 'muted'}>{left}</span>
        <button type="button" onClick={close} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={send} disabled={!canSend} title="⌘/Ctrl + Enter">
          {busy ? 'Posting…' : replyTo ? 'Reply' : 'Post'}
        </button>
      </div>
    </Modal>
  )
}

export function AddColumn({ onAdd: add, onClose }: { onAdd(c: ColumnConfig): void; onClose(): void }) {
  const [account, setAccount] = useChosenAccount()
  const { session } = account
  const onAdd = (c: ColumnConfig) => add({ ...c, account: { did: account.did, handle: session.handle } })
  const [kind, setKind] = useState<ColumnConfig['kind']>('search')
  const [value, setValue] = useState('')
  /** The person's own lists, once asked for; null until Bluesky answers. */
  const [lists, setLists] = useState<ListChoice[] | null>(null)
  const [listsFailed, setListsFailed] = useState(false)
  /** The chosen list's address, or '' to paste a link instead. */
  const [listUri, setListUri] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (kind !== 'list') return
    let live = true
    setLists(null)
    setListsFailed(false)
    session
      .ensure()
      .then(() => myLists(session.agent))
      .then((found) => {
        if (!live) return
        setLists(found)
        setListUri(found[0]?.uri ?? '')
      })
      .catch(() => {
        // A link still works, so failing to fetch the choices does not block adding a list.
        if (!live) return
        setLists([])
        setListUri('')
        setListsFailed(true)
      })
    return () => {
      live = false
    }
  }, [kind, session])

  const needsText = kind === 'search' || kind === 'feed' || (kind === 'list' && !!lists && !listUri)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const id = newId()
      if (kind === 'home') onAdd({ id, kind, title: 'Home' })
      else if (kind === 'notifications') onAdd({ id, kind, title: 'Notifications' })
      else if (kind === 'search') onAdd({ id, kind, title: value.trim(), query: value.trim() })
      else {
        const agent = session.agent
        const resolve = async (handle: string) => (await agent.resolveHandle({ handle })).data.did
        if (kind === 'list') {
          const own = lists?.find((l) => l.uri === listUri)
          const list = own ?? (await findList(agent, await parseListRef(value, resolve)))
          onAdd({ id, kind, title: list.name, list: list.uri })
          onClose()
          return
        }
        const feed = await parseFeedRef(value, resolve)
        const info = await agent.app.bsky.feed.getFeedGenerator({ feed })
        onAdd({ id, kind, title: info.data.view.displayName, feed })
      }
      onClose()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Add column" onClose={onClose}>
      <form onSubmit={submit}>
        <label>
          Type
          <select value={kind} onChange={(e) => setKind(e.target.value as ColumnConfig['kind'])}>
            <option value="search">Search</option>
            <option value="feed">Feed</option>
            <option value="list">List</option>
            <option value="home">Home timeline</option>
            <option value="notifications">Notifications</option>
          </select>
        </label>
        <AccountPicker label="Account" value={account.did} onChange={setAccount} />
        {kind === 'list' && !lists && <p className="muted">Loading your lists…</p>}
        {kind === 'list' && listsFailed && (
          <p className="muted">Your own lists could not be loaded, but you can paste a link to one.</p>
        )}
        {kind === 'list' && !!lists?.length && (
          <label>
            List
            <select value={listUri} onChange={(e) => setListUri(e.target.value)}>
              {lists.map((l) => (
                <option key={l.uri} value={l.uri}>
                  {l.name}
                </option>
              ))}
              <option value="">Another list, by link…</option>
            </select>
          </label>
        )}
        {needsText && (
          <label>
            {kind === 'search' ? 'Search for' : kind === 'list' ? 'List link' : 'Feed link'}
            <input
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={
                kind === 'search' ? 'words or #hashtag' : `https://bsky.app/profile/…/${kind === 'list' ? 'lists' : 'feed'}/…`
              }
              required
            />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || (kind === 'list' && !lists)}>
            Add
          </button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Chooses which languages feed and search columns show. Bluesky keeps its own choice in its app
 * rather than in your account, so it cannot be read from there and is chosen again here.
 */
export function Languages({ chosen, onSave, onClose }: { chosen: readonly string[]; onSave(l: string[]): void; onClose(): void }) {
  const [picked, setPicked] = useState<string[]>([...chosen])
  const [other, setOther] = useState('')
  // Codes chosen earlier that are not in the usual list still get a box, so they can be unticked,
  // and it stays there once unticked in case that was a slip.
  const offered = [...COMMON_LANGUAGES, ...chosen.filter((l) => !COMMON_LANGUAGES.includes(l))]
  const toggle = (code: string, on: boolean) =>
    setPicked((p) => (on ? [...p.filter((l) => l !== code), code] : p.filter((l) => l !== code)))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSave(cleanLanguages([...picked, ...other.split(/[\s,]+/)]))
    onClose()
  }

  return (
    <Modal title="Languages" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted">
          Feed and search columns show only posts in the languages ticked here. A post that does not say its
          language is judged by its text, and kept when that is too short to tell. Home, lists and Notifications show
          everything. Tick none to see every language.
        </p>
        <div className="languages">
          {offered.map((code) => (
            <label key={code} className="check">
              <input type="checkbox" checked={picked.includes(code)} onChange={(e) => toggle(code, e.target.checked)} />
              {languageName(code)}
            </label>
          ))}
        </div>
        <label>
          Other languages
          <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="codes such as gd, eu" />
        </label>
        <div className="buttons">
          <button type="button" className="show-all" onClick={() => setPicked([])}>
            Show all
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}

const DAY = 24 * 60 * 60_000

/** How long a new shield lasts. A month covers most of a film's first run in cinemas. */
const SPOILER_SPANS = [
  { label: '3 days', days: 3 },
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
  { label: '1 month', days: 30 },
  { label: '3 months', days: 91 },
]

function endDate(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/**
 * Hides spoilers for a topic until a date. Bluesky's own muted words can expire too, but they hide
 * posts without saying why; here a post is folded with the topic named, and can be opened on purpose.
 */
export function Spoilers({
  shields,
  onSave,
  onClose,
}: {
  shields: readonly SpoilerShield[]
  onSave(s: SpoilerShield[]): void
  onClose(): void
}) {
  const [topic, setTopic] = useState('')
  const [words, setWords] = useState('')
  const [days, setDays] = useState(30)

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!topic.trim()) return
    onSave([...shields, { id: newId(), topic: topic.trim(), words: splitWords(words), until: Date.now() + days * DAY }])
    setTopic('')
    setWords('')
  }

  const extend = (id: string, by: number) =>
    onSave(shields.map((s) => (s.id === id ? { ...s, until: Math.max(s.until, Date.now()) + by * DAY } : s)))

  return (
    <Modal title="Spoilers" onClose={onClose}>
      <p className="muted">
        Posts that mention a topic here, in their text, image descriptions, link previews or a quoted post, are folded
        in every column and thread until the date shown. Each one says which topic it may spoil, and Show opens it.
      </p>
      {shields.length > 0 && (
        <ul className="shields">
          {shields.map((s) => (
            <li key={s.id}>
              <div>
                <strong>{s.topic}</strong>
                {s.words.length > 0 && <span className="muted"> · {s.words.join(', ')}</span>}
                <div className="muted">Until {endDate(s.until)}</div>
              </div>
              <button type="button" title="Keep hiding for another week" onClick={() => extend(s.id, 7)}>
                +1 week
              </button>
              <button type="button" onClick={() => onSave(shields.filter((x) => x.id !== s.id))}>
                Stop
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add}>
        <label>
          Topic
          <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Avengers: Doomsday" required />
        </label>
        <label>
          Other words that give it away
          <input
            value={words}
            onChange={(e) => setWords(e.target.value)}
            placeholder="Doomsday, Doctor Doom, #MCU"
          />
        </label>
        <p className="muted small">
          Separate them with commas. Whole words only, so “Doom” does not catch “doomscrolling”. A phrase also matches
          as a hashtag, so “Avengers Doomsday” catches #AvengersDoomsday.
        </p>
        <label>
          For
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {SPOILER_SPANS.map((o) => (
              <option key={o.days} value={o.days}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="buttons">
          <button type="button" onClick={onClose}>
            Done
          </button>
          <button type="submit" className="primary" disabled={!topic.trim()}>
            Hide spoilers
          </button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * Asks before blocking, since a block also cuts the other person off from you. Their
 * posts leave the columns as soon as it is confirmed, and come back if Bluesky refuses.
 */
export function BlockDialog({ author, onClose }: { author: AppBskyActorDefs.ProfileViewBasic; onClose(): void }) {
  const { session, setAccount } = useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const block = async () => {
    if (!session.did) return
    setBusy(true)
    setError('')
    setAccount(author.did, { blocking: 'pending' })
    try {
      setAccount(author.did, { blocking: await blockAccount(session.agent, session.did, author.did) })
      onClose()
    } catch (err) {
      setAccount(author.did, { blocking: author.viewer?.blocking })
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Modal title={`Block @${author.handle}?`} onClose={onClose}>
      <p>
        Neither of you will see the other’s posts, and they cannot reply to you or follow you. You can unblock them
        from their profile.
      </p>
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="danger" disabled={busy} onClick={block}>
          Block
        </button>
      </div>
    </Modal>
  )
}

/**
 * Asks before deleting, since Bluesky has no way to bring a post back. `owner` is the account that
 * wrote it, which need not be the one whose column it is in. The post stays on screen until
 * Bluesky has confirmed, so it never looks deleted when it is still public.
 */
export function DeletePostDialog({ post, owner, onClose }: { post: AppBskyFeedDefs.PostView; owner: Account; onClose(): void }) {
  const { postDeleted } = useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const remove = async () => {
    setBusy(true)
    setError('')
    try {
      await owner.session.ensure()
      await owner.session.agent.deletePost(post.uri)
      onClose()
      postDeleted(post.uri)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Delete this post?" onClose={onClose}>
      <PostPreview post={post} />
      <p>It will be deleted from @{owner.session.handle} on Bluesky. This cannot be undone.</p>
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="danger" disabled={busy} onClick={remove}>
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Modal>
  )
}

/** Reports a post to Bluesky's moderation team. */
export function ReportDialog({ post, onClose }: { post: AppBskyFeedDefs.PostView; onClose(): void }) {
  const { session } = useApp()
  const [reason, setReason] = useState<ReportReason>()
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!reason) return
    setBusy(true)
    setError('')
    try {
      await reportPost(session.agent, post, reason, details)
      setSent(true)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <Modal title="Report sent" onClose={onClose}>
        <p>Thank you. Bluesky’s moderators will look at the post.</p>
        <div className="buttons">
          <button type="button" className="primary" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title="Report post" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted small">
          Post by @{post.author.handle}. The report goes to Bluesky’s moderators; @{post.author.handle} is not told who sent it.
        </p>
        <fieldset className="reasons">
          <legend>Why are you reporting it?</legend>
          {REPORT_REASONS.map((r) => (
            <label key={r.type} className="reason">
              <input type="radio" name="reason" value={r.type} checked={reason === r.type} onChange={() => setReason(r.type)} />
              <span>
                {r.label}
                <span className="muted small">{r.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label>
          Details (optional)
          <textarea rows={3} maxLength={REPORT_DETAILS_MAX} value={details} onChange={(e) => setDetails(e.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="buttons">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !reason}>
            Send report
          </button>
        </div>
      </form>
    </Modal>
  )
}
