import { describe, expect, it } from 'vitest'
import { buildThread, countReplies } from './thread'

const VIEW = 'app.bsky.feed.defs#threadViewPost'

function post(id: string, did = 'did:plc:someone', replyCount = 0) {
  return {
    uri: `at://${did}/app.bsky.feed.post/${id}`,
    cid: id,
    author: { did, handle: `${did.slice(8)}.test` },
    record: { text: id },
    indexedAt: '2026-12-01T00:00:00Z',
    replyCount,
  }
}

const node = (p: ReturnType<typeof post>, replies?: unknown[], parent?: unknown) => ({
  $type: VIEW,
  post: p,
  replies,
  parent,
})

const ids = (r: { post: { cid: string } }[]) => r.map((x) => x.post.cid)

describe('buildThread', () => {
  it('keeps replies of replies, not just the first level', () => {
    const t = buildThread(node(post('root'), [node(post('a'), [node(post('a1'), [node(post('a1x'), [])])])]))!
    expect(ids(t.replies)).toEqual(['a'])
    expect(ids(t.replies[0].replies)).toEqual(['a1'])
    expect(ids(t.replies[0].replies[0].replies)).toEqual(['a1x'])
  })

  it('counts replies that the fetch stopped short of', () => {
    // A node at the depth limit arrives with no `replies` at all.
    const t = buildThread(node(post('root'), [node(post('deep', undefined, 4)), node(post('done', undefined, 2), [])]))!
    expect(t.replies.map((r) => r.unloaded)).toEqual([4, 0])
  })

  it('puts the thread author’s own replies first and keeps the rest in order', () => {
    const op = 'did:plc:op'
    const t = buildThread(
      node(post('root', op), [node(post('x'), []), node(post('y'), []), node(post('self', op), []), node(post('z'), [])]),
    )!
    expect(ids(t.replies)).toEqual(['self', 'x', 'y', 'z'])
  })

  it('treats whoever started the conversation as the author when opened partway down', () => {
    const op = 'did:plc:op'
    const t = buildThread(
      node(post('mid'), [node(post('other'), []), node(post('self', op), [])], node(post('start', op))),
    )!
    expect(ids(t.replies)).toEqual(['self', 'other'])
  })

  it('lists the posts above oldest first', () => {
    const t = buildThread(node(post('c'), [], node(post('b'), [], node(post('a')))))!
    expect(t.parents.map((p) => p?.cid)).toEqual(['a', 'b'])
    expect(t.post.cid).toBe('c')
  })

  it('leaves out deleted and blocked replies and marks missing parents', () => {
    const t = buildThread(
      node(
        post('p'),
        [{ $type: 'app.bsky.feed.defs#notFoundPost', uri: 'at://x', notFound: true }, node(post('ok'), [])],
        { $type: 'app.bsky.feed.defs#blockedPost', uri: 'at://b', blocked: true },
      ),
    )!
    expect(ids(t.replies)).toEqual(['ok'])
    expect(t.parents).toEqual([null])
  })

  it('returns null for an unavailable post', () => {
    expect(buildThread({ $type: 'app.bsky.feed.defs#notFoundPost', uri: 'at://x', notFound: true })).toBeNull()
  })
})

describe('countReplies', () => {
  it('counts every loaded reply below', () => {
    const t = buildThread(node(post('r'), [node(post('a'), [node(post('b'), []), node(post('c'), [node(post('d'), [])])])]))!
    expect(countReplies(t.replies)).toBe(4)
  })
})
