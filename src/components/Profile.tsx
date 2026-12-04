import { useEffect, useMemo, useState } from 'react'
import { RichText, type AppBskyActorDefs } from '@atproto/api'
import { useApp } from '../hooks'
import { feedItem, type Item } from '../lib/columns'
import { Body, PostCard, displayName } from './PostCard'

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function errorText(e: unknown, fallback: string) {
  return e instanceof Error && e.message ? e.message : fallback
}

type Detailed = AppBskyActorDefs.ProfileViewDetailed

/** Follow or unfollow, updating the button and follower count at once and undoing that if the request fails. */
function FollowButton({ profile, onChange }: { profile: Detailed; onChange(p: Detailed): void }) {
  const { session } = useApp()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const following = profile.viewer?.following

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    const before = profile
    const count = profile.followersCount ?? 0
    const set = (uri: string | undefined, followersCount: number) =>
      onChange({ ...profile, followersCount, viewer: { ...profile.viewer, following: uri } })
    try {
      if (following) {
        set(undefined, Math.max(0, count - 1))
        await session.agent.deleteFollow(following)
      } else {
        set('pending', count + 1)
        const { uri } = await session.agent.follow(profile.did)
        set(uri, count + 1)
      }
    } catch {
      onChange(before)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="follow">
      {failed && <span className="error small">Failed, try again</span>}
      <button type="button" className={following ? 'following' : 'primary'} disabled={busy} onClick={toggle}>
        {following ? (
          <>
            <span className="state">Following</span>
            <span className="undo">Unfollow</span>
          </>
        ) : (
          'Follow'
        )}
      </button>
    </span>
  )
}

/**
 * Mute and block, each applied on screen at once (and undone if Bluesky refuses).
 * Blocking asks first, since it also cuts the other person off from you.
 */
