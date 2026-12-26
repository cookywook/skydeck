/** Bluesky answers in well under a second; a request still waiting after this is stuck, not slow. */
export const REQUEST_TIMEOUT_MS = 20_000
/** Sending an image, or having Bluesky put a video's parts together, can take a while. */
export const UPLOAD_TIMEOUT_MS = 120_000
const LONG_REQUESTS = /\/(com\.atproto\.repo\.uploadBlob|app\.bsky\.video\.finishUpload)$/

export const TIMEOUT_MESSAGE = 'Bluesky took too long to answer. Retrying.'

/**
 * Wraps `fetch` so that every request gives up after a time limit, and really
 * stops when it does.
 *
 * A browser waits as long as the connection stays open, and after sleep or a
 * change of network a request can sit on a dead connection for many minutes.
 * The Bluesky library makes every request wait for a login renewal in
 * progress, so one renewal stuck like that held up every column: each poll
 * gave up with "Request timed out" and the next one queued behind the same
 * renewal, until the page was reloaded. Ending the stuck request lets the
 * renewal fail, which the session treats as being offline and retries.
 */
export function withTimeout(base: typeof fetch = (...a) => globalThis.fetch(...a)): typeof fetch {
  return (input, init) => {
    const req = new Request(input, init)
    // Decided by what is sent rather than by method: renewing the login is a POST too.
    const ms = LONG_REQUESTS.test(new URL(req.url).pathname) ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS
    const ctrl = new AbortController()
    const outer = req.signal
    if (outer.aborted) ctrl.abort(outer.reason)
    else outer.addEventListener('abort', () => ctrl.abort(outer.reason), { once: true })
    // The timer is left running after the answer arrives, because the library
    // goes on to read the body, which can stall too. Aborting a finished request does nothing.
    setTimeout(() => ctrl.abort(new Error(TIMEOUT_MESSAGE)), ms)
    return base(new Request(req, { signal: ctrl.signal }))
  }
}
