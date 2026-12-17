import { describe, expect, it } from 'vitest'
import type { AppBskyFeedDefs } from '@atproto/api'
import { summarise } from './alerts'
import { cleanShields, exportedShields, mentions, nextEnd, postText, spoilerTopic, splitWords, type SpoilerShield } from './spoilers'
import { exportColumns } from './settings'

const NOW = Date.UTC(2026, 11, 17)
const DAY = 86_400_000

function post(record: Record<string, unknown>, embed?: unknown): AppBskyFeedDefs.PostView {
  return {
    uri: 'at://did:a/app.bsky.feed.post/1',
    cid: 'c',
    author: { did: 'did:a', handle: 'alice.test' },
    record: { $type: 'app.bsky.feed.post', createdAt: '2026-12-17T00:00:00Z', ...record },
    ...(embed !== undefined && { embed }),
    indexedAt: '2026-12-17T00:00:00Z',
  } as AppBskyFeedDefs.PostView
}

const doomsday: SpoilerShield = { id: 'd', topic: 'Avengers: Doomsday', words: ['Doctor Doom', 'Doomsday'], until: NOW + 30 * DAY }

describe('mentions', () => {
  it('matches whole words in any case, ignoring punctuation and accents', () => {
    expect(mentions('DOOMSDAY was wild!!', ['doomsday'])).toBe(true)
    expect(mentions("Doomsday's ending though", ['Doomsday'])).toBe(true)
    expect(mentions('Pokémon spoilers', ['pokemon'])).toBe(true)
  })

  it('does not match part of a longer word', () => {
    expect(mentions('a new author', ['Thor'])).toBe(false)
    expect(mentions('doomscrolling again', ['Doom'])).toBe(false)
  })

  it('matches phrases, including run together as a hashtag', () => {
    expect(mentions('saw Avengers: Doomsday today', ['Avengers Doomsday'])).toBe(true)
    expect(mentions('#AvengersDoomsday', ['Avengers: Doomsday'])).toBe(true)
    expect(mentions('the Avengers had a doomsday device', ['Avengers Doomsday'])).toBe(false)
  })

  it('ignores blank words', () => {
    expect(mentions('anything', ['', '  ', '!!'])).toBe(false)
  })
})

describe('postText', () => {
  it('includes hashtags, image descriptions, link cards and quoted posts', () => {
    const quoted = post({ text: 'hi', facets: [{ index: { byteStart: 0, byteEnd: 2 }, features: [{ tag: 'MCU' }] }] }, {
      $type: 'app.bsky.embed.recordWithMedia#view',
      media: { $type: 'app.bsky.embed.images#view', images: [{ alt: 'cinema ticket' }] },
      record: {
        record: {
          $type: 'app.bsky.embed.record#viewRecord',
          value: { text: 'the quoted words' },
          embeds: [{ $type: 'app.bsky.embed.external#view', external: { title: 'Review', description: 'no holding back' } }],
        },
      },
    })
    const text = postText(quoted)
    for (const part of ['hi', 'MCU', 'cinema ticket', 'the quoted words', 'Review', 'no holding back']) expect(text).toContain(part)
  })
})

describe('spoilerTopic', () => {
  it('names the topic a post may spoil', () => {
    expect(spoilerTopic(post({ text: 'Doctor Doom wins?!' }), [doomsday])).toBe('Avengers: Doomsday')
    expect(spoilerTopic(post({ text: 'just Avengers: Doomsday thoughts' }), [{ ...doomsday, words: [] }])).toBe('Avengers: Doomsday')
  })

  it('catches the topic in a quoted post or an image description', () => {
    const quote = post({ text: 'oh no' }, { $type: 'app.bsky.embed.record#view', record: { value: { text: 'Doomsday ending explained' } } })
    expect(spoilerTopic(quote, [doomsday])).toBe('Avengers: Doomsday')
    const image = post({ text: '' }, { $type: 'app.bsky.embed.images#view', images: [{ alt: 'Doctor Doom unmasked' }] })
    expect(spoilerTopic(image, [doomsday])).toBe('Avengers: Doomsday')
  })

  it('leaves other posts alone', () => {
    expect(spoilerTopic(post({ text: 'lovely weather' }), [doomsday])).toBeUndefined()
    expect(spoilerTopic(post({ text: 'Doomsday' }), [])).toBeUndefined()
  })
})

describe('shields over time', () => {
  it('finds when the next one ends', () => {
    const soon = { ...doomsday, id: 's', until: NOW + DAY }
    const over = { ...doomsday, id: 'o', until: NOW - DAY }
    expect(nextEnd([doomsday, soon, over], NOW)).toBe(NOW + DAY)
    expect(nextEnd([over], NOW)).toBeUndefined()
  })

  it('drops ended and malformed shields when loading', () => {
    const list = [doomsday, { ...doomsday, id: 'old', until: NOW - 1 }, { topic: '  ', until: NOW + DAY }, null, 'x', { topic: 'Dune', until: NOW + DAY }]
    expect(cleanShields(list, NOW).map((s) => s.topic)).toEqual(['Avengers: Doomsday', 'Dune'])
  })

  it('travels in the exported settings file', () => {
    const file = exportColumns([], [], [doomsday])
    expect(exportedShields(file, NOW)).toEqual([doomsday])
    // Older files say nothing about spoilers, so the current ones stay.
    expect(exportedShields(JSON.stringify({ columns: [] }), NOW)).toBeUndefined()
    expect(exportedShields('[]', NOW)).toBeUndefined()
  })
})

describe('splitWords', () => {
  it('splits on commas and lines, drops a leading # and repeats', () => {
    expect(splitWords('Doom, #MCU\nDoctor Doom,, doom ')).toEqual(['Doom', 'MCU', 'Doctor Doom'])
  })
})

describe('desktop alerts', () => {
  it('hold back the text of a post that may spoil a topic', () => {
    const item = { kind: 'post' as const, key: 'p', post: { ...post({ text: 'Doomsday: everyone dies' }), author: { did: 'did:b', handle: 'bob.test' } }, label: 'replied to you' }
    expect(summarise([item], [doomsday])).toEqual({ title: '@bob.test replied to you', body: 'Possible spoiler: Avengers: Doomsday' })
    expect(summarise([item]).body).toBe('Doomsday: everyone dies')
  })
})