function ModerationButtons({ profile, onChange }: { profile: Detailed; onChange(p: Detailed): void }) {
  const { session, setAccount } = useApp()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const viewer = profile.viewer ?? {}
  const agent = session.agent
  const me = () => {
    if (!session.did) throw new Error('Signed out')
    return session.did
  }

  const change = async (next: Partial<typeof viewer>, request: () => Promise<Partial<typeof viewer> | void>) => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    setConfirming(false)
    const before = profile
    const apply = (v: Partial<typeof viewer>) => {
      onChange({ ...profile, viewer: { ...viewer, ...v } })
      setAccount(profile.did, { ...('muted' in v && { muted: v.muted }), ...('blocking' in v && { blocking: v.blocking }) })
    }
    try {
      apply(next)
      const settled = await request()
      if (settled) apply(settled)
    } catch {
      onChange(before)
      setAccount(profile.did, { muted: before.viewer?.muted, blocking: before.viewer?.blocking })
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const mute = () =>
    viewer.muted
      ? change({ muted: false }, async () => void (await agent.unmute(profile.did)))
      : change({ muted: true }, async () => void (await agent.mute(profile.did)))

  const block = () =>
    change({ blocking: 'pending' }, async () => {
      const { uri } = await agent.app.bsky.graph.block.create(
        { repo: me() },
        { subject: profile.did, createdAt: new Date().toISOString() },
      )
      return { blocking: uri }
    })

  const unblock = (uri: string) =>
    change({ blocking: undefined }, () =>
      agent.app.bsky.graph.block.delete({ repo: me(), rkey: uri.split('/').pop()! }),
    )

  if (confirming) {
    return (
      <div className="profile-moderation">
        <span>
          Block @{profile.handle}? Neither of you will see the other’s posts, and they cannot reply to you or
          follow you.
        </span>
        <button type="button" className="danger" onClick={block}>
          Block
        </button>
        <button type="button" onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </div>
    )
  }

  return (
    <div className="profile-moderation">
      <button type="button" disabled={busy || !!viewer.mutedByList} onClick={mute}>
        {viewer.mutedByList ? `Muted by list “${viewer.mutedByList.name}”` : viewer.muted ? 'Unmute' : 'Mute'}
      </button>
      {viewer.blockingByList ? (
        <span className="muted small">Blocked by list “{viewer.blockingByList.name}”</span>
      ) : viewer.blocking ? (
        <button type="button" disabled={busy || viewer.blocking === 'pending'} onClick={() => unblock(viewer.blocking!)}>
          Unblock
        </button>
      ) : (
        <button type="button" disabled={busy} onClick={() => setConfirming(true)}>
          Block
        </button>
      )}
      {failed && <span className="error small">Failed, try again</span>}
    </div>
  )
}

/** Someone's profile card and their recent posts. */
export function Profile({ actor }: { actor: string }) {
  const { session } = useApp()
  const [profile, setProfile] = useState<AppBskyActorDefs.ProfileViewDetailed | null>(null)
  const [error, setError] = useState('')
  const [posts, setPosts] = useState<Item[] | null>(null)
  const [postsError, setPostsError] = useState('')

  useEffect(() => {
    let live = true
    const agent = session.agent
    agent
      .getProfile({ actor })
      .then((res) => live && setProfile(res.data))
      .catch((e) => live && setError(errorText(e, 'Could not load this profile.')))
    agent
      .getAuthorFeed({ actor, limit: 30, filter: 'posts_and_author_threads' })
      .then((res) => live && setPosts(res.data.feed.map(feedItem)))
      .catch((e) => live && setPostsError(errorText(e, 'Could not load their posts.')))
    return () => {
      live = false
    }
  }, [session, actor])

  // Links and hashtags in a bio arrive as plain text, so find them here.
  const bio = useMemo(() => {
    if (!profile?.description) return null
    const rt = new RichText({ text: profile.description })
    rt.detectFacetsWithoutResolution()
    return rt
  }, [profile?.description])

  if (error) return <p className="error empty">{error}</p>
  if (!profile) return <p className="muted empty">Loading…</p>

  const viewer = profile.viewer
  const canFollow = profile.did !== session.did && !viewer?.blocking && !viewer?.blockedBy
  return (
    <>
      <section className="profile">
        {profile.banner ? <img className="banner" src={profile.banner} alt="" /> : <div className="banner" />}
        <div className="profile-head">
          {profile.avatar ? <img className="avatar large" src={profile.avatar} alt="" /> : <span className="avatar large" />}
          <span className="profile-actions">
            <a
              className="muted small"
              href={`https://bsky.app/profile/${profile.handle}`}
              target="_blank"
              rel="noreferrer noopener"
            >
              Open on bsky.app
            </a>
            {canFollow && <FollowButton profile={profile} onChange={setProfile} />}
          </span>
        </div>
        <div className="profile-names">
          <strong>{displayName(profile)}</strong>
          <span className="muted">
            @{profile.handle}
            {viewer?.followedBy && <span className="pill">Follows you</span>}
            {viewer?.following && <span className="pill">Following</span>}
            {(viewer?.blocking || viewer?.blockedBy) && <span className="pill error">Blocked</span>}
            {viewer?.muted && <span className="pill">Muted</span>}
          </span>
        </div>
        {bio && <Body text={bio.text} facets={bio.facets} />}
        <div className="counts muted">
          <span>
            <strong>{compact.format(profile.followersCount ?? 0)}</strong> followers
          </span>
          <span>
            <strong>{compact.format(profile.followsCount ?? 0)}</strong> following
          </span>
          <span>
            <strong>{compact.format(profile.postsCount ?? 0)}</strong> posts
          </span>
        </div>
        {profile.did !== session.did && <ModerationButtons profile={profile} onChange={setProfile} />}
      </section>
      {postsError && <p className="error empty">{postsError}</p>}
      {!posts && !postsError && <p className="muted empty">Loading posts…</p>}
      {posts?.map((item) => item.kind === 'post' && <PostCard key={item.key} item={item} opened />)}
      {posts?.length === 0 && <p className="muted empty">No posts yet.</p>}
    </>
  )
}
