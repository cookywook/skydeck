import { describe, expect, it, vi } from 'vitest'
import { XRPCError } from '@atproto/api'
import { isVideo, jobErrorText, jobStep, uploadVideo, videoErrorText, videoProblem, videoType, type SendPart, type VideoAgent, type VideoProgress } from './video'

const CID = 'bafyreid6azttravsadj3meakoxrx33n54xapexwvhuwfdhl5caunblrk4u'
const BLOB = { $type: 'blob', ref: { $link: CID }, mimeType: 'video/mp4', size: 9 }
const PART = 4

const file = (name: string, type = '', size = 10) => ({ name, type, size })

describe('videoType', () => {
  it('goes by the file ending when the browser gives no type, or its own name for one', () => {
    expect(videoType(file('a.mp4', 'video/mp4'))).toBe('video/mp4')
    expect(videoType(file('IMG_1.MOV'))).toBe('video/quicktime')
    expect(videoType(file('a.m4v', 'video/x-m4v'))).toBe('video/mp4')
    expect(videoType(file('a.mkv', 'video/x-matroska'))).toBeUndefined()
  })

  it('tells videos from other files, including kinds Bluesky does not take', () => {
    expect(isVideo(file('a.mkv', 'video/x-matroska'))).toBe(true)
    expect(isVideo(file('IMG_1.MOV'))).toBe(true)
    expect(isVideo(file('a.png', 'image/png'))).toBe(false)
  })
})

describe('videoProblem', () => {
  const clip = file('a.mp4', 'video/mp4')

  it('refuses what Bluesky would refuse', () => {
    expect(videoProblem(file('a.mkv', 'video/x-matroska'))).toContain('another kind')
    expect(videoProblem({ ...clip, size: 300_000_001 })).toContain('300 MB')
    expect(videoProblem({ ...clip, size: 0 })).toContain('empty')
    expect(videoProblem(clip, { duration: 660 })).toContain('10 minutes')
  })

  it('lets the rest through, including a video whose length could not be read', () => {
    expect(videoProblem({ ...clip, size: 300_000_000 }, { duration: 600.4 })).toBeUndefined()
    expect(videoProblem(clip)).toBeUndefined()
  })
})

describe('jobStep', () => {
  it('shows a percentage only while the conversion is moving, so a wait never reads as stuck at 0%', () => {
    expect(jobStep({ state: 'JOB_STATE_CREATED', progress: 0 }).done).toBeUndefined()
    expect(jobStep({ state: 'JOB_STATE_ENCODING', progress: 0 }).done).toBeUndefined()
    expect(jobStep({ state: 'JOB_STATE_ENCODING', progress: 40 }).done).toBe(0.4)
    expect(jobStep({ state: 'JOB_STATE_SCANNING', progress: 100 }).done).toBeUndefined()
  })
})

