import { AppBskyFeedDefs } from '@atproto/api'

type PostView = AppBskyFeedDefs.PostView
type ThreadNode = AppBskyFeedDefs.ThreadViewPost

const asNode = (n: unknown) => (AppBskyFeedDefs.isThreadViewPost(n) ? (n as ThreadNode) : undefined)

/** How many levels of replies one request fetches below the post a thread is opened on. */
export const THREAD_DEPTH = 6

export interface Reply {
  post: PostView
  /** Oldest conversation first, with the thread author's own follow-ups ahead of everyone else's. */
  replies: Reply[]
  /** Replies Bluesky has but did not send because the fetch stopped at THREAD_DEPTH. */
  unloaded: number
}

export interface Thread {
  /** Oldest first. `null` marks a post that is deleted, blocked or otherwise unavailable. */
  parents: (PostView | null)[]
  post: PostView
  replies: Reply[]
}

/**
 * Builds a reply tree. Deleted and blocked replies are left out, as Bluesky does.
 * `author` is the DID whose replies go first at every level: someone continuing
 * their own thread reads in order.
 */
function buildReplies(nodes: unknown[] | undefined, author: string): Reply[] {
  const out = (nodes ?? []).flatMap((r) => {
    const n = asNode(r)
    if (!n) return []
    // `replies` is missing, not empty, where the fetch stopped.
    const replies = buildReplies(n.replies, author)
    const unloaded = n.replies === undefined ? (n.post.replyCount ?? 0) : 0
    return [{ post: n.post, replies, unloaded }]
  })
  // A stable sort keeps Bluesky's own order within each group.
  return out.sort((a, b) => Number(b.post.author.did === author) - Number(a.post.author.did === author))
}

/** Turns a getPostThread response into the chain above a post and the tree of replies below it. */
export function buildThread(root: unknown): Thread | null {
  const node = asNode(root)
  if (!node) return null
  const parents: (PostView | null)[] = []
  for (let p: unknown = node.parent; p; ) {
    const n = asNode(p)
    parents.unshift(n ? n.post : null)
    p = n?.parent
  }
  // The person who started the conversation, or the focused post's author if it starts here.
  const author = (parents[0] ?? node.post).author.did
  return { parents, post: node.post, replies: buildReplies(node.replies, author) }
}

/** Every reply below this one that has been loaded, for "Show 12 more replies". */
export function countReplies(replies: Reply[]): number {
  return replies.reduce((n, r) => n + 1 + countReplies(r.replies), 0)
}
