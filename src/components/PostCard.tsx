import { memo, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react'
import {
  AppBskyEmbedExternal,
  AppBskyEmbedImages,
  AppBskyEmbedRecord,
  AppBskyEmbedRecordWithMedia,
  AppBskyEmbedVideo,
  RichText,
  type AppBskyFeedDefs,
  type AppBskyRichtextFacet,
} from '@atproto/api'
import { useApp, useNow } from '../hooks'
import { createPortal } from 'react-dom'
import { BlockDialog, DeletePostDialog, ReportDialog, useEscape } from './Dialogs'
import { GifPlayer } from './Gif'
import { pickedGif } from '../lib/gifs'
import { judgePost, type Verdict } from '../lib/moderation'
import { spoilerTopic } from '../lib/spoilers'
import { misleadingHost, NOTIF_TEXT, postTime, postUrl, relativeTime, type Author, type Item } from '../lib/columns'

type PostView = AppBskyFeedDefs.PostView
type PostRecord = { text?: string; facets?: AppBskyRichtextFacet.Main[]; createdAt?: string }

/** Only http(s) links are rendered as links; anything else is shown as text. */
function safeHref(uri: string): string | undefined {
  return /^https?:\/\//i.test(uri) ? uri : undefined
}

export function Avatar({ author, small }: { author: Author; small?: boolean }) {
  return author.avatar ? (
    <img className={small ? 'avatar small' : 'avatar'} src={author.avatar} alt="" loading="lazy" />
  ) : (
    <span className={small ? 'avatar small' : 'avatar'} />
  )
}

/** A name or avatar that opens that person's profile in the column. */
export function Who({ author, className, children }: { author: Author; className?: string; children: ReactNode }) {
  const { openProfile } = useApp()
  return (
    <button
      type="button"
      className={className ? `who ${className}` : 'who'}
      title={`@${author.handle}`}
      onClick={() => openProfile(author.did)}
    >
      {children}
    </button>
  )
}

/** How long ago something happened. Kept apart so the clock re-renders only this text. */
function Ago({ iso }: { iso: string }) {
  return <>{relativeTime(iso, useNow())}</>
}

export function displayName(author: Author): string {
  return author.displayName?.trim() || author.handle
}

export function Body({ text, facets }: { text: string; facets?: AppBskyRichtextFacet.Main[] }) {
  const { openProfile } = useApp()
  const out: ReactNode[] = []
  let i = 0
  for (const seg of new RichText({ text, facets }).segments()) {
    // An @mention opens that profile in the column; ⌘-click still goes to bsky.app.
    const mention = seg.mention?.did
    const href = seg.link
      ? safeHref(seg.link.uri)
      : seg.mention
        ? `https://bsky.app/profile/${seg.mention.did}`
        : seg.tag
          ? `https://bsky.app/hashtag/${encodeURIComponent(seg.tag.tag)}`
          : undefined
    // Link text is whatever the author typed, so text naming one site over a link to another is called out.
    const real = seg.link && href ? misleadingHost(seg.text, href) : undefined
    out.push(
      href ? (
        <a
          key={i++}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          title={seg.link ? href : undefined}
          onClick={mention ? previewClick(() => openProfile(mention)) : undefined}
        >
          {seg.text}
          {real && <span className="real-host"> [goes to {real}]</span>}
        </a>
      ) : (
        seg.text
      ),
    )
  }
  return <div className="body">{out}</div>
}

// The library's guards narrow `unknown` to just `$type`, so these return the full view type.
const asImages = (e: unknown) => (AppBskyEmbedImages.isView(e) ? (e as AppBskyEmbedImages.View) : undefined)
const asVideo = (e: unknown) => (AppBskyEmbedVideo.isView(e) ? (e as AppBskyEmbedVideo.View) : undefined)
const asExternal = (e: unknown) => (AppBskyEmbedExternal.isView(e) ? (e as AppBskyEmbedExternal.View) : undefined)
const asRecord = (e: unknown) => (AppBskyEmbedRecord.isView(e) ? (e as AppBskyEmbedRecord.View) : undefined)
const asRecordWithMedia = (e: unknown) =>
  AppBskyEmbedRecordWithMedia.isView(e) ? (e as AppBskyEmbedRecordWithMedia.View) : undefined
const asViewRecord = (e: unknown) =>
  AppBskyEmbedRecord.isViewRecord(e) ? (e as AppBskyEmbedRecord.ViewRecord) : undefined

/** A plain click previews in the app; ⌘/Ctrl/Shift-click or middle-click still opens the link in a browser. */
function previewClick(open: () => void) {
  return (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    open()
  }
}

function Media({ embed, href }: { embed: unknown; href: string }) {
  const { viewMedia } = useApp()
  const images = asImages(embed)
  if (images) {
    return (
      <div className={`images n${Math.min(images.images.length, 4)}`}>
        {images.images.map((img, index) => (
          <a
            key={img.thumb}
            href={img.fullsize}
            target="_blank"
            rel="noreferrer noopener"
            onClick={previewClick(() => viewMedia({ kind: 'images', images: images.images, index }))}
          >
            <img
              src={img.thumb}
              alt={img.alt}
              title={img.alt || undefined}
              loading="lazy"
              // A lone image keeps its own shape (up to the height cap) so text in it is not cropped.
              style={
                images.images.length === 1 && img.aspectRatio
                  ? { aspectRatio: `${img.aspectRatio.width} / ${img.aspectRatio.height}` }
                  : undefined
              }
            />
          </a>
        ))}
      </div>
    )
  }
  const video = asVideo(embed)
  if (video) {
    const still = (
      <a
        className="video"
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        title="Play"
        onClick={previewClick(() =>
          viewMedia({
            kind: 'video',
            playlist: video.playlist,
            thumbnail: video.thumbnail,
            alt: video.alt,
          }),
        )}
      >
        {video.thumbnail && <img src={video.thumbnail} alt={video.alt ?? ''} loading="lazy" />}
        <span className="play">▶</span>
      </a>
    )
    if (video.presentation !== 'gif') return still
    const shape = video.aspectRatio
    return (
      <GifPlayer
        key={video.playlist}
        playlist={video.playlist}
        poster={video.thumbnail}
        ratio={shape && shape.width / shape.height}
        alt={video.alt}
        fallback={still}
      />
    )
  }
  const ext = asExternal(embed)?.external
  if (ext) {
    const link = safeHref(ext.uri)
    let host = ''
    try {
      host = new URL(ext.uri).hostname
    } catch {
      // Leave the host blank for malformed links.
    }
    const card = (
      <a className="card" href={link} target="_blank" rel="noreferrer noopener">
        {ext.thumb && <img src={ext.thumb} alt="" loading="lazy" />}
        <span className="card-text">
          <span className="muted">{host}</span>
          <strong>{ext.title || ext.uri}</strong>
          {ext.description && <span className="card-desc">{ext.description}</span>}
        </span>
      </a>
    )
    const gif = pickedGif(ext)
    return gif ? <GifPlayer key={ext.uri} {...gif} poster={ext.thumb} fallback={card} /> : card
  }
  return null
}

function Quote({ record: quoted }: { record: unknown }) {
  const { deleted } = useApp()
  const found = asViewRecord(quoted)
  const record = found && !deleted.has(found.uri) ? found : undefined
  const open = useOpenThread(record?.uri)
  if (!record) {
    return <div className="quote muted">Quoted post unavailable</div>
  }
  const value = record.value as PostRecord
  const href = `https://bsky.app/profile/${record.author.handle}/post/${record.uri.split('/').pop()}`
  return (
    // Opens the quoted post's own thread, not the thread of the post quoting it.
    <div
      className="quote clickable"
      onClick={(e) => {
        e.stopPropagation()
        open(e)
      }}
    >
      <div className="byline">
        <Who author={record.author} className="inline">
          <Avatar author={record.author} small />
          <strong>{displayName(record.author)}</strong>
          <span className="muted">@{record.author.handle}</span>
        </Who>
      </div>
      {value.text && <Body text={value.text} facets={value.facets} />}
      {record.embeds?.[0] != null && <Media embed={record.embeds[0]} href={href} />}
    </div>
  )
}

function Embed({ embed, href }: { embed: unknown; href: string }) {
  const record = asRecord(embed)
  if (record) return <Quote record={record.record} />
  const withMedia = asRecordWithMedia(embed)
  if (withMedia) {
    return (
      <>
        <Media embed={withMedia.media} href={href} />
        <Quote record={withMedia.record.record} />
      </>
    )
  }
  return <Media embed={embed} href={href} />
}

/** Like or repost toggle with an optimistic count that rolls back if the request fails. */
function useToggle(
  initial: string | undefined,
  initialCount: number,
  add: () => Promise<{ uri: string }>,
  remove: (uri: string) => Promise<void>,
) {
  const [uri, setUri] = useState(initial)
  const [count, setCount] = useState(initialCount)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // What this button last did, and when. Bluesky's index can lag a few seconds behind a like,
  // so a poll that still shows the old state must not undo it on screen.
  const acted = useRef({ at: 0, active: false })

  useEffect(() => {
    const own = acted.current
    if (Date.now() - own.at < 30_000 && own.active !== !!initial) return
    setUri(initial)
    setCount(initialCount)
  }, [initial, initialCount])

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    const before = { uri, count }
    try {
      if (uri) {
        setUri(undefined)
        setCount((n) => Math.max(0, n - 1))
        await remove(uri)
        acted.current = { at: Date.now(), active: false }
      } else {
        setUri('pending')
        setCount((n) => n + 1)
        setUri((await add()).uri)
        acted.current = { at: Date.now(), active: true }
      }
    } catch {
      setUri(before.uri)
      setCount(before.count)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return { active: !!uri, count, toggle, failed }
}

/**
 * A post's pop-up menu. Closes on Escape or a click anywhere else; a click on
 * the button that opened it is left to that button, which toggles the menu.
 */
function Menu({ trigger, items, className, onClose }: {
  trigger: RefObject<HTMLButtonElement | null>
  items: { label: string; danger?: boolean; onPick(): void }[]
  className?: string
  onClose(): void
}) {
  useEscape(onClose)
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Node
      if (!ref.current?.contains(target) && !trigger.current?.contains(target)) close.current()
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [trigger])
  return (
    <div className={className ? `menu ${className}` : 'menu'} role="menu" ref={ref}>
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? 'danger-text' : undefined}
          onClick={() => {
            onClose()
            item.onPick()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/**
 * A dialog opened from a post. It is drawn outside the card, which would otherwise
 * clip it, and clicks inside it are kept from reaching the card and opening the thread.
 */
function PostDialog({ children }: { children: ReactNode }) {
  return createPortal(<div onClick={(e) => e.stopPropagation()}>{children}</div>, document.body)
}

/** Mutes or unmutes the author, hiding or restoring their posts at once and undoing that if Bluesky refuses. */
function useMuteAuthor(author: PostView['author']) {
  const { session, accounts, setAccount } = useApp()
  const [failed, setFailed] = useState(false)
  const override = accounts.get(author.did)
  const muted = override && 'muted' in override ? !!override.muted : !!author.viewer?.muted
  const toggle = async () => {
    setFailed(false)
    setAccount(author.did, { muted: !muted })
    try {
      if (muted) await session.agent.unmute(author.did)
      else await session.agent.mute(author.did)
    } catch {
      setAccount(author.did, { muted })
      setFailed(true)
    }
  }
  return { muted, toggle, failed }
}

function Actions({ post }: { post: PostView }) {
  const { session, signedIn, compose, quote } = useApp()
  const [menu, setMenu] = useState<'repost' | 'more'>()
  const [dialog, setDialog] = useState<'block' | 'report' | 'delete'>()
  const repostButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const agent = session.agent
  const mine = post.author.did === session.did
  // The post may be by another account signed in here, which can delete it from any column.
  const owner = signedIn.find((a) => a.did === post.author.did)
  const mute = useMuteAuthor(post.author)
  const like = useToggle(
    post.viewer?.like,
    post.likeCount ?? 0,
    () => agent.like(post.uri, post.cid),
    (uri) => agent.deleteLike(uri),
  )
  const repost = useToggle(
    post.viewer?.repost,
    post.repostCount ?? 0,
    () => agent.repost(post.uri, post.cid),
    (uri) => agent.deleteRepost(uri),
  )
  const toggleMenu = (which: 'repost' | 'more') => setMenu((m) => (m === which ? undefined : which))
  return (
    <div className="actions">
      <button type="button" title="Reply" onClick={() => compose(post)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 20l1.3-5.2A8.4 8.4 0 1 1 21 11.5z" />
        </svg>
        {post.replyCount || ''}
      </button>
      <button
        ref={repostButton}
        type="button"
        title="Repost or quote"
        aria-haspopup="menu"
        aria-expanded={menu === 'repost'}
        className={repost.active ? 'on repost' : ''}
        onClick={() => toggleMenu('repost')}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" />
        </svg>
        {repost.count || ''}
      </button>
      <button type="button" title="Like" className={like.active ? 'on like' : ''} onClick={like.toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z" />
        </svg>
        {like.count || ''}
      </button>
      {(owner || !mine) && (
        <button
          ref={moreButton}
          type="button"
          title="More options"
          aria-haspopup="menu"
          aria-expanded={menu === 'more'}
          className="more"
          onClick={() => toggleMenu('more')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h.01M12 12h.01M19 12h.01" />
          </svg>
        </button>
      )}
      {menu === 'repost' && (
        <Menu
          trigger={repostButton}
          items={[
            { label: repost.active ? 'Undo repost' : 'Repost', onPick: repost.toggle },
            { label: 'Quote post', onPick: () => quote(post) },
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
      {menu === 'more' && (
        <Menu
          trigger={moreButton}
          className="end"
          items={[
            ...(owner ? [{ label: 'Delete post', danger: true, onPick: () => setDialog('delete') }] : []),
            ...(mine
              ? []
              : [
                  { label: `${mute.muted ? 'Unmute' : 'Mute'} @${post.author.handle}`, onPick: mute.toggle },
                  { label: `Block @${post.author.handle}`, danger: true, onPick: () => setDialog('block') },
                  { label: 'Report post', danger: true, onPick: () => setDialog('report') },
                ]),
          ]}
          onClose={() => setMenu(undefined)}
        />
      )}
      {dialog === 'block' && (
        <PostDialog>
          <BlockDialog author={post.author} onClose={() => setDialog(undefined)} />
        </PostDialog>
      )}
      {dialog === 'delete' && owner && (
        <PostDialog>
          <DeletePostDialog post={post} owner={owner} onClose={() => setDialog(undefined)} />
        </PostDialog>
      )}
      {dialog === 'report' && (
        <PostDialog>
          <ReportDialog post={post} onClose={() => setDialog(undefined)} />
        </PostDialog>
      )}
      {(like.failed || repost.failed || mute.failed) && <span className="error">Failed, try again</span>}
    </div>
  )
}

/** Opens the thread unless the click was on a link or button, or was the end of a text selection. */
function useOpenThread(uri: string | undefined) {
  const { openThread } = useApp()
  return (e: MouseEvent) => {
    if (!uri || (e.target as Element).closest('a, button')) return
    if (window.getSelection()?.toString()) return
    openThread(uri)
  }
}

interface PostCardProps {
  item: Extract<Item, { kind: 'post' }>
  /** The post a thread view is centred on: highlighted, and not clickable. */
  current?: boolean
  /** Arrived while the app was open: briefly highlighted. */
  fresh?: boolean
  /** In a thread or profile someone opened: moderated posts are folded rather than left out. */
  opened?: boolean
}

/** A folded post or covered media: the reason, and a Show button unless it cannot be overridden. */
function Cover({ reason, locked, onShow, className }: { reason: string; locked: boolean; onShow(): void; className: string }) {
  return (
    <div className={className}>
      <span className="muted">{reason}</span>
      {!locked && (
        <button type="button" onClick={onShow}>
          Show
        </button>
      )}
    </div>
  )
}

/** Keeps labelled media covered, with the reason, until the person asks to see it. */
function MediaCover({ verdict, children }: { verdict: Verdict; children: ReactNode }) {
  const [uncovered, setUncovered] = useState(false)
  if (!verdict.coverMedia || uncovered) return <>{children}</>
  return (
    <Cover
      className="media-cover"
      reason={verdict.mediaLocked ? `${verdict.coverMedia}: turned off in your Bluesky settings` : verdict.coverMedia}
      locked={verdict.mediaLocked}
      onShow={() => setUncovered(true)}
    />
  )
}

/** Memoised: a column re-renders on every poll and clock tick, and most of its posts have not changed. */
export const PostCard = memo(function PostCard({ item, current, fresh, opened }: PostCardProps) {
  const { post } = item
  const { moderation, accounts, deleted, spoilers } = useApp()
  const verdict = useMemo(
    () => judgePost(post, moderation, opened || current ? 'thread' : 'list', accounts),
    [post, moderation, accounts, opened, current],
  )
  // Spoilers are folded in threads and profiles too: opening a conversation is no sign of wanting the ending.
  const spoiler = useMemo(() => spoilerTopic(post, spoilers), [post, spoilers])
  const [unfolded, setUnfolded] = useState(false)
  const [unspoiled, setUnspoiled] = useState(false)
  const record = post.record as PostRecord
  const href = postUrl(post)
  const open = useOpenThread(current ? undefined : post.uri)
  // Columns leave a deleted post out; an open thread or profile says where it was.
  if (deleted.has(post.uri)) return <p className={`post muted${current ? ' current' : ''}`}>Post deleted</p>
  if (verdict.drop) return null
  if (verdict.fold && !unfolded) {
    return (
      <Cover
        className={`post folded${current ? ' current' : ''}`}
        reason={verdict.fold}
        locked={verdict.foldLocked}
        onShow={() => setUnfolded(true)}
      />
    )
  }
  if (spoiler && !unspoiled) {
    return (
      <Cover
        className={`post folded spoiler${current ? ' current' : ''}`}
        reason={`Possible spoiler: ${spoiler}`}
        locked={false}
        onShow={() => setUnspoiled(true)}
      />
    )
  }
  return (
    <article className={`post ${current ? 'current' : 'clickable'}${fresh ? ' fresh' : ''}`} onClick={open}>
      {item.repostBy && (
        <div className="context">
          ⟳ Reposted by <Who author={item.repostBy}>{displayName(item.repostBy)}</Who>
        </div>
      )}
      {item.label && (
        <div className="context">
          <Who author={post.author}>{displayName(post.author)}</Who> {item.label}
        </div>
      )}
      <div className="byline">
        <Who author={post.author}>
          <Avatar author={post.author} />
        </Who>
        <Who author={post.author} className="names">
          <strong>{displayName(post.author)}</strong>
          <span className="muted">@{post.author.handle}</span>
        </Who>
        <a className="time muted" href={href} target="_blank" rel="noreferrer noopener" title="Open on bsky.app">
          <Ago iso={postTime(record.createdAt, post.indexedAt)} />
        </a>
      </div>
      {item.replyTo && (
        <div className="context">
          ↩ Replying to <Who author={item.replyTo}>{displayName(item.replyTo)}</Who>
        </div>
      )}
      {record.text && <Body text={record.text} facets={record.facets} />}
      {post.embed != null && (
        <MediaCover verdict={verdict}>
          <Embed embed={post.embed} href={href} />
        </MediaCover>
      )}
      <Actions post={post} />
    </article>
  )
})

/** What stands in for the text of a post that has none: its picture, video, GIF or link card. */
function WordlessPost({ post }: { post: PostView }) {
  const { moderation, accounts } = useApp()
  const verdict = useMemo(() => judgePost(post, moderation, 'list', accounts), [post, moderation, accounts])
  const media = asRecordWithMedia(post.embed)?.media ?? post.embed
  // A post you reposted may be by someone you have since muted or blocked.
  if (media == null || verdict.drop || verdict.fold) return null
  return (
    <MediaCover verdict={verdict}>
      <Media embed={media} href={postUrl(post)} />
    </MediaCover>
  )
}

interface NotifCardProps {
  item: Extract<Item, { kind: 'notif' }>
  fresh?: boolean
}

export const NotifCard = memo(function NotifCard({ item, fresh }: NotifCardProps) {
  const { deleted, spoilers } = useApp()
  const [first, ...rest] = item.authors
  // Once your post is deleted the row stays, since the like did happen, but there is nothing left to open.
  const post = item.subject && !deleted.has(item.subject.uri) ? item.subject : undefined
  const subject = post?.record as PostRecord | undefined
  // The post may be one of someone else's that you reposted. What it says or shows goes, but the row still opens it.
  const spoiler = useMemo(() => post && spoilerTopic(post, spoilers), [post, spoilers])
  const open = useOpenThread(post?.uri)
  return (
    <article className={`post notif${post ? ' clickable' : ''}${fresh ? ' fresh' : ''}`} onClick={open}>
      <div className="byline">
        <span className={`notif-icon ${item.reason.includes('like') ? 'like' : ''}`}>
          {item.reason.includes('like') ? '♥' : item.reason.includes('repost') ? '⇄' : '＋'}
        </span>
        {item.authors.slice(0, 5).map((a) => (
          <Who key={a.did} author={a}>
            <Avatar author={a} small />
          </Who>
        ))}
        <span className="time muted">
          <Ago iso={item.indexedAt} />
        </span>
      </div>
      <div>
        <Who author={first}>
          <strong>{displayName(first)}</strong>
        </Who>
        {rest.length > 0 && ` and ${rest.length} other${rest.length > 1 ? 's' : ''}`}{' '}
        {NOTIF_TEXT[item.reason] ?? item.reason}
      </div>
      {item.reason.endsWith('-via-repost') && post && (
        <div className="context">
          ⟳ Your repost of <Who author={post.author}>{displayName(post.author)}</Who>
        </div>
      )}
      {spoiler ? (
        <div className="body muted">Possible spoiler: {spoiler}</div>
      ) : subject?.text ? (
        <div className="body muted">{subject.text}</div>
      ) : (
        post && <WordlessPost post={post} />
      )}
    </article>
  )
})
