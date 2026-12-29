import { describe, expect, it } from 'vitest'
import { pickedGif } from './gifs'

const gif = (uri: string, description = '') => pickedGif({ uri, title: 'A title', description })
const KLIPY = 'https://static.klipy.com/ii/a8ada81a/35/be/RFw6Hv.gif'

describe('pickedGif', () => {
  it('plays a Klipy GIF from Bluesky’s copy, in the shape the address gives', () => {
    expect(gif(`${KLIPY}?hh=200&ww=400&mp4=aaa&webm=bbb`)).toMatchObject({
      ratio: 2,
      sources: [
        { src: 'https://k.gifs.bsky.app/ii/a8ada81a/35/be/bbb.webm', type: 'video/webm' },
        { src: 'https://k.gifs.bsky.app/ii/a8ada81a/35/be/aaa.mp4', type: 'video/mp4' },
      ],
    })
  })

  it('plays an older Tenor GIF from Bluesky’s copy', () => {
    expect(gif('https://media.tenor.com/abc-1AAAAC/hello-there.gif?hh=100&ww=100')?.sources.map((s) => s.src)).toEqual([
      'https://t.gifs.bsky.app/abc-1AAAP3/hello-there.webm',
      'https://t.gifs.bsky.app/abc-1AAAP1/hello-there.mp4',
    ])
  })

  it('describes it with the alt text, or the title when there is none', () => {
    const uri = `${KLIPY}?hh=200&ww=400&mp4=aaa`
    expect(gif(uri, 'Alt: A cat falls over')?.alt).toBe('A cat falls over')
    expect(gif(uri, 'ALT: A cat')?.alt).toBe('A cat')
    expect(gif(uri)?.alt).toBe('A title')
  })

  it('leaves every other link alone', () => {
    for (const uri of [
      'not a link',
      'https://example.com/cat.gif?hh=200&ww=400&mp4=aaa',
      KLIPY,
      `${KLIPY}?hh=200&ww=400`,
      `${KLIPY}?hh=0&ww=400&mp4=aaa`,
      `${KLIPY}?hh=200&ww=400&mp4=../../aaa`,
      'https://media.tenor.com/abc/hello.gif?hh=100&ww=100',
    ]) {
      expect(gif(uri), uri).toBeUndefined()
    }
  })
})
