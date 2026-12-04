import { describe, expect, it } from 'vitest'
import { BLUESKY_SERVICE, parseService, serviceHost } from './service'

describe('parseService', () => {
  it('signs in to Bluesky when nothing is set', () => {
    expect(parseService(undefined)).toBe(BLUESKY_SERVICE)
    expect(parseService('')).toBe(BLUESKY_SERVICE)
    expect(parseService('  ')).toBe(BLUESKY_SERVICE)
  })

  it('accepts a server with or without https:// and a trailing slash', () => {
    expect(parseService('https://pds.example.com')).toBe('https://pds.example.com')
    expect(parseService('https://pds.example.com/')).toBe('https://pds.example.com')
    expect(parseService('pds.example.com')).toBe('https://pds.example.com')
    expect(parseService('PDS.Example.com:8443')).toBe('https://pds.example.com:8443')
  })

  it('refuses addresses the security policy could not name', () => {
    expect(() => parseService('http://pds.example.com')).toThrow(/https/)
    expect(() => parseService('https://pds.example.com/xrpc')).toThrow(/just the server/)
    expect(() => parseService('https://pds.example.com/?a=1')).toThrow(/just the server/)
    expect(() => parseService('https://')).toThrow(/not a valid/)
  })
})

describe('serviceHost', () => {
  it('drops the scheme', () => {
    expect(serviceHost('https://pds.example.com:8443')).toBe('pds.example.com:8443')
  })
})
