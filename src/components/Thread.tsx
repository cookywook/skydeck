import { useEffect, useRef, useState } from 'react'
import { useApp } from '../hooks'
import { buildThread, countReplies, THREAD_DEPTH, type Reply, type Thread as ThreadData } from '../lib/thread'
import { PostCard } from './PostCard'

/** Levels of replies shown before the rest of a branch waits behind "Show more". */
const OPEN_LEVELS = 2

const replies = (n: number, more = '') => `${n} ${more}${n === 1 ? 'reply' : 'replies'}`

/**
 * A reply and the conversation below it. Branches deeper than OPEN_LEVELS start
 * folded so a busy thread stays readable in a narrow column; unfolding one shows
 * all of it. Where the fetch stopped, the branch continues as its own thread.
 */
function ReplyTree({ reply, level, open }: { reply: Reply; level: number; open: boolean }) {
  const { openThread } = useApp()
  const [unfolded, setUnfolded] = useState(open)
  const showChildren = unfolded || level < OPEN_LEVELS
  const hidden = countReplies(reply.replies)
  return (
    <>
      <PostCard item={{ kind: 'post', key: reply.post.uri, post: reply.post }} opened />
      {(reply.replies.length > 0 || reply.unloaded > 0) && (
        <div className="replies">
          {showChildren &&
            reply.replies.map((r) => <ReplyTree key={r.post.uri} reply={r} level={level + 1} open={unfolded} />)}
          {!showChildren && hidden > 0 && (
            <button type="button" className="thread-more" onClick={() => setUnfolded(true)}>
              Show {replies(hidden, 'more ')}
            </button>
          )}
          {reply.unloaded > 0 && (showChildren || hidden === 0) && (
            <button type="button" className="thread-more" onClick={() => openThread(reply.post.uri)}>
              Continue thread ({replies(reply.unloaded)}) →
            </button>
          )}
        </div>
      )}
    </>
  )
}

/** A post with the posts it replies to above and the conversation below it. */
export function Thread({ uri }: { uri: string }) {
  const { session } = useApp()
  const [thread, setThread] = useState<ThreadData | null>(null)
  const [error, setError] = useState('')
  const focused = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    session.agent
      .getPostThread({ uri, depth: THREAD_DEPTH, parentHeight: 30 })
      .then((res) => {
        if (!live) return
        const flat = buildThread(res.data.thread)
        if (flat) setThread(flat)
        else setError('This post is unavailable.')
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load the thread.'))
    return () => {
      live = false
    }
  }, [session, uri])

  // Start at the post that was clicked; what it replies to is just above.
  useEffect(() => {
    if (thread) focused.current?.scrollIntoView({ block: thread.parents.length ? 'center' : 'start' })
  }, [thread])

  if (error) return <p className="error empty">{error}</p>
  if (!thread) return <p className="muted empty">Loading…</p>
  return (
    <>
      {thread.parents.map((post, i) =>
        post ? (
          <PostCard key={post.uri} item={{ kind: 'post', key: post.uri, post }} opened />
        ) : (
          <p key={i} className="post muted">
            Post unavailable
          </p>
        ),
      )}
      <div ref={focused}>
        <PostCard item={{ kind: 'post', key: thread.post.uri, post: thread.post }} current />
      </div>
      {thread.replies.map((reply) => (
        <ReplyTree key={reply.post.uri} reply={reply} level={1} open={false} />
      ))}
    </>
  )
}
