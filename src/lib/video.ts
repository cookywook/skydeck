import { AtpBaseClient, XRPCError, type AppBskyVideoDefs, type AtpAgent, type BlobRef } from '@atproto/api'
import { UPLOAD_TIMEOUT_MS, withTimeout } from './fetchTimeout'

/**
 * Bluesky prepares videos on a service of its own rather than on the account's server. It takes the
 * file in parts, converts it, saves the result to the account's server and hands back the reference
 * a post needs. The steps and limits here follow Bluesky's own app.
 */
const VIDEO_SERVICE = 'https://video.bsky.app'
const VIDEO_SERVICE_DID = 'did:web:video.bsky.app'

/** Counted in millions of bytes, as Bluesky does. */
export const MAX_VIDEO_BYTES = 300_000_000
export const MAX_VIDEO_SECONDS = 10 * 60

/** The kinds of video Bluesky accepts, by file ending: browsers do not name every type the same way. */
const TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
}
export const VIDEO_ACCEPT = [...new Set(Object.values(TYPES)), ...Object.keys(TYPES).map((e) => `.${e}`)].join(',')

/** Long enough for a large file on a slow connection; it is renewed if it runs out. */
const TOKEN_SECONDS = 30 * 60
const PARTS_AT_ONCE = 4
const PART_ATTEMPTS = 5
const FINISH_ATTEMPTS = 3
/** Joining the parts can take the service a while; it is asked again this many times before giving up. */
const FINISHING_CHECKS = 120
const POLL_MS = 1_500
/** Processing goes on without us, so losing touch for a minute or two is not a failure. */
const POLL_FAILURES = 30
const POLL_RETRY_MS = 5_000

export interface VideoInfo {
  width?: number
  height?: number
  /** In seconds. */
  duration?: number
}

export interface UploadedVideo extends VideoInfo {
  blob: BlobRef
  alt: string
}

export interface VideoProgress {
  stage: 'uploading' | 'processing'
  /** From 0 to 1, or undefined while there is nothing to measure. */
  done?: number
  /** What Bluesky is doing with the video, while it is processing. */
  step?: string
}

type NamedFile = Pick<File, 'name' | 'type' | 'size'>

const ending = (name: string) => name.split('.').at(-1)!.toLowerCase()

/** The type to declare for a file, or undefined if Bluesky does not take it. */
export function videoType(file: Pick<File, 'name' | 'type'>): string | undefined {
  return Object.values(TYPES).includes(file.type) ? file.type : TYPES[ending(file.name)]
}

export function isVideo(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type.startsWith('video/') || (!file.type && !!videoType(file))
}

/** Why a file cannot be posted, or undefined if it can as far as can be told before sending it. */
export function videoProblem(file: NamedFile, info: VideoInfo = {}): string | undefined {
  if (!videoType(file)) return 'Bluesky takes MP4, MOV, WebM and MPEG videos. That file is another kind.'
  if (!file.size) return 'That video file is empty.'
  if (file.size > MAX_VIDEO_BYTES) return 'That video is too large. Bluesky takes videos up to 300 MB.'
  // A little leeway: a "ten-minute" recording often runs a few frames over, and Bluesky has the final say.
  if (info.duration && info.duration >= MAX_VIDEO_SECONDS + 1) return 'That video is too long. Bluesky takes videos up to 10 minutes.'
}

/**
 * Reads a video's shape and length. A browser cannot open every kind Bluesky accepts (iPhone HEVC, say),
 * so what it cannot read is left out rather than refused.
 */
export function readVideo(url: string, timeoutMs = 10_000): Promise<VideoInfo> {
  return new Promise((resolve) => {
    const el = document.createElement('video')
    const finish = (info: VideoInfo) => {
      clearTimeout(timer)
      el.onloadedmetadata = el.onerror = null
      el.removeAttribute('src')
      el.load()
      resolve(info)
    }
    const timer = setTimeout(() => finish({}), timeoutMs)
    el.preload = 'metadata'
    el.muted = true
    el.onerror = () => finish({})
    el.onloadedmetadata = () =>
      finish({
        ...(el.videoWidth && el.videoHeight ? { width: el.videoWidth, height: el.videoHeight } : {}),
        ...(Number.isFinite(el.duration) ? { duration: el.duration } : {}),
      })
    el.src = url
  })
}

/** A failure already put into words for the person posting. */
class VideoError extends Error {}