/** The video service, with each method's answers replaceable by a test. */
function setUp(answers: Record<string, (n: number, req: Request) => unknown> = {}) {
  const calls: string[] = []
  const asked: { aud: string; lxm?: string }[] = []
  const parts = new Map<number, string>()
  const started: Record<string, unknown>[] = []
  const counts: Record<string, number> = {}
  const job = (state: string, extra = {}) => ({ jobStatus: { jobId: 'job', did: 'did:plc:me', state, ...extra } })
  const usual: typeof answers = {
    getUploadLimits: () => ({ canUpload: true }),
    startUpload: () => ({ jobId: 'up', partSizeBytes: PART, partCount: 3, expiresAt: '2030-01-01T00:00:00Z' }),
    finishUpload: () => ({ completedJobId: 'job', ...job('JOB_STATE_CREATED') }),
    getJobStatus: (n) => (n === 1 ? job('JOB_STATE_ENCODING', { progress: 40 }) : job('JOB_STATE_COMPLETED', { blob: BLOB })),
    abortUpload: () => ({ state: 'aborted' }),
  }
  const server = async (input: RequestInfo | URL) => {
    const req = input as Request
    const method = new URL(req.url).pathname.split('.').at(-1)!
    calls.push(method)
    expect(req.headers.get('authorization') ?? '').not.toContain('login')
    if (method === 'startUpload') started.push(await req.clone().json())
    const n = (counts[method] = (counts[method] ?? 0) + 1)
    const answer = (answers[method] ?? usual[method])(n, req)
    if (answer instanceof Response) return answer
    return Response.json(answer)
  }
  const sendPart: SendPart = async (url, _token, part) => {
    parts.set(Number(new URL(url).searchParams.get('partNumber')), await part.text())
  }
  const agent = {
    dispatchUrl: new URL('https://shard.host.bsky.network/'),
    com: {
      atproto: {
        server: {
          getServiceAuth: async (q: { aud: string; lxm?: string }) => {
            asked.push(q)
            return { data: { token: `pass-${asked.length}` } }
          },
        },
      },
    },
  } as unknown as VideoAgent
  const progress: VideoProgress[] = []
  const upload = new AbortController()
  const run = (part = sendPart) =>
    uploadVideo(agent, new File(['0123456789'], 'holiday in Rome.mov', { type: 'video/quicktime' }), {
      info: { width: 64, height: 36, duration: 1.5 },
      signal: upload.signal,
      onProgress: (p) => progress.push(p),
      fetch: server as typeof fetch,
      sendPart: part,
    })
  return { run, sendPart, calls, asked, parts, started, progress, upload, job }
}

const failure = (status: number, error: string, message = error) => Response.json({ error, message }, { status })

/** Runs through the waits between tries without taking the time. */
async function quickly<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers()
  try {
    const result = run()
    result.catch(() => {})
    let settled = false
    result.then(() => (settled = true), () => (settled = true))
    for (let i = 0; i < 2000 && !settled; i++) await vi.advanceTimersByTimeAsync(250)
    return await result
  } finally {
    vi.useRealTimers()
  }
}

