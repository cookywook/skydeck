import { AtpAgent } from '@atproto/api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REQUEST_TIMEOUT_MS, TIMEOUT_MESSAGE, UPLOAD_TIMEOUT_MS, withTimeout } from './fetchTimeout'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Waits until the request is aborted, as a request on a dead connection would wait for ever. */
const stuck = (req: Request) =>
  new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason)))

const ME = { did: 'did:plc:me', handle: 'me.test' }

describe('withTimeout', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('ends a stuck login renewal, so later requests are not queued behind it for ever', async () => {
    let renewalAnswers = false
    let renewing!: () => void
    const renewalStarted = new Promise<void>((r) => (renewing = r))
    const server = async (req: Request) => {
      const method = new URL(req.url).pathname.replace('/xrpc/', '')
      const auth = req.headers.get('authorization')
      if (method === 'com.atproto.server.refreshSession') {
        if (!renewalAnswers) {
          renewing()
          return stuck(req)
        }
        return json({ ...ME, accessJwt: 'a2', refreshJwt: 'r2' })
      }
      if (auth !== 'Bearer a2') return json({ error: 'ExpiredToken', message: 'Token has expired' }, 400)
      if (method === 'com.atproto.server.getSession') return json({ ...ME, emailConfirmed: true })
      return json({ feed: [] })
    }
    const events: string[] = []
    const agent = new AtpAgent({
      service: 'https://pds.test',
      fetch: withTimeout(server as typeof fetch),
      persistSession: (evt) => void events.push(evt),
    })
    agent.sessionManager.session = { ...ME, accessJwt: 'a1', refreshJwt: 'r1', active: true }

    const first = agent.getTimeline().catch((e: Error) => e)
    await renewalStarted
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    // The library answers with the original "expired" reply; what matters is that it answers at all,
    // and reports a network failure, so the session keeps the login and tries again.
    expect(await first).toBeInstanceOf(Error)
    expect(events).toEqual(['network-error'])
    expect(agent.sessionManager.session?.refreshJwt).toBe('r1')

    renewalAnswers = true
    const second = await agent.getTimeline()
    expect(second.success).toBe(true)
  })

  it('gives up on a request that gets no answer', async () => {
    const wrapped = withTimeout(async (req) => stuck(req as Request))
    const read = wrapped('https://pds.test/xrpc/app.bsky.feed.getTimeline').catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(((await read) as Error).message).toBe(TIMEOUT_MESSAGE)
  })

  it('lets a quick answer through, and passes on the caller’s own cancel', async () => {
    const wrapped = withTimeout(async (req) => ((req as Request).url.endsWith('/slow') ? stuck(req as Request) : json({})))
    expect((await wrapped('https://pds.test/quick')).status).toBe(200)

    const ctrl = new AbortController()
    const slow = wrapped('https://pds.test/slow', { signal: ctrl.signal }).catch((e: Error) => e)
    ctrl.abort(new Error('cancelled'))
    expect(((await slow) as Error).message).toBe('cancelled')
  })

  it('gives image uploads longer than other requests', async () => {
    const wrapped = withTimeout(async (req) => stuck(req as Request))
    const upload = wrapped('https://pds.test/xrpc/com.atproto.repo.uploadBlob', { method: 'POST', body: new Uint8Array(8) })
    let settled = false
    void upload.catch(() => (settled = true))
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 2)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS)
    expect(settled).toBe(true)
  })
})