/** What went wrong, for the person posting, from the names Bluesky gives its failures. */
export function videoErrorText(e: unknown): string {
  if (e instanceof VideoError) return e.message
  const code = e instanceof XRPCError ? e.error : ''
  const detail = e instanceof Error ? e.message : ''
  switch (code) {
    case 'UnsupportedContentType':
      return 'Bluesky does not take that kind of video.'
    case 'VideoTooLarge':
      return 'That video is too large for Bluesky.'
    case 'VideoTooLong':
      return 'That video is too long for Bluesky.'
    case 'BadAspectRatio':
      return 'That video is too tall or too wide for Bluesky.'
    case 'DailyLimitExceeded':
      return 'You have reached Bluesky’s daily limit for videos. Try again tomorrow.'
    case 'TooManyOpenUploads':
      return 'Too many videos are being uploaded at once. Try again in a few minutes.'
    case 'UploadForbidden':
      return `Bluesky will not take videos from this account yet. ${detail}`.trim()
    case 'ServiceOverloaded':
      return 'Bluesky’s video service is busy. Try again in a few minutes.'
  }
  if (isPassing(e)) return 'The video could not be sent. Check your connection and try again.'
  return `The video could not be uploaded. ${detail}`.trim()
}

/** What went wrong while Bluesky was converting the video. */
export function jobErrorText(job: Pick<AppBskyVideoDefs.JobStatus, 'error' | 'failureCode' | 'message'>): string {
  switch (job.error) {
    case 'video_too_long':
      return 'That video is too long for Bluesky.'
    case 'bad_aspect_ratio':
      return 'That video is too tall or too wide for Bluesky.'
    case 'unsupported_codec':
      return 'Bluesky cannot read that video’s format. Saving it as an MP4 (H.264) may help.'
    case 'encoded_video_too_large':
      return 'That video is too large once Bluesky has converted it. Try a shorter one.'
  }
  switch (job.failureCode) {
    case 'pds_upload_failure':
      return 'Bluesky converted the video but could not save it to your account. Try again.'
    case 'pds_upload_unsupported_blob_size':
      return 'Your account’s server does not take videos this large. Try a shorter one.'
    default:
      return 'Bluesky could not process that video.'
  }
}

/**
 * Where Bluesky has got to. Its percentage starts again at each step and can sit at 0 for a long while,
 * which looks stuck, so it is shown only for the conversion, and only once that is moving.
 */
export function jobStep({ state, progress }: Pick<AppBskyVideoDefs.JobStatus, 'state' | 'progress'>): { step: string; done?: number } {
  switch (state) {
    case 'JOB_STATE_CREATED':
      return { step: 'Waiting for Bluesky to start on the video…' }
    case 'JOB_STATE_ENCODING':
      return { step: 'Bluesky is converting the video…', ...(progress && { done: progress / 100 }) }
    case 'JOB_STATE_ENCODED':
    case 'JOB_STATE_SCANNING':
    case 'JOB_STATE_SCANNED':
      return { step: 'Bluesky is checking the video…' }
    case 'JOB_STATE_UPLOADING':
    case 'JOB_STATE_UPLOADED':
      return { step: 'Bluesky is saving the video to your account…' }
    default:
      return { step: 'Bluesky is processing the video…' }
  }
}

/** Whether an error is the kind that may well go away if the same request is made again. */
function isPassing(e: unknown): boolean {
  if (!(e instanceof XRPCError)) return e instanceof TypeError
  // The library reports a request that never got an answer as status 1.
  const status: number = e.status
  return status === 1 || status === 408 || status === 429 || status >= 500
}

export type SendPart = (
  url: string,
  token: string,
  part: Blob,
  opts: { signal: AbortSignal; onSent(bytes: number): void },
) => Promise<void>

/** Sends one part. `fetch` cannot say how much has gone out, so this uses the older request that can. */
const sendPartByXhr: SendPart = (url, token, part, { signal, onSent }) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    const abort = () => xhr.abort()
    signal.addEventListener('abort', abort, { once: true })
    xhr.timeout = UPLOAD_TIMEOUT_MS
    xhr.upload.onprogress = (e) => onSent(Math.min(e.loaded, part.size))
    xhr.onerror = xhr.ontimeout = () => reject(new TypeError('Failed to send'))
    xhr.onabort = () => reject(signal.reason)
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve()
      let body: { error?: string; message?: string } = {}
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        // An error page from something in between; the status says enough.
      }
      reject(new XRPCError(xhr.status, body.error, body.message))
    }
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    xhr.open('POST', url)
    xhr.setRequestHeader('authorization', `Bearer ${token}`)
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.send(part)
  })

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })
}

