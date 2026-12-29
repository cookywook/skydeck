import type { BrowserContext, Route } from '@playwright/test'

/**
 * A stand-in for Bluesky, served to the page by intercepting its requests. It
 * models what skydeck's reliability rests on: refresh tokens are single-use, an
 * access token stops working once it has been replaced, and the network can fail.
 */

export const ME = { did: 'did:plc:me', handle: 'me.test' }
/** A second account the same person can sign in to. */
export const WORK = { did: 'did:plc:work', handle: 'work.test' }

let serial = 0
/** A well-formed content ID; Bluesky's client rejects responses with malformed ones. Posts are told apart by URI. */
const CID = 'bafyreid6azttravsadj3meakoxrx33n54xapexwvhuwfdhl5caunblrk4u'
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

export interface Author {
  did: string
  handle: string
  displayName?: string
  viewer?: { muted?: boolean; blocking?: string; following?: string }
}

export const person = (name: string, extra: Partial<Author> = {}): Author => ({
  did: `did:plc:${name}`,
  handle: `${name}.test`,
  displayName: name[0].toUpperCase() + name.slice(1),
  ...extra,
})

export function makePost(author: Author, text: string, opts: { labels?: string[]; replyCount?: number; minutesAgo?: number; langs?: string[]; embed?: object } = {}) {
  const id = `p${++serial}`
  const uri = `at://${author.did}/app.bsky.feed.post/${id}`
  return {
    uri,
    cid: CID,
    author,
    record: { $type: 'app.bsky.feed.post', text, createdAt: at(opts.minutesAgo ?? 1), ...(opts.langs && { langs: opts.langs }) },
    ...(opts.embed && { embed: opts.embed }),
    indexedAt: at(opts.minutesAgo ?? 1),
    replyCount: opts.replyCount ?? 0,
    repostCount: 0,
    likeCount: 0,
    viewer: {},
    labels: (opts.labels ?? []).map((val) => ({
      src: 'did:plc:ar7c4by46qjdydhdevvrndac',
      uri,
      val,
      cts: at(1),
    })),
  }
}

export type Post = ReturnType<typeof makePost>

/** A thread node as getPostThread returns it. Leave `replies` out to mark where the fetch stopped. */
export interface ThreadNode {
  post: Post
  replies?: ThreadNode[]
}

export class FakeBluesky {
  /** Refresh tokens the server still accepts, and the account each is for. Using one spends it. */
  private refreshTokens = new Map<string, typeof ME>()
  /** The access token currently valid for each account, by DID; any other is answered with ExpiredToken. */
  private accessTokens = new Map<string, string>()
  private issued = 0

  timeline: Post[] = []
  /** Home timelines for accounts that see something other than `timeline`, by DID. */
  timelines = new Map<string, Post[]>()
  threads = new Map<string, { node: ThreadNode; parents: Post[] }>()
  profiles = new Map<string, Author & { followersCount?: number }>()
  authorFeeds = new Map<string, Post[]>()
  /** Custom feeds by at:// URI. */
  feeds = new Map<string, Post[]>()
  /** Lists by at:// URI, with the posts their members made. */
  lists = new Map<string, { name: string; purpose: 'curatelist' | 'modlist'; posts: Post[] }>()
  /** Who liked which post, newest first. */
  likes: { by: Author; post: Post }[] = []
  /** What every search finds. */
  searchResults: Post[] = []
  /** When set, every request fails as if the network were down. */
  offline = false
  /** Methods that get no answer at all, as on a connection that died during sleep. */
  stalled = new Set<string>()
  /** How many requests have been left unanswered. */
  stalledCalls = 0
  /** Every XRPC method called, in order. */
  calls: string[] = []
  /** The records the page created, as it sent them. */
  records: { repo: string; collection: string; record: Record<string, any> }[] = []
  /** The records the page deleted, by at:// URI. Timelines still show a deleted post, as Bluesky's can for a while. */
  deletedRecords: string[] = []
  /** Methods that are answered with an error. */
  failing = new Set<string>()
  /** The reports the page sent, with the service each was addressed to. */
  reports: { body: Record<string, any>; proxy?: string }[] = []

  /** Whose server each finished video was to be saved to, by DID. */
  videoOwners: string[] = []
  /** The parts of videos the page uploaded, by number. */
  videoParts = new Map<number, number>()
  /** What the video service says when asked about a video it is processing. Replaced to hold or fail one. */
  videoJob: () => Record<string, unknown> = () => ({
    state: 'JOB_STATE_COMPLETED',
    blob: { $type: 'blob', ref: { $link: CID }, mimeType: 'video/mp4', size: 1000 },
  })

