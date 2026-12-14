import { BSKY_LABELER_DID, type AtpAgent } from '@atproto/api'

/** The broad reasons Bluesky's own app offers, in the same order. */
export const REPORT_REASONS = [
  { type: 'com.atproto.moderation.defs#reasonSpam', label: 'Spam', hint: 'Excessive mentions or replies, or unwanted ads' },
  { type: 'com.atproto.moderation.defs#reasonRude', label: 'Harassment or hate', hint: 'Abuse, bullying, threats or hate speech' },
  { type: 'com.atproto.moderation.defs#reasonMisleading', label: 'Misleading', hint: 'Scams, impersonation or false information' },
  { type: 'com.atproto.moderation.defs#reasonSexual', label: 'Unwanted sexual content', hint: 'Nudity or porn without a label' },
  { type: 'com.atproto.moderation.defs#reasonViolation', label: 'Breaks the rules', hint: 'Illegal content or another breach of Bluesky’s rules' },
  { type: 'com.atproto.moderation.defs#reasonOther', label: 'Something else', hint: 'Say what in the details' },
] as const

export type ReportReason = (typeof REPORT_REASONS)[number]['type']

/** Bluesky caps the free text of a report at 2,000 characters. */
export const REPORT_DETAILS_MAX = 2000

export function reportInput(post: { uri: string; cid: string }, reason: ReportReason, details: string) {
  const text = details.trim().slice(0, REPORT_DETAILS_MAX)
  return {
    reasonType: reason,
    ...(text && { reason: text }),
    subject: { $type: 'com.atproto.repo.strongRef', uri: post.uri, cid: post.cid },
  }
}

/**
 * Sends a report about a post to Bluesky's moderation team. It is addressed to their
 * moderation service explicitly, as Bluesky's own app does, rather than left to whatever
 * the account's server picks; the request still goes through that server.
 */
export async function reportPost(agent: AtpAgent, post: { uri: string; cid: string }, reason: ReportReason, details: string) {
  await agent.createModerationReport(reportInput(post, reason, details), {
    encoding: 'application/json',
    headers: { 'atproto-proxy': `${BSKY_LABELER_DID}#atproto_labeler` },
  })
}

/** Blocks an account and returns the block record's URI, which undoing the block needs. */
export async function blockAccount(agent: AtpAgent, me: string, did: string) {
  const { uri } = await agent.app.bsky.graph.block.create({ repo: me }, { subject: did, createdAt: new Date().toISOString() })
  return uri
}
