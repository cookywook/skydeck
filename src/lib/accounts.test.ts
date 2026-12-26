import { describe, expect, it } from 'vitest'
import type { AtpPersistSessionHandler, AtpSessionData } from '@atproto/api'
import { Accounts, assignColumns } from './accounts'
import type { ColumnConfig } from './columns'
import { SessionManager, type AgentLike } from './session'
import { exportColumns, parseColumns } from './settings'

const tokens = (name: string, refreshJwt = `${name}-0`): AtpSessionData => ({
  refreshJwt,
  accessJwt: `access-${refreshJwt}`,
  handle: `${name}.test`,
  did: `did:plc:${name}`,
  active: true,
})

/** Every account can sign in with its name, and every renewal issues new tokens. */
let serial = 0
class FakeAgent implements AgentLike {
  constructor(private persist: AtpPersistSessionHandler) {}
  async login({ identifier }: { identifier: string }) {
    await this.persist('create', tokens(identifier, `${identifier}-${++serial}`))
  }
  async resumeSession(s: AtpSessionData) {
    await this.persist('update', { ...s, refreshJwt: `${s.refreshJwt}+` })
  }
}

function setup(stored: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(stored).map(([k, v]) => [k, JSON.stringify(v)]))
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
  const make = () => new Accounts(storage, (store) => new SessionManager(store, (p) => new FakeAgent(p), undefined, 10))
  return { data, make }
}

const dids = (a: Accounts<FakeAgent>) => a.list.map((x) => x.did)

describe('Accounts', () => {
  it('carries over a login stored before there could be several', async () => {
    const { make } = setup({ 'skydeck.session': tokens('me') })
    const accounts = make()
    await accounts.start()
    expect(accounts.list.map((a) => [a.session.handle, a.session.status])).toEqual([['me.test', 'ok']])
  })

  it('keeps each account’s login apart, and brings both back on the next start', async () => {
    const { make, data } = setup({ 'skydeck.session': tokens('me') })
    const accounts = make()
    await accounts.start()
    await accounts.signIn('work', 'pw')
    expect(JSON.parse(data.get('skydeck.session')!).did).toBe('did:plc:me')

    const next = make()
    await next.start()
    expect(next.list.map((a) => [a.did, a.session.status])).toEqual([
      ['did:plc:me', 'ok'],
      ['did:plc:work', 'ok'],
    ])
  })

  it('renews an account already here instead of adding it twice', async () => {
    const { make } = setup({ 'skydeck.session': tokens('me') })
    const accounts = make()
    await accounts.start()
    await accounts.signIn('me', 'pw')
    expect(dids(accounts)).toEqual(['did:plc:me'])
    expect(accounts.list[0].session.status).toBe('ok')
  })

  it('remembers an account whose login has lapsed', async () => {
    const { make, data } = setup({ 'skydeck.session': tokens('me') })
    const accounts = make()
    await accounts.start()
    await accounts.signIn('work', 'pw')
    data.delete('skydeck.session.did:plc:work')

    const next = make()
    await next.start()
    expect(next.list.map((a) => [a.session.handle, a.session.status])).toEqual([
      ['me.test', 'ok'],
      ['work.test', 'signed-out'],
    ])
  })

  it('switches when the only account is asked for and a different one signs in', async () => {
    const { make, data } = setup({ 'skydeck.session': tokens('me') })
    await (async () => {
      const first = make()
      await first.start()
      await first.signIn('me', 'pw')
      data.delete('skydeck.session')
    })()
    data.set('skydeck.accounts', JSON.stringify([{ did: 'did:plc:me', handle: 'me.test', key: 'skydeck.session' }]))
    const accounts = make()
    await accounts.start()
    await accounts.signIn('other', 'pw', accounts.list[0])
    expect(dids(accounts)).toEqual(['did:plc:other'])
    expect(dids(make())).toEqual(['did:plc:other'])
  })

  it('follows another window adding and removing an account', async () => {
    const { make } = setup({ 'skydeck.session': tokens('me') })
    const [a, b] = [make(), make()]
    await a.start()
    await b.start()
    await a.signIn('work', 'pw')
    await b.storageChanged('skydeck.accounts')
    expect(dids(b)).toEqual(['did:plc:me', 'did:plc:work'])
    expect(b.list[1].session.status).toBe('ok')

    const kept = b.list[1]
    await a.signOut(a.list[0])
    await b.storageChanged('skydeck.session')
    await b.storageChanged('skydeck.accounts')
    expect(b.list).toEqual([kept])
  })

  it('ignores an account list it cannot read', () => {
    const { make } = setup({ 'skydeck.session': tokens('me'), 'skydeck.accounts': [null, { did: 1 }, 'x'] })
    expect(dids(make())).toEqual(['did:plc:me'])
  })
})

describe('assignColumns', () => {
  const me = { did: 'did:plc:me', handle: 'me.test' }
  const work = { did: 'did:plc:work', handle: 'work.test' }
  const home: ColumnConfig = { id: 'home', kind: 'home', title: 'Home' }

  it('names the main account on its columns once there is a second', () => {
    const theirs = { ...home, id: 'w', account: work }
    expect(assignColumns([home, theirs], [me, work])).toEqual([{ ...home, account: me }, theirs])
  })

  it('leaves a lone account’s columns unnamed, and another account’s columns named', () => {
    const theirs = { ...home, id: 'w', account: work }
    expect(assignColumns([{ ...home, account: me }, theirs], [me])).toEqual([home, theirs])
  })

  it('returns the same list when nothing needs changing', () => {
    const cols = [home]
    expect(assignColumns(cols, [me])).toBe(cols)
    expect(assignColumns(cols, [])).toBe(cols)
  })

  it('survives export and import', () => {
    const cols = [{ ...home, account: work }]
    expect(parseColumns(exportColumns(cols))).toEqual(cols)
    expect(parseColumns(JSON.stringify([{ ...home, account: { did: 5 } }]))).toEqual([home])
  })
})
