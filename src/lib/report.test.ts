import { describe, expect, it } from 'vitest'
import { REPORT_DETAILS_MAX, reportInput } from './report'

const post = { uri: 'at://did:plc:bob/app.bsky.feed.post/1', cid: 'bafy' }

describe('reportInput', () => {
  it('points the report at the exact version of the post', () => {
    expect(reportInput(post, 'com.atproto.moderation.defs#reasonSpam', '')).toEqual({
      reasonType: 'com.atproto.moderation.defs#reasonSpam',
      subject: { $type: 'com.atproto.repo.strongRef', uri: post.uri, cid: post.cid },
    })
  })

  it('trims the details and keeps them within Bluesky’s limit', () => {
    expect(reportInput(post, 'com.atproto.moderation.defs#reasonOther', '  scam link  ').reason).toBe('scam link')
    expect(reportInput(post, 'com.atproto.moderation.defs#reasonOther', 'x'.repeat(3000)).reason).toHaveLength(REPORT_DETAILS_MAX)
  })
})
