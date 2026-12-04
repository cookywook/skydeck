import { describe, expect, it } from 'vitest'
import type { AppBskyFeedDefs } from '@atproto/api'
import { defaultModerationOpts, judgePost } from './moderation'

const BSKY_LABELER = 'did:plc:ar7c4by46qjdydhdevvrndac'
const URI = 'at://did:plc:a/app.bsky.feed.post/1'

function post(opts: { labels?: string[]; viewer?: object; text?: string; src?: string } = {}): AppBskyFeedDefs.PostView {
  return {
    uri: URI,
    cid: 'c',
    indexedAt: '2026-01-01T00:00:00Z',
    author: { did: 'did:plc:a', handle: 'a.test', viewer: opts.viewer },
    record: { $type: 'app.bsky.feed.post', text: opts.text ?? 'hello', createdAt: '2026-01-01T00:00:00Z' },
    labels: (opts.labels ?? []).map((val) => ({ src: opts.src ?? BSKY_LABELER, uri: URI, val, cts: '2026-01-01T00:00:00Z' })),
  }
}

const opts = () => defaultModerationOpts('did:plc:me')

describe('judgePost', () => {
  it('shows an ordinary post as it is', () => {
    expect(judgePost(post(), opts(), 'list')).toEqual({ drop: false, foldLocked: false, mediaLocked: false })
  })

  it('leaves adult content out of columns and keeps its images covered in a thread', () => {
    expect(judgePost(post({ labels: ['porn'] }), opts(), 'list').drop).toBe(true)
    const t = judgePost(post({ labels: ['porn'] }), opts(), 'thread')
    expect(t).toMatchObject({ drop: false, fold: 'Adult content', foldLocked: false })
    expect(t).toMatchObject({ coverMedia: 'Adult content', mediaLocked: true })
  })

  it('lets someone who allows adult content choose to be warned instead', () => {
    const o = opts()
    o.prefs.adultContentEnabled = true
    o.prefs.labels.sexual = 'warn'
    const v = judgePost(post({ labels: ['sexual'] }), o, 'list')
    expect(v).toMatchObject({ drop: false, coverMedia: 'Sexually suggestive', mediaLocked: false })
  })

  it('folds a moderator warning, which can be opened', () => {
    expect(judgePost(post({ labels: ['!warn'] }), opts(), 'list')).toMatchObject({
      drop: false,
      fold: 'Content warning',
      foldLocked: false,
    })
  })

  it('ignores labels from labelers the person does not subscribe to', () => {
    expect(judgePost(post({ labels: ['!hide'], src: 'did:plc:stranger' }), opts(), 'list').drop).toBe(false)
  })

  it('leaves muted accounts out of columns but folds them in a thread', () => {
    const p = post({ viewer: { muted: true } })
    expect(judgePost(p, opts(), 'list').drop).toBe(true)
    expect(judgePost(p, opts(), 'thread')).toMatchObject({ drop: false, fold: 'Muted account', foldLocked: false })
  })

  it('does not let a blocked account be unfolded', () => {
    const p = post({ viewer: { blocking: 'at://did:plc:me/app.bsky.graph.block/1' } })
    expect(judgePost(p, opts(), 'thread')).toMatchObject({ fold: 'You blocked this account', foldLocked: true })
  })

  it('applies muted words and hidden posts from Bluesky settings', () => {
    const o = opts()
    o.prefs.mutedWords = [{ value: 'spoiler', targets: ['content'], actorTarget: 'all' }]
    expect(judgePost(post({ text: 'big spoiler ahead' }), o, 'list').drop).toBe(true)
    expect(judgePost(post({ text: 'big spoiler ahead' }), o, 'thread').fold).toBe('Contains a muted word')
    const h = opts()
    h.prefs.hiddenPosts = [URI]
    expect(judgePost(post(), h, 'list').drop).toBe(true)
  })

  it('applies a mute or unmute made in this window straight away', () => {
    expect(judgePost(post(), opts(), 'list', new Map([['did:plc:a', { muted: true }]])).drop).toBe(true)
    const muted = post({ viewer: { muted: true } })
    expect(judgePost(muted, opts(), 'list', new Map([['did:plc:a', { muted: false }]])).drop).toBe(false)
    const blocked = new Map([['did:plc:a', { blocking: 'at://did:plc:me/app.bsky.graph.block/1' }]])
    expect(judgePost(post(), opts(), 'thread', blocked).foldLocked).toBe(true)
  })
})
