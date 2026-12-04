import {
  AtpAgent,
  DEFAULT_LABEL_SETTINGS,
  moderatePost,
  type AppBskyFeedDefs,
  type ModerationCause,
  type ModerationOpts,
} from '@atproto/api'

type PostView = AppBskyFeedDefs.PostView

/**
 * What to use before the person's own settings have loaded: Bluesky's defaults,
 * with adult content off. Erring that way means a slow start can hide too much
 * for a moment, but never shows something the person has asked not to see.
 */
export function defaultModerationOpts(userDid?: string): ModerationOpts {
  return {
    userDid,
    prefs: {
      adultContentEnabled: false,
      labels: { ...DEFAULT_LABEL_SETTINGS },
      labelers: AtpAgent.appLabelers.map((did) => ({ did, labels: {} })),
      mutedWords: [],
      hiddenPosts: [],
    },
    labelDefs: {},
  }
}

/** The moderation settings chosen in Bluesky: label preferences, subscribed labelers, muted words and hidden posts. */
export async function loadModerationOpts(agent: AtpAgent): Promise<ModerationOpts> {
  const prefs = await agent.getPreferences()
  // Asks Bluesky to include the labels from every labeler the person subscribes to.
  agent.configureLabelers(prefs.moderationPrefs.labelers.map((l) => l.did))
  const labelDefs = await agent.getLabelDefinitions(prefs)
  return { userDid: agent.session?.did, prefs: prefs.moderationPrefs, labelDefs }
}

/**
 * Mutes and blocks made in this window take effect at once. Bluesky reports
 * them on each post's author, but posts already on screen were fetched before.
 */
export type AccountOverrides = ReadonlyMap<string, { muted?: boolean; blocking?: string }>

export interface Verdict {
  /** Left out of a column altogether. */
  drop: boolean
  /** Folded behind a "Show" button, with this as the reason. */
  fold?: string
  /** The fold cannot be opened (a block, or a moderator's hide). */
  foldLocked: boolean
  /** Images and video are covered, with this as the reason. */
  coverMedia?: string
  /** The cover cannot be lifted (adult content while it is turned off in Bluesky's settings). */
  mediaLocked: boolean
}

/** Bluesky's own labels carry no display names; these are the ones its app uses. */
const LABEL_NAMES: Record<string, string> = {
  porn: 'Adult content',
  sexual: 'Sexually suggestive',
  nudity: 'Non-sexual nudity',
  'graphic-media': 'Graphic media',
  gore: 'Graphic media',
  '!hide': 'Hidden by moderators',
  '!warn': 'Content warning',
}

export function causeText(cause: ModerationCause): string {
  switch (cause.type) {
    case 'blocking':
      return cause.source.type === 'list' ? `Blocked by list “${cause.source.list.name}”` : 'You blocked this account'
    case 'blocked-by':
      return 'This account has blocked you'
    case 'block-other':
      return 'Blocked'
    case 'muted':
      return cause.source.type === 'list' ? `Muted by list “${cause.source.list.name}”` : 'Muted account'
    case 'mute-word':
      return 'Contains a muted word'
    case 'hidden':
      return 'A post you hid'
    case 'label': {
      const locales = cause.labelDef.locales ?? []
      const name = (locales.find((l) => l.lang.startsWith('en')) ?? locales[0])?.name
      return name || LABEL_NAMES[cause.label.val] || cause.label.val
    }
  }
}

function withOverrides(post: PostView, overrides?: AccountOverrides): PostView {
  const o = overrides?.get(post.author.did)
  if (!o) return post
  const viewer = { ...post.author.viewer }
  if ('muted' in o) viewer.muted = o.muted
  if ('blocking' in o) viewer.blocking = o.blocking
  return { ...post, author: { ...post.author, viewer } }
}

/**
 * How a post should be shown, following the person's settings. In a `thread`
 * (a conversation someone opened) nothing disappears silently: what a column
 * would leave out is folded there instead, with the reason given.
 */
export function judgePost(
  post: PostView,
  opts: ModerationOpts,
  where: 'list' | 'thread',
  overrides?: AccountOverrides,
): Verdict {
  const decision = moderatePost(withOverrides(post, overrides), opts)
  const list = decision.ui('contentList')
  const media = decision.ui('contentMedia')
  const shared = {
    coverMedia: media.blur ? causeText(media.blurs[0]) : undefined,
    mediaLocked: media.blur && media.noOverride,
  }
  if (where === 'list') {
    return {
      drop: list.filter,
      fold: list.blur ? causeText(list.blurs[0]) : undefined,
      foldLocked: list.blur && list.noOverride,
      ...shared,
    }
  }
  const view = decision.ui('contentView')
  return {
    drop: false,
    fold: view.blur ? causeText(view.blurs[0]) : list.filter ? causeText(list.filters[0]) : undefined,
    foldLocked: view.blur && view.noOverride,
    ...shared,
  }
}