async function withRetries<T>(attempts: number, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await run()
    } catch (e) {
      signal.throwIfAborted()
      if (attempt >= attempts || !isPassing(e)) throw e
      await wait(500 * 2 ** (attempt - 1), signal)
    }
  }
}

/** The parts of the signed-in agent that uploading needs. */
export type VideoAgent = Pick<AtpAgent, 'com' | 'dispatchUrl'>

interface UploadOptions {
  info?: VideoInfo
  signal: AbortSignal
  onProgress?(p: VideoProgress): void
  /** Replaced in tests. */
  fetch?: typeof fetch
  sendPart?: SendPart
}

/** Uploads a video and waits until Bluesky has it ready to post. Aborting gives the upload up. */
export async function uploadVideo(
  agent: VideoAgent,
  file: File,
  { info = {}, signal, onProgress, fetch: base, sendPart = sendPartByXhr }: UploadOptions,
): Promise<BlobRef> {
  // A plain client, not a signed-in one: the login must never be sent to the video service. It gets
  // short-lived passes instead, each good for one purpose.
  const service = new AtpBaseClient({ service: VIDEO_SERVICE, fetch: withTimeout(base) })
  const video = service.app.bsky.video
  const pass = async (aud: string, lxm: string, exp?: number) =>
    (await withRetries(3, signal, () => agent.com.atproto.server.getServiceAuth({ aud, lxm, exp }, { signal }))).data.token
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

  await checkLimits()

  // This pass lets the video service save the finished video to the account's own server.
  let token = ''
  let tokenEnds = 0
  let renewing: Promise<string> | undefined
  const uploadToken = (renew = false) => {
    if (!renew && token && Date.now() < tokenEnds - 60_000) return Promise.resolve(token)
    renewing ??= (async () => {
      const exp = Math.floor(Date.now() / 1000) + TOKEN_SECONDS
      token = await pass(`did:web:${agent.dispatchUrl.hostname}`, 'com.atproto.repo.uploadBlob', exp)
      tokenEnds = exp * 1000
      return token
    })().finally(() => (renewing = undefined))
    return renewing
  }

  onProgress?.({ stage: 'uploading', done: 0 })
  const firstToken = await uploadToken()
  const mimeType = videoType(file)!
  const { data: plan } = await video.startUpload(
    {
      sizeBytes: file.size,
      mimeType,
      // The file's own name can say more than its owner means to share.
      name: `video.${mimeType === 'video/quicktime' ? 'mov' : mimeType.split('/')[1]}`,
      ...(info.duration && { durationMs: Math.round(info.duration * 1000) }),
      ...(info.width && info.height && { width: info.width, height: info.height }),
    },
    { headers: bearer(firstToken), signal },
  )
  const { jobId, partSizeBytes, partCount } = plan

  let job: AppBskyVideoDefs.JobStatus
  try {
    if (partCount !== Math.ceil(file.size / partSizeBytes)) throw new Error('Bluesky’s answer did not make sense.')
    const all = Array.from({ length: partCount }, (_, i) => i + 1)
    await sendParts(all)
    // The bytes have gone; what is left is Bluesky's work.
    onProgress?.({ stage: 'processing' })
    job = await finish(all)
  } catch (e) {
    // Frees the place this upload holds: Bluesky allows only a few unfinished ones.
    if (token) void video.abortUpload({ jobId }, { headers: bearer(token) }).catch(() => {})
    throw e
  }
  return untilReady(job)

  async function checkLimits() {
    const auth = bearer(await pass(VIDEO_SERVICE_DID, 'app.bsky.video.getUploadLimits'))
    let limits
    try {
      limits = (await withRetries(3, signal, () => video.getUploadLimits(undefined, { headers: auth, signal }))).data
    } catch (e) {
      // "You may not upload" comes back as a failure too, with the reason in its message.
      const refused = e instanceof XRPCError && e.status === 401 && !/^(invalid_token|missing_)/.test(e.error)
      if (refused) throw new VideoError(limitText(e.message))
      throw e
    }
    if (!limits.canUpload) throw new VideoError(limitText(limits.message))
    if (limits.remainingDailyVideos === 0 || (limits.remainingDailyBytes ?? Infinity) < file.size) {
      throw new VideoError('That would go over Bluesky’s daily limit for videos. Try again tomorrow.')
    }
  }

  async function sendParts(numbers: number[]) {
    const size = (n: number) => Math.min(partSizeBytes, file.size - (n - 1) * partSizeBytes)
    const sent = new Map<number, number>()
    const already = file.size - numbers.reduce((sum, n) => sum + size(n), 0)
    const report = (n: number, bytes: number) => {
      sent.set(n, bytes)
      const total = already + [...sent.values()].reduce((a, b) => a + b, 0)
      onProgress?.({ stage: 'uploading', done: total / file.size })
    }
    const queue = [...numbers]
    // One part failing for good stops the others, so nothing is still sending once this has thrown.
    const stop = new AbortController()
    const either = AbortSignal.any([signal, stop.signal])
    const worker = async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
        const part = n
        const from = (part - 1) * partSizeBytes
        const url = `${VIDEO_SERVICE}/xrpc/app.bsky.video.uploadPart?${new URLSearchParams({ jobId, partNumber: String(part) })}`
        const send = async (renew?: boolean) =>
          sendPart(url, await uploadToken(renew), file.slice(from, from + size(part)), {
            signal: either,
            onSent: (bytes) => report(part, bytes),
          })
        await withRetries(PART_ATTEMPTS, either, () =>
          send().catch((e) => {
            // A long upload can outlast its pass.
            if (e instanceof XRPCError && e.status === 401) return send(true)
            throw e
          }),
        )
        report(part, size(part))
      }
    }
    const workers = Array.from({ length: Math.min(PARTS_AT_ONCE, numbers.length) }, worker)
    try {
      await Promise.all(workers)
    } catch (e) {
      stop.abort(e)
      await Promise.allSettled(workers)
      throw e
    }
  }

  /**
   * Asks for the parts to be put together. If the answer is lost the service may have done it all the
   * same, so its own account of the upload decides what happens next, not the failure.
   */
  async function finish(all: number[]): Promise<AppBskyVideoDefs.JobStatus> {
    // The service keeps this pass to save the finished video with, so it should have its full life left.
    const auth = { headers: bearer(await uploadToken(true)), signal }
    let failures = 0
    let checks = 0
    for (;;) {
      try {
        return (await video.finishUpload({ jobId }, auth)).data.jobStatus
      } catch (e) {
        signal.throwIfAborted()
        const { data: status } = await withRetries(3, signal, () => video.getUploadStatus({ jobId }, auth))
        if (status.state === 'completed' && status.jobStatus) return status.jobStatus
        if (status.state === 'finishing' && ++checks < FINISHING_CHECKS) {
          await wait(1000, signal)
          continue
        }
        if (status.state !== 'created' || ++failures >= FINISH_ATTEMPTS) throw e
        const missing = all.filter((n) => !status.receivedParts.includes(n))
        if (missing.length) await sendParts(missing)
        else await wait(500 * 2 ** (failures - 1), signal)
      }
    }
  }

  async function untilReady(job: AppBskyVideoDefs.JobStatus): Promise<BlobRef> {
    let failures = 0
    for (;;) {
      // Looked at before the state: a video Bluesky has seen before "fails" with the earlier copy attached.
      if (job.blob) return job.blob
      if (job.state === 'JOB_STATE_FAILED') throw new VideoError(jobErrorText(job))
      if (job.state === 'JOB_STATE_COMPLETED') throw new VideoError(jobErrorText({}))
      onProgress?.({ stage: 'processing', ...jobStep(job) })
      await wait(POLL_MS, signal)
      try {
        job = (await video.getJobStatus({ jobId: job.jobId }, { signal })).data.jobStatus
        failures = 0
      } catch (e) {
        signal.throwIfAborted()
        if (!isPassing(e) || ++failures >= POLL_FAILURES) throw e
        await wait(POLL_RETRY_MS, signal)
      }
    }
  }
}

function limitText(message?: string): string {
  if (message && /confirm your email/i.test(message)) return 'Confirm your email address in the Bluesky app before posting videos.'
  if (message && /daily/i.test(message)) return 'You have reached Bluesky’s daily limit for videos. Try again tomorrow.'
  return `Bluesky is not taking videos from this account at the moment. ${message ?? ''}`.trim()
}