  /** Issues a login and returns the session as skydeck stores it. */
  issueSession(account = ME) {
    const n = ++this.issued
    const refreshJwt = `refresh-${n}`
    const accessJwt = `access-${n}`
    this.refreshTokens.set(refreshJwt, account)
    this.accessTokens.set(account.did, accessJwt)
    return { ...account, accessJwt, refreshJwt, active: true }
  }

  /** The login can no longer be renewed: another device spent the token, or it lapsed. */
  revokeAll() {
    for (const account of [ME, WORK]) this.revoke(account)
  }

  /** The same, for one account. */
  revoke(account: typeof ME) {
    for (const [token, owner] of this.refreshTokens) if (owner.did === account.did) this.refreshTokens.delete(token)
    this.accessTokens.delete(account.did)
  }

  /** Access tokens last minutes; this ends the current one, so the next request must renew. */
  expireAccess() {
    this.accessTokens.clear()
  }

  private listView(uri: string) {
    const { name, purpose } = this.lists.get(uri)!
    return { uri, cid: CID, name, purpose: `app.bsky.graph.defs#${purpose}`, creator: ME, indexedAt: at(1) }
  }

  async install(context: BrowserContext) {
    await context.route('https://bsky.social/xrpc/**', (route) => this.handle(route))
    await context.route('https://video.bsky.app/xrpc/**', (route) => this.handleVideo(route))
  }