describe('uploadVideo', () => {
  it('sends every part, waits for processing and returns the finished video', async () => {
    const t = setUp()
    const blob = await quickly(() => t.run())
    expect(blob.ref.toString()).toBe(CID)
    expect(Object.fromEntries(t.parts)).toEqual({ 1: '0123', 2: '4567', 3: '89' })
    // The file's own name stays private.
    expect(t.started[0]).toEqual({ sizeBytes: 10, mimeType: 'video/quicktime', name: 'video.mov', durationMs: 1500, width: 64, height: 36 })
    expect(t.progress).toContainEqual({ stage: 'uploading', done: 1 })
    expect(t.progress).toContainEqual({ stage: 'processing', step: 'Bluesky is converting the video…', done: 0.4 })
    expect(t.calls).not.toContain('abortUpload')
  })

  it('asks for a pass to the video service and one to the account’s own server', async () => {
    const t = setUp()
    await quickly(() => t.run())
    expect(t.asked[0]).toMatchObject({ aud: 'did:web:video.bsky.app', lxm: 'app.bsky.video.getUploadLimits' })
    expect(t.asked[1]).toMatchObject({ aud: 'did:web:shard.host.bsky.network', lxm: 'com.atproto.repo.uploadBlob' })
  })

  it('says why Bluesky will not take a video, before sending any of it', async () => {
    const t = setUp({
      getUploadLimits: () =>
        Response.json({ canUpload: false, error: 'email_check_failed', message: 'Confirm your email address to upload videos' }, { status: 401 }),
    })
    const err = await quickly(() => t.run()).catch((e) => e)
    expect(videoErrorText(err)).toContain('Confirm your email address')
    expect(t.calls).toEqual(['getUploadLimits'])
  })

  it('sends a part again when the connection drops', async () => {
    const t = setUp()
    let failed = false
    await quickly(() =>
      t.run(async (...args) => {
        if (args[0].endsWith('partNumber=2') && !failed) {
          failed = true
          throw new TypeError('Failed to send')
        }
        return t.sendPart(...args)
      }),
    )
    expect(t.parts.size).toBe(3)
  })

  it('gets a new pass when a long upload outlasts the first', async () => {
    const t = setUp()
    const used: string[] = []
    await quickly(() =>
      t.run(async (url, token, ...rest) => {
        used.push(token)
        if (token === 'pass-2') throw new XRPCError(401, 'AuthRequired')
        return t.sendPart(url, token, ...rest)
      }),
    )
    expect(t.parts.size).toBe(3)
    expect(used).toContain('pass-3')
  })

  it('frees the upload’s place when a part cannot be sent', async () => {
    const t = setUp()
    const err = await quickly(() =>
      t.run(async () => {
        throw new XRPCError(400, 'PartSizeMismatch')
      }),
    ).catch((e) => e)
    expect(err).toBeInstanceOf(XRPCError)
    expect(t.calls.at(-1)).toBe('abortUpload')
  })

  it('carries on when the answer to the last step is lost but Bluesky has the video', async () => {
    const t = setUp({
      finishUpload: () => failure(502, 'BadGateway'),
      getUploadStatus: () => ({
        jobId: 'up',
        partSizeBytes: PART,
        partCount: 3,
        receivedParts: [1, 2, 3],
        expiresAt: '2030-01-01T00:00:00Z',
        state: 'completed',
        completedJobId: 'job',
        jobStatus: { jobId: 'job', did: 'did:plc:me', state: 'JOB_STATE_CREATED' },
      }),
    })
    expect((await quickly(() => t.run())).ref.toString()).toBe(CID)
  })

  it('sends again only the parts Bluesky says are missing', async () => {
    const t = setUp({
      finishUpload: (n) =>
        n === 1
          ? failure(400, 'MissingParts')
          : { completedJobId: 'job', jobStatus: { jobId: 'job', did: 'did:plc:me', state: 'JOB_STATE_CREATED' } },
      getUploadStatus: () => ({ jobId: 'up', partSizeBytes: PART, partCount: 3, receivedParts: [1, 3], expiresAt: '2030-01-01T00:00:00Z', state: 'created' }),
    })
    const sent: string[] = []
    await quickly(() =>
      t.run((url, ...rest) => {
        sent.push(new URL(url).searchParams.get('partNumber')!)
        return t.sendPart(url, ...rest)
      }),
    )
    expect(sent).toEqual(['1', '2', '3', '2'])
  })

  it('uses the earlier copy of a video Bluesky has processed before', async () => {
    const t = setUp({
      getJobStatus: () => ({ jobStatus: { jobId: 'job', did: 'did:plc:me', state: 'JOB_STATE_FAILED', error: 'already_exists', blob: BLOB } }),
    })
    expect((await quickly(() => t.run())).ref.toString()).toBe(CID)
  })

  it('keeps waiting through a short loss of connection while processing', async () => {
    const t = setUp({
      getJobStatus: (n) => {
        if (n < 4) throw new TypeError('Failed to fetch')
        return { jobStatus: { jobId: 'job', did: 'did:plc:me', state: 'JOB_STATE_COMPLETED', blob: BLOB } }
      },
    })
    expect((await quickly(() => t.run())).ref.toString()).toBe(CID)
  })

  it('says what was wrong with a video Bluesky could not process', async () => {
    const t = setUp({
      getJobStatus: () => ({ jobStatus: { jobId: 'job', did: 'did:plc:me', state: 'JOB_STATE_FAILED', error: 'unsupported_codec' } }),
    })
    const err = await quickly(() => t.run()).catch((e) => e)
    expect(videoErrorText(err)).toBe(jobErrorText({ error: 'unsupported_codec' }))
  })

  it('stops when the video is removed, and gives up its place', async () => {
    const t = setUp()
    const err = await quickly(() =>
      t.run(async () => {
        t.upload.abort()
        throw t.upload.signal.reason
      }),
    ).catch((e) => e)
    expect(err.name).toBe('AbortError')
    expect(t.calls.at(-1)).toBe('abortUpload')
    expect(t.calls).not.toContain('finishUpload')
  })
})
