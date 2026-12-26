import type { BrowserContext, Route } from '@playwright/test'

/**
 * A stand-in for Bluesky, served to the page by intercepting its requests. It
 * models what skydeck's reliability rests on: refresh tokens are single-use, an
 * access token stops working once it has been replaced, and the network can fail.
 */

export const ME = { did: 'did:plc:me', handle: 'me.test' }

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

export function makePost(author: Author, text: string, opts: { labels?: string[]; replyCount?: number; minutesAgo?: number; langs?: string[] } = {}) {
  const id = `p${++serial}`
  const uri = `at://${author.did}/app.bsky.feed.post/${id}`
  return {
    uri,
    cid: CID,
    author,
    record: { $type: 'app.bsky.feed.post', text, createdAt: at(opts.minutesAgo ?? 1), ...(opts.langs && { langs: opts.langs }) },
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
  /** Refresh tokens the server still accepts. Using one spends it. */
  private refreshTokens = new Set<string>()
  /** The access token currently valid; any other is answered with ExpiredToken. */
  private accessToken = ''
  private issued = 0

  timeline: Post[] = []
  threads = new Map<string, { node: ThreadNode; parents: Post[] }>()
  profiles = new Map<string, Author & { followersCount?: number }>()
  authorFeeds = new Map<string, Post[]>()
  /** Custom feeds by at:// URI. */
  feeds = new Map<string, Post[]>()
  /** Lists by at:// URI, with the posts their members made. */
  lists = new Map<string, { name: string; purpose: 'curatelist' | 'modlist'; posts: Post[] }>()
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
  records: { collection: string; record: Record<string, any> }[] = []
  /** The reports the page sent, with the service each was addressed to. */
  reports: { body: Record<string, any>; proxy?: string }[] = []

  /** Issues a login and returns the session as skydeck stores it. */
  issueSession() {
    const n = ++this.issued
    const refreshJwt = `refresh-${n}`
    this.refreshTokens.add(refreshJwt)
    this.accessToken = `access-${n}`
    return { ...ME, accessJwt: this.accessToken, refreshJwt, active: true }
  }

  /** The login can no longer be renewed: another device spent the token, or it lapsed. */
  revokeAll() {
    this.refreshTokens.clear()
    this.accessToken = ''
  }

  /** Access tokens last minutes; this ends the current one, so the next request must renew. */
  expireAccess() {
    this.accessToken = `access-expired-${++this.issued}`
  }

  private listView(uri: string) {
    const { name, purpose } = this.lists.get(uri)!
    return { uri, cid: CID, name, purpose: `app.bsky.graph.defs#${purpose}`, creator: ME, indexedAt: at(1) }
  }

  async install(context: BrowserContext) {
    await context.route('https://bsky.social/xrpc/**', (route) => this.handle(route))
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
      if (!this.refreshTokens.has(auth)) return fail('ExpiredToken')
      // Single use, as on Bluesky.
      this.refreshTokens.delete(auth)
      const next = this.issueSession()
      return json({ ...next, didDoc: undefined })
    }
    if (method === 'com.atproto.server.getSession') {
      if (auth !== this.accessToken) return fail('ExpiredToken')
      return json({ ...ME, active: true, emailConfirmed: true })
    }
    if (auth !== this.accessToken) return fail('ExpiredToken')

    const q = url.searchParams
    switch (method) {
      case 'app.bsky.feed.getTimeline':
        return json({ feed: this.timeline.map((post) => ({ post })) })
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
        return json({ notifications: [] })
      case 'app.bsky.feed.getPosts':
        return json({ posts: [] })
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
        const { collection, record } = route.request().postDataJSON() as { collection: string; record: Record<string, any> }
        this.records.push({ collection, record })
        return json({ uri: `at://${ME.did}/${collection}/3rec${this.calls.length}`, cid: CID })
      }
      case 'com.atproto.repo.uploadBlob': {
        const body = route.request().postDataBuffer()
        const mimeType = route.request().headers()['content-type']
        return json({ blob: { $type: 'blob', ref: { $link: CID }, mimeType, size: body?.length ?? 0 } })
      }
      case 'com.atproto.repo.deleteRecord':
        return json({})
      case 'com.atproto.moderation.createReport': {
        const body = route.request().postDataJSON() as Record<string, any>
        this.reports.push({ body, proxy: route.request().headers()['atproto-proxy'] })
        return json({ id: this.reports.length, ...body, reportedBy: ME.did, createdAt: at(0) })
      }
      case 'app.bsky.graph.muteActor':
      case 'app.bsky.graph.unmuteActor':
        return route.fulfill({ status: 200, headers: cors })
      default:
        return fail('MethodNotImplemented', 501)
    }
  }
}