  /** The video service: a separate host, which takes only the passes the account's server issues. */
  private async handleVideo(route: Route) {
    const request = route.request()
    const url = new URL(request.url())
    const method = url.pathname.replace('/xrpc/app.bsky.video.', '')
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'authorization, content-type',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    this.calls.push(`app.bsky.video.${method}`)
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) })
    const pass = method === 'getUploadLimits' ? 'pass did:web:video.bsky.app app.bsky.video.getUploadLimits' : 'pass did:web:bsky.social com.atproto.repo.uploadBlob'
    if (method !== 'getJobStatus' && request.headers()['authorization'] !== `Bearer ${pass}`) {
      return json({ error: 'invalid_token', message: 'invalid_token' }, 401)
    }
    const job = (status: object) => ({ jobStatus: { jobId: 'job', did: ME.did, ...status } })
    switch (method) {
      case 'getUploadLimits':
        return json({ canUpload: true, remainingDailyVideos: 25, remainingDailyBytes: 10_000_000_000 })
      case 'startUpload': {
        const { sizeBytes } = request.postDataJSON() as { sizeBytes: number }
        const partSizeBytes = Math.ceil(sizeBytes / 2)
        return json({ jobId: 'upload', partSizeBytes, partCount: 2, expiresAt: at(-60) })
      }
      case 'uploadPart': {
        const partNumber = Number(url.searchParams.get('partNumber'))
        const sizeBytes = request.postDataBuffer()?.length ?? 0
        this.videoParts.set(partNumber, sizeBytes)
        return json({ partNumber, sizeBytes })
      }
      case 'finishUpload':
        return json({ completedJobId: 'job', ...job({ state: 'JOB_STATE_CREATED' }) })
      case 'getJobStatus':
        return json(job(this.videoJob()))
      case 'abortUpload':
        return json({ state: 'aborted' })
      default:
        return json({ error: 'MethodNotImplemented' }, 501)
    }
  }

  private async handle(route: Route) {
    const url = new URL(route.request().url())
    const method = url.pathname.replace('/xrpc/', '')
    if (this.offline) return route.abort('internetdisconnected')
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'authorization, content-type, atproto-accept-labelers, atproto-proxy',
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    // Left unanswered: the page has to give up on the request itself.
    if (this.stalled.has(method)) return void this.stalledCalls++
    this.calls.push(method)
    const auth = route.request().headers()['authorization']?.replace('Bearer ', '') ?? ''
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(body),
      })
    const fail = (error: string, status = 400) => json({ error, message: error }, status)

    if (method === 'com.atproto.server.refreshSession') {
      const owner = this.refreshTokens.get(auth)
      if (!owner) return fail('ExpiredToken')
      // Single use, as on Bluesky.
      this.refreshTokens.delete(auth)
      const next = this.issueSession(owner)
      return json({ ...next, didDoc: undefined })
    }
    if (method === 'com.atproto.server.createSession') {
      const { identifier } = route.request().postDataJSON() as { identifier: string }
      const account = [ME, WORK].find((a) => a.handle === identifier)
      return account ? json(this.issueSession(account)) : fail('AuthenticationRequired', 401)
    }
    const me = [ME, WORK].find((a) => auth && this.accessTokens.get(a.did) === auth)
    if (!me) return fail('ExpiredToken')
    if (method === 'com.atproto.server.getSession') return json({ ...me, active: true, emailConfirmed: true })

    if (this.failing.has(method)) return fail('InternalServerError', 500)

    const q = url.searchParams
    switch (method) {
      case 'app.bsky.feed.getTimeline':
        return json({ feed: (this.timelines.get(me.did) ?? this.timeline).map((post) => ({ post })) })
      case 'app.bsky.feed.getFeed':
        return json({ feed: (this.feeds.get(q.get('feed')!) ?? []).map((post) => ({ post })) })
      case 'app.bsky.feed.getListFeed': {
        const list = this.lists.get(q.get('list')!)
        return list ? json({ feed: list.posts.map((post) => ({ post })) }) : fail('UnknownList')
      }
      case 'app.bsky.graph.getLists':
        return json({ lists: [...this.lists.keys()].filter((uri) => uri.startsWith(`at://${q.get('actor')}/`)).map((uri) => this.listView(uri)) })
      case 'app.bsky.graph.getList': {
        const uri = q.get('list')!
        return this.lists.has(uri) ? json({ list: this.listView(uri), items: [] }) : fail('InvalidRequest')
      }
      case 'com.atproto.identity.resolveHandle':
        return json({ did: `did:plc:${q.get('handle')!.replace('.test', '')}` })
      case 'app.bsky.feed.searchPosts':
        return json({ posts: this.searchResults })
      case 'app.bsky.notification.listNotifications':
        return json({
          notifications: this.likes.map(({ by, post }, i) => ({
            uri: `at://${by.did}/app.bsky.feed.like/like${i}`,
            cid: CID,
            author: by,
            reason: 'like',
            reasonSubject: post.uri,
            record: { $type: 'app.bsky.feed.like', subject: { uri: post.uri, cid: post.cid }, createdAt: at(1) },
            isRead: false,
            indexedAt: at(1),
          })),
        })
      case 'app.bsky.feed.getPosts':
        return json({ posts: this.likes.map((l) => l.post).filter((p) => q.getAll('uris').includes(p.uri)) })
      case 'app.bsky.actor.getPreferences':
        return json({ preferences: [] })
      case 'app.bsky.labeler.getServices':
        return json({ views: [] })
      case 'app.bsky.feed.getPostThread': {
        const t = this.threads.get(q.get('uri')!)
        if (!t) return fail('NotFound')
        const node = (n: ThreadNode): object => ({
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: n.post,
          ...(n.replies && { replies: n.replies.map(node) }),
        })
        const thread = node(t.node) as Record<string, unknown>
        let tip = thread
        for (const p of [...t.parents].reverse()) {
          const parent = { $type: 'app.bsky.feed.defs#threadViewPost', post: p, replies: [] }
          tip.parent = parent
          tip = parent
        }
        return json({ thread })
      }
      case 'app.bsky.actor.getProfile': {
        const p = this.profiles.get(q.get('actor')!)
        return p ? json({ followersCount: 0, followsCount: 0, postsCount: 0, ...p }) : fail('NotFound')
      }
      case 'app.bsky.feed.getAuthorFeed':
        return json({ feed: (this.authorFeeds.get(q.get('actor')!) ?? []).map((post) => ({ post })) })
      case 'com.atproto.repo.createRecord': {
        const { repo, collection, record } = route.request().postDataJSON() as { repo: string; collection: string; record: Record<string, any> }
        this.records.push({ repo, collection, record })
        return json({ uri: `at://${me.did}/${collection}/3rec${this.calls.length}`, cid: CID })
      }
      case 'com.atproto.repo.uploadBlob': {
        const body = route.request().postDataBuffer()
        const mimeType = route.request().headers()['content-type']
        return json({ blob: { $type: 'blob', ref: { $link: CID }, mimeType, size: body?.length ?? 0 } })
      }
      case 'com.atproto.server.getServiceAuth':
        if (q.get('lxm') === 'com.atproto.repo.uploadBlob') this.videoOwners.push(me.did)
        return json({ token: `pass ${q.get('aud')} ${q.get('lxm')}` })
      case 'com.atproto.repo.deleteRecord': {
        const { repo, collection, rkey } = route.request().postDataJSON() as { repo: string; collection: string; rkey: string }
        // An account can only delete its own records.
        if (repo !== me.did) return fail('InvalidRequest')
        this.deletedRecords.push(`at://${repo}/${collection}/${rkey}`)
        return json({})
      }
      case 'com.atproto.moderation.createReport': {
        const body = route.request().postDataJSON() as Record<string, any>
        this.reports.push({ body, proxy: route.request().headers()['atproto-proxy'] })
        return json({ id: this.reports.length, ...body, reportedBy: me.did, createdAt: at(0) })
      }
      case 'app.bsky.graph.muteActor':
      case 'app.bsky.graph.unmuteActor':
        return route.fulfill({ status: 200, headers: cors })
      default:
        return fail('MethodNotImplemented', 501)
    }
  }
}
