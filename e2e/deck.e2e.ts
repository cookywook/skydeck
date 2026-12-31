import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { FakeBluesky, ME, WORK, makePost, person, type Post } from './fake-bluesky'

// Playwright runs these tests in Node; the project has no other use for Node's types.
declare const Buffer: { from(data: string, encoding: 'base64'): any }

const alice = person('alice')
const bob = person('bob')

const HOME = { id: 'home', kind: 'home', title: 'Home' }

/** Starts the deck signed in, with only a Home column unless others are given. */
async function start(context: BrowserContext, fake: FakeBluesky, session = fake.issueSession(), columns: object[] = [HOME]) {
  await fake.install(context)
  await context.addInitScript(
    ({ session, columns }) => {
      // Only the first load is seeded: later windows and reloads see what the app itself stored.
      if (localStorage.getItem('e2e.seeded')) return
      localStorage.setItem('e2e.seeded', '1')
      localStorage.setItem('skydeck.session', JSON.stringify(session))
      localStorage.setItem('skydeck.columns', JSON.stringify(columns))
    },
    { session, columns },
  )
}

async function open(page: Page) {
  await page.goto('./')
  return page.locator('section.column').first()
}

/** Opens one part of the Settings dialog, such as Languages. */
async function openSetting(page: Page, section: 'Languages' | 'Spoilers') {
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: section }).getByRole('button').click()
}

const refresh = (page: Page) => page.getByTitle('Refresh now').click()
const signInPrompt = (page: Page) => page.getByRole('dialog', { name: 'Sign in again' })

test.describe('a column never goes quietly stale', () => {
  test('shows new posts and says when it last updated', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'first post')]
    await start(context, fake)
    const column = await open(page)

    await expect(column.getByText('first post')).toBeVisible()
    await expect(column.locator('.health')).toContainText(/updated \d+s ago/)

    fake.timeline = [makePost(bob, 'second post'), ...fake.timeline]
    await refresh(page)
    await expect(column.getByText('second post')).toBeVisible()
  })

  test('asks to sign in again when the stored login can no longer be renewed', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    fake.revokeAll()
    await open(page)

    await expect(signInPrompt(page)).toBeVisible()
    await expect(signInPrompt(page)).toContainText('the columns have stopped updating')
  })

  test('asks to sign in again when a running deck loses its login', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'before')]
    await start(context, fake)
    const column = await open(page)
    await expect(column.getByText('before')).toBeVisible()

    // As after a long sleep: the access token has lapsed and the refresh token is no longer accepted.
    fake.revokeAll()
    await refresh(page)

    await expect(signInPrompt(page)).toBeVisible()
  })

  test('keeps updating when another window has renewed the shared login', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'shared start')]
    await start(context, fake)
    const first = await open(page)
    await expect(first.getByText('shared start')).toBeVisible()

    // A second window resumes the same login, which spends the refresh token the first one holds.
    const other = await context.newPage()
    const second = await open(other)
    await expect(second.getByText('shared start')).toBeVisible()

    // Both windows' access tokens then lapse, so both must renew; only one can spend the token.
    fake.expireAccess()
    fake.timeline = [makePost(bob, 'after renewal'), ...fake.timeline]
    await Promise.all([refresh(page), refresh(other)])

    for (const [p, column] of [
      [page, first],
      [other, second],
    ] as const) {
      await expect(column.getByText('after renewal')).toBeVisible()
      await expect(signInPrompt(p)).toHaveCount(0)
    }
  })

  test('says when Bluesky cannot be reached, and recovers by itself', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'online')]
    await start(context, fake)
    const column = await open(page)
    await expect(column.getByText('online')).toBeVisible()

    fake.offline = true
    await refresh(page)
    await expect(column.locator('.health.error')).toBeVisible()
    await expect(column.locator('.health')).toContainText('last updated')

    fake.offline = false
    fake.timeline = [makePost(bob, 'back again'), ...fake.timeline]
    await refresh(page)
    await expect(column.getByText('back again')).toBeVisible()
    await expect(column.locator('.health.error')).toHaveCount(0)
  })

  test('a stuck login renewal does not stop the columns for good', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'before the stall')]
    await start(context, fake)
    await page.clock.install()
    const column = await open(page)
    await expect(column.getByText('before the stall')).toBeVisible()

    // The access token lapses and the renewal gets no answer, as after a sleep on a dead connection.
    // Every request waits for that renewal, so until the page gives up on it nothing can update.
    fake.expireAccess()
    fake.stalled.add('com.atproto.server.refreshSession')
    await refresh(page)
    // The page's clock only moves when told to, so wait for the renewal to be under way first.
    await expect.poll(() => fake.stalledCalls).toBeGreaterThan(0)
    await page.clock.runFor(25_000)
    await expect(column.locator('.health.error')).toContainText('Cannot reach Bluesky')

    fake.stalled.clear()
    fake.timeline = [makePost(bob, 'after the stall'), ...fake.timeline]
    await refresh(page)
    await expect(column.getByText('after the stall')).toBeVisible()
    await expect(column.locator('.health.error')).toHaveCount(0)
  })
})

test.describe('threads', () => {
  test('show the whole conversation, folding deep branches', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const root: Post = makePost(alice, 'the opening post', { replyCount: 2 })
    const deep = makePost(alice, 'level three')
    fake.timeline = [root]
    fake.threads.set(root.uri, {
      parents: [],
      node: {
        post: root,
        replies: [
          { post: makePost(bob, 'level one'), replies: [{ post: makePost(alice, 'level two'), replies: [{ post: deep, replies: [] }] }] },
          // Bluesky stopped here: these replies exist but were not sent.
          { post: makePost(bob, 'has more below', { replyCount: 2 }) },
        ],
      },
    })
    await start(context, fake)
    const column = await open(page)

    await column.getByText('the opening post').click()
    const panel = column.locator('.panel')
    await expect(panel.getByText('level one')).toBeVisible()
    await expect(panel.getByText('level two')).toBeVisible()
    await expect(panel.getByText('level three')).toHaveCount(0)

    await panel.getByRole('button', { name: 'Show 1 more reply' }).click()
    await expect(panel.getByText('level three')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Continue thread (2 replies) →' })).toBeVisible()
  })
})

test.describe('moderation', () => {
  test('leaves out adult content and folds posts with a warning', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [
      makePost(alice, 'an ordinary post'),
      makePost(bob, 'labelled adult', { labels: ['porn'] }),
      makePost(bob, 'behind a warning', { labels: ['!warn'] }),
    ]
    await start(context, fake)
    const column = await open(page)

    await expect(column.getByText('an ordinary post')).toBeVisible()
    await expect(column.getByText('labelled adult')).toHaveCount(0)
    await expect(column.getByText('behind a warning')).toHaveCount(0)

    const fold = column.locator('.post.folded', { hasText: 'Content warning' })
    await fold.getByRole('button', { name: 'Show' }).click()
    await expect(column.getByText('behind a warning')).toBeVisible()
  })

  test('muting someone from their profile hides their posts straight away', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const post = makePost(bob, 'bob says hi')
    fake.timeline = [post, makePost(alice, 'alice stays')]
    fake.profiles.set(bob.did, bob)
    fake.authorFeeds.set(bob.did, [post])
    await start(context, fake)
    const column = await open(page)

    await column.locator('.post', { hasText: 'bob says hi' }).getByRole('button', { name: /Bob/ }).first().click()
    const panel = column.locator('.panel')
    await panel.getByRole('button', { name: 'Mute', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Unmute' })).toBeVisible()
    expect(fake.calls).toContain('app.bsky.graph.muteActor')
    // In the profile someone opened, the post is folded rather than gone.
    await expect(panel.locator('.post.folded', { hasText: 'Muted account' })).toBeVisible()

    await panel.getByTitle('Close').click()
    await expect(column.getByText('alice stays')).toBeVisible()
    await expect(column.getByText('bob says hi')).toHaveCount(0)
  })
})

test.describe('settings', () => {
  test('gathers the options in one place, each saying what is set', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByRole('region', { name: 'Languages' })).toContainText('every language')
    await expect(settings.getByRole('region', { name: 'Spoilers' })).toContainText('No spoilers hidden')
    await expect(settings.getByRole('region', { name: 'Account' })).toContainText(`@${ME.handle}`)

    // A dialog opened from Settings goes back to Settings when it closes.
    await settings.getByRole('region', { name: 'Languages' }).getByRole('button', { name: 'Choose…' }).click()
    const languages = page.getByRole('dialog', { name: 'Languages' })
    await languages.getByLabel('English').check()
    await languages.getByRole('button', { name: 'Save' }).click()
    await expect(languages).toHaveCount(0)
    await expect(settings.getByRole('region', { name: 'Languages' })).toContainText('show English')

    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
  })

  test('a file that is not a settings file is refused in Settings', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByLabel('Settings file').evaluate((input: HTMLInputElement) => {
      const files = new DataTransfer()
      files.items.add(new File(['{"nope":1}'], 'other.json', { type: 'application/json' }))
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await expect(settings.getByRole('alert')).toHaveText('No columns found in that file.')
  })

  test('signs out from Settings', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await context.addInitScript(() => localStorage.setItem('skydeck.anthropicKey', 'sk-test'))
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
    await expect(page.getByLabel('Handle')).toBeVisible()
    // Neither the login nor the Anthropic key is left behind on a shared computer.
    const stored = () => page.evaluate(() => [localStorage.getItem('skydeck.session'), localStorage.getItem('skydeck.anthropicKey')])
    await expect.poll(stored).toEqual([null, null])
  })

  test('forgets the Anthropic key', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await context.addInitScript(() => localStorage.setItem('skydeck.anthropicKey', 'sk-test'))
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    const altText = page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Alt text' })
    await altText.getByRole('button', { name: 'Forget key' }).click()
    await expect(altText).toContainText('Add an Anthropic API key')
    await expect(altText.getByRole('button')).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('skydeck.anthropicKey'))).toBeNull()
  })

  test('keeps the sound and desktop alert choices', async ({ context, page }) => {
    const fake = new FakeBluesky()
    // Headless Chromium always says "denied", whatever permissions the test grants.
    await context.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' })
    })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    const notifications = page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Notifications' })
    const sound = notifications.getByLabel('Play a sound for new notifications')
    const alerts = notifications.getByLabel('Show desktop alerts')
    await expect(sound).toBeChecked()
    await expect(alerts).not.toBeChecked()
    await sound.click()
    await alerts.click()
    await expect(sound).not.toBeChecked()
    await expect(alerts).toBeChecked()

    await page.reload()
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(sound).not.toBeChecked()
    await expect(alerts).toBeChecked()
  })

  test('says so when the browser blocks desktop alerts', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await context.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'denied' })
    })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    const notifications = page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Notifications' })
    await notifications.getByLabel('Show desktop alerts').click()
    await expect(notifications.getByRole('alert')).toContainText('Your browser is blocking notifications')
    await expect(notifications.getByLabel('Show desktop alerts')).not.toBeChecked()
  })

  test('copies columns, languages and spoiler shields to another device', async ({ browser, context, page }) => {
    const fake = new FakeBluesky()
    await context.addInitScript(() => {
      localStorage.setItem('skydeck.languages', '["cy"]')
      const shield = { id: 'x', topic: 'Avengers: Doomsday', words: [], until: Date.now() + 86_400_000 }
      localStorage.setItem('skydeck.spoilers', JSON.stringify([shield]))
    })
    await start(context, fake, undefined, [HOME, { id: 'cats', kind: 'search', title: 'Cats', query: 'cats' }])
    await open(page)
    await page.getByRole('button', { name: 'Settings' }).click()
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export to a file' }).click()
    const file = await (await downloading).path()

    const otherContext = await browser.newContext()
    const otherFake = new FakeBluesky()
    await start(otherContext, otherFake)
    const other = await otherContext.newPage()
    await open(other)
    await expect(other.locator('section.column')).toHaveCount(1)
    await other.getByRole('button', { name: 'Settings' }).click()
    const settings = other.getByRole('dialog', { name: 'Settings' })
    await settings.getByLabel('Settings file').setInputFiles(file)
    await expect(settings.getByRole('region', { name: 'Languages' })).toContainText('show Welsh')
    await expect(settings.getByRole('region', { name: 'Spoilers' })).toContainText('Hiding spoilers for Avengers: Doomsday')
    await expect(other.locator('section.column')).toHaveCount(2)
    await expect(other.locator('section.column').nth(1)).toContainText('Cats')
    await otherContext.close()
  })
})

test.describe('language filters', () => {
  test('feeds and searches show only the chosen languages, and Home shows everything', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const english = makePost(alice, 'a post in English', { langs: ['en-GB'] })
    const japanese = makePost(bob, 'a post in Japanese', { langs: ['ja'] })
    const unsaid = makePost(bob, 'a post that does not say')
    const turkish = makePost(bob, 'Monzo, 9,4 milyar dolar değerleme üzerinden 500 milyon dolar yatırım aldı')
    fake.timeline = [english, japanese]
    fake.searchResults = [english, japanese, unsaid, turkish]
    const search = { id: 'search', kind: 'search', title: 'cats', query: 'cats' }
    await start(context, fake, undefined, [HOME, search])
    await page.goto('./')
    const [home, results] = [page.locator('section.column').nth(0), page.locator('section.column').nth(1)]
    await expect(results.getByText('a post in Japanese')).toBeVisible()

    await openSetting(page, 'Languages')
    const dialog = page.getByRole('dialog', { name: 'Languages' })
    await dialog.getByLabel('English').check()
    await dialog.getByRole('button', { name: 'Save' }).click()

    await expect(results.getByText('a post in Japanese')).toHaveCount(0)
    await expect(results.getByText('a post in English')).toBeVisible()
    await expect(results.getByText('a post that does not say')).toBeVisible()
    // Untagged, but plainly Turkish.
    await expect(results.getByText(/milyar dolar/)).toHaveCount(0)
    await expect(home.getByText('a post in Japanese')).toBeVisible()

    // The choice is kept for next time.
    await page.reload()
    await expect(results.getByText('a post in English')).toBeVisible()
    await expect(results.getByText('a post in Japanese')).toHaveCount(0)

    await openSetting(page, 'Languages')
    await dialog.getByRole('button', { name: 'Show all' }).click()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(results.getByText('a post in Japanese')).toBeVisible()
  })

  test('says so when every post in a column is in another language', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const feed = 'at://did:plc:someone/app.bsky.feed.generator/news'
    fake.feeds.set(feed, [makePost(bob, 'nur auf Deutsch', { langs: ['de'] })])
    await context.addInitScript(() => localStorage.setItem('skydeck.languages', '["en"]'))
    await start(context, fake, undefined, [{ id: 'news', kind: 'feed', title: 'News', feed }])
    const column = await open(page)

    await expect(column.getByText('No posts here in your chosen languages yet.')).toBeVisible()
    await expect(column.getByText('nur auf Deutsch')).toHaveCount(0)
  })

  test('takes a language outside the usual list, and Cancel changes nothing', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.searchResults = [makePost(alice, 'a post in Gaelic', { langs: ['gd'] }), makePost(bob, 'a post in English', { langs: ['en'] })]
    await start(context, fake, undefined, [{ id: 'search', kind: 'search', title: 'cats', query: 'cats' }])
    const column = await open(page)

    await openSetting(page, 'Languages')
    const dialog = page.getByRole('dialog', { name: 'Languages' })
    await dialog.getByLabel('Other languages').fill('gd')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(column.getByText('a post in English')).toHaveCount(0)
    await expect(column.getByText('a post in Gaelic')).toBeVisible()

    // It now has a box of its own, so it can be unticked; cancelling leaves it on.
    const languages = page.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Languages' })
    await languages.getByRole('button').click()
    await dialog.getByLabel(/Gaelic/).uncheck()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(languages).toContainText('Gaelic')
    await expect(column.getByText('a post in English')).toHaveCount(0)
  })
})

test.describe('list columns', () => {
  const MINE = `at://${ME.did}/app.bsky.graph.list/mates`
  const THEIRS = 'at://did:plc:bob/app.bsky.graph.list/writers'
  const MUTED = 'at://did:plc:bob/app.bsky.graph.list/pests'

  test('adds one of your own lists, keeps it up to date and remembers it', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.lists.set(`at://${ME.did}/app.bsky.graph.list/pests`, { name: 'My pests', purpose: 'modlist', posts: [] })
    fake.lists.set(MINE, { name: 'Mates', purpose: 'curatelist', posts: [makePost(alice, 'from a mate')] })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Add column' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add column' })
    await dialog.getByLabel('Type').selectOption('list')
    const choice = dialog.getByRole('combobox', { name: 'List', exact: true })
    await expect(choice.locator('option')).toHaveText(['Mates', 'Another list, by link…'])
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()

    const column = page.locator('section.column', { has: page.getByRole('heading', { name: 'Mates' }) })
    await expect(column.getByText('from a mate')).toBeVisible()
    await expect(column.locator('.health')).toContainText(/updated \d+s ago/)

    fake.lists.get(MINE)!.posts.unshift(makePost(bob, 'a newer one'))
    await column.getByTitle('Refresh now').click()
    await expect(column.getByText('a newer one')).toBeVisible()

    await page.reload()
    await expect(column.getByText('a newer one')).toBeVisible()

    // Deleted in Bluesky: the column says something is wrong rather than sitting on old posts.
    fake.lists.delete(MINE)
    await column.getByTitle('Refresh now').click()
    await expect(column.locator('.health.error')).toContainText('UnknownList')
  })

  test("adds someone else's list by link, but not one for muting", async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.lists.set(THEIRS, { name: 'Writers', purpose: 'curatelist', posts: [makePost(alice, 'chapter one')] })
    fake.lists.set(MUTED, { name: 'Pests', purpose: 'modlist', posts: [] })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Add column' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add column' })
    await dialog.getByLabel('Type').selectOption('list')
    await dialog.getByLabel('List link').fill('https://bsky.app/profile/bob.test/lists/pests')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByText('for muting or blocking people')).toBeVisible()

    await dialog.getByLabel('List link').fill('https://bsky.app/profile/bob.test/lists/writers')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    const column = page.locator('section.column', { has: page.getByRole('heading', { name: 'Writers' }) })
    await expect(column.getByText('chapter one')).toBeVisible()
  })

  test('still takes a link when your own lists cannot be loaded', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.lists.set(THEIRS, { name: 'Writers', purpose: 'curatelist', posts: [makePost(alice, 'chapter one')] })
    await start(context, fake)
    await open(page)
    await page.getByRole('button', { name: 'Add column' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add column' })
    fake.offline = true
    await dialog.getByLabel('Type').selectOption('list')
    await expect(dialog.getByText('Your own lists could not be loaded')).toBeVisible()
    fake.offline = false
    await dialog.getByLabel('List link').fill(THEIRS)
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('chapter one')).toBeVisible()
  })
})

/** Starts with a shield already running. Only the first load is seeded, so changes made in the app last. */
const shieldDoomsday = (context: BrowserContext) =>
  context.addInitScript(() => {
    if (localStorage.getItem('e2e.seeded')) return
    const shield = { id: 'x', topic: 'Avengers: Doomsday', words: ['Doomsday'], until: Date.now() + 86_400_000 }
    localStorage.setItem('skydeck.spoilers', JSON.stringify([shield]))
  })

test.describe('spoilers', () => {
  test('folds posts on a topic until the shield ends, and Show opens one', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'Doctor Doom was behind it all along'), makePost(bob, 'nothing to do with films')]
    await start(context, fake)
    const column = await open(page)
    await expect(column.getByText('Doctor Doom was behind it all along')).toBeVisible()

    await openSetting(page, 'Spoilers')
    const dialog = page.getByRole('dialog', { name: 'Spoilers' })
    await dialog.getByLabel('Topic').fill('Avengers: Doomsday')
    await dialog.getByLabel('Other words that give it away').fill('Doctor Doom, Doomsday')
    await dialog.getByLabel('For').selectOption({ label: '1 week' })
    await dialog.getByRole('button', { name: 'Hide spoilers' }).click()
    await expect(dialog.getByText(/^Until /)).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()

    await expect(column.getByText('Doctor Doom was behind it all along')).toHaveCount(0)
    await expect(column.getByText('nothing to do with films')).toBeVisible()
    const fold = column.locator('.post.folded', { hasText: 'Possible spoiler: Avengers: Doomsday' })

    // Still hidden after a reload, since the shield is kept until it ends.
    await page.reload()
    await expect(fold).toBeVisible()
    await fold.getByRole('button', { name: 'Show' }).click()
    await expect(column.getByText('Doctor Doom was behind it all along')).toBeVisible()
  })

  test('lets the posts back once the shield has ended', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'Doomsday ending explained')]
    await context.addInitScript(() =>
      localStorage.setItem(
        'skydeck.spoilers',
        JSON.stringify([{ id: 'x', topic: 'Avengers: Doomsday', words: ['Doomsday'], until: Date.now() + 5000 }]),
      ),
    )
    await start(context, fake)
    const column = await open(page)

    await expect(column.locator('.post.folded', { hasText: 'Possible spoiler' })).toBeVisible()
    await expect(column.getByText('Doomsday ending explained')).toBeVisible({ timeout: 15_000 })
  })

  test('a shield can be kept for longer, or stopped early', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'Doomsday ending explained')]
    await shieldDoomsday(context)
    await start(context, fake)
    const column = await open(page)
    await expect(column.locator('.post.folded', { hasText: 'Possible spoiler' })).toBeVisible()

    await openSetting(page, 'Spoilers')
    const dialog = page.getByRole('dialog', { name: 'Spoilers' })
    const until = () => page.evaluate(() => JSON.parse(localStorage.getItem('skydeck.spoilers')!)[0].until as number)
    const before = await until()
    await dialog.getByRole('button', { name: '+1 week' }).click()
    await expect.poll(until).toBe(before + 7 * 86_400_000)

    await dialog.getByRole('button', { name: 'Stop' }).click()
    await expect(column.getByText('Doomsday ending explained')).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toContainText('No spoilers hidden')
  })

  test('folds replies in an opened conversation', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const root = makePost(alice, 'what did everyone think?', { replyCount: 1 })
    fake.timeline = [root]
    fake.threads.set(root.uri, {
      parents: [],
      node: { post: root, replies: [{ post: makePost(bob, 'Doomsday broke my heart'), replies: [] }] },
    })
    await shieldDoomsday(context)
    await start(context, fake)
    const column = await open(page)

    await column.getByText('what did everyone think?').click()
    const panel = column.locator('.panel')
    await expect(panel.locator('.post.folded', { hasText: 'Possible spoiler: Avengers: Doomsday' })).toBeVisible()
    await expect(panel.getByText('Doomsday broke my heart')).toHaveCount(0)
  })

  test('keeps spoilers out of the Notifications column', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.likes = [
      { by: alice, post: makePost(ME, 'Doomsday broke my heart') },
      { by: bob, post: makePost(ME, 'nice weather today') },
    ]
    await shieldDoomsday(context)
    await start(context, fake, undefined, [{ id: 'notifications', kind: 'notifications', title: 'Notifications' }])
    const column = await open(page)

    await expect(column.getByText('nice weather today')).toBeVisible()
    await expect(column.locator('.notif', { hasText: 'Alice liked your post' })).toContainText('Possible spoiler: Avengers: Doomsday')
    await expect(column.getByText('Doomsday broke my heart')).toHaveCount(0)
  })
})

test.describe('notifications about posts with no words', () => {
  const column = [{ id: 'notifications', kind: 'notifications' as const, title: 'Notifications' }]
  const picture = (name: string, alt: string) => ({
    $type: 'app.bsky.embed.images#view',
    images: [
      {
        thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/${name}`,
        fullsize: `https://cdn.bsky.app/img/feed_fullsize/plain/${name}`,
        alt,
        aspectRatio: { width: 3, height: 4 },
      },
    ],
  })

  test('show the picture, and only when there are no words', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.likes = [
      { by: alice, post: makePost(ME, '', { embed: picture('cat', 'My cat asleep') }) },
      { by: bob, post: makePost(ME, 'dog says hello', { embed: picture('dog', 'My dog') }) },
    ]
    await start(context, fake, undefined, column)
    await context.route('https://cdn.bsky.app/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: Buffer.from(PNG, 'base64') }),
    )
    const notifications = await open(page)

    const image = notifications.locator('.notif', { hasText: 'Alice liked your post' }).getByAltText('My cat asleep')
    await expect(image).toBeVisible()
    // Whole, not cropped to a strip.
    await expect.poll(async () => (await image.boundingBox())!.height).toBe(160)
    expect((await image.boundingBox())!.width).toBe(120)
    await expect(notifications.getByText('dog says hello')).toBeVisible()
    await expect(notifications.getByAltText('My dog')).toHaveCount(0)

    await image.click()
    await expect(page.locator('.lightbox').getByAltText('My cat asleep')).toBeVisible()
  })

  test('keep labelled pictures and spoilers covered', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.likes = [
      { by: alice, post: makePost(ME, '', { embed: picture('gore', 'Something nasty'), labels: ['graphic-media'] }) },
      { by: bob, post: makePost(ME, '', { embed: picture('film', 'The ending of Doomsday') }) },
    ]
    await shieldDoomsday(context)
    await start(context, fake, undefined, column)
    const notifications = await open(page)

    await expect(notifications.locator('.notif', { hasText: 'Alice liked your post' })).toContainText('Graphic media')
    await expect(notifications.locator('.notif', { hasText: 'Bob liked your post' })).toContainText('Possible spoiler: Avengers: Doomsday')
    await expect(notifications.locator('.images')).toHaveCount(0)
  })
})

test.describe('post actions', () => {
  test('reposts from the repost button menu, and undoes it', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(alice, 'worth sharing')]
    await start(context, fake)
    const column = await open(page)

    const post = column.locator('.post', { hasText: 'worth sharing' })
    const button = post.getByTitle('Repost or quote')
    await button.click()
    // A real click: it fails if the menu is hidden or covered.
    await post.getByRole('menuitem', { name: 'Repost' }).click()
    await expect(button).toHaveClass(/on repost/)
    await expect(button).toHaveText('1')
    expect(fake.calls).toContain('com.atproto.repo.createRecord')

    await button.click()
    await post.getByRole('menuitem', { name: 'Undo repost' }).click()
    await expect(button).not.toHaveClass(/on repost/)
    expect(fake.calls).toContain('com.atproto.repo.deleteRecord')
  })
})

test.describe('blocking and reporting from a post', () => {
  test('blocks the author after asking, and their posts leave the column', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(bob, 'bob is rude'), makePost(alice, 'alice stays')]
    await start(context, fake)
    const column = await open(page)

    const post = column.locator('.post', { hasText: 'bob is rude' })
    await post.getByTitle('More options').click()
    await post.getByRole('menuitem', { name: 'Block @bob.test' }).click()
    const dialog = page.getByRole('dialog', { name: 'Block @bob.test?' })
    await dialog.getByRole('button', { name: 'Block' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(column.getByText('bob is rude')).toHaveCount(0)
    await expect(column.getByText('alice stays')).toBeVisible()
    expect(fake.records).toContainEqual({
      repo: ME.did,
      collection: 'app.bsky.graph.block',
      record: expect.objectContaining({ subject: bob.did }),
    })
  })

  test('cancelling the block leaves everything as it was', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost(bob, 'bob again')]
    await start(context, fake)
    const column = await open(page)

    const post = column.locator('.post', { hasText: 'bob again' })
    await post.getByTitle('More options').click()
    await post.getByRole('menuitem', { name: 'Block @bob.test' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(column.getByText('bob again')).toBeVisible()
    // The click inside the dialog did not fall through to the post and open the thread.
    await expect(column.locator('.panel')).toHaveCount(0)
    expect(fake.records).toHaveLength(0)
  })

  test('reports a post to Bluesky’s moderators', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const spam = makePost(bob, 'buy my coins')
    fake.timeline = [spam]
    await start(context, fake)
    const column = await open(page)

    const post = column.locator('.post', { hasText: 'buy my coins' })
    await post.getByTitle('More options').click()
    await post.getByRole('menuitem', { name: 'Report post' }).click()
    const dialog = page.getByRole('dialog', { name: 'Report post' })
    await expect(dialog.getByRole('button', { name: 'Send report' })).toBeDisabled()
    await dialog.getByRole('radio', { name: /Spam/ }).check()
    await dialog.getByLabel('Details (optional)').fill('crypto scam')
    await dialog.getByRole('button', { name: 'Send report' }).click()

    await expect(page.getByRole('dialog', { name: 'Report sent' })).toBeVisible()
    expect(fake.reports).toEqual([
      {
        body: {
          reasonType: 'com.atproto.moderation.defs#reasonSpam',
          reason: 'crypto scam',
          subject: { $type: 'com.atproto.repo.strongRef', uri: spam.uri, cid: spam.cid },
        },
        proxy: 'did:plc:ar7c4by46qjdydhdevvrndac#atproto_labeler',
      },
    ])
    await page.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('offers no block or report on your own posts', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost({ ...ME }, 'my own post')]
    await start(context, fake)
    const column = await open(page)

    await expect(column.getByText('my own post')).toBeVisible()
    await column.locator('.post', { hasText: 'my own post' }).getByTitle('More options').click()
    await expect(column.getByRole('menuitem')).toHaveText(['Delete post'])
  })
})

test.describe('deleting your own post', () => {
  const askToDelete = async (page: Page, column: Locator, text: string) => {
    const post = column.locator('.post', { hasText: text })
    await post.getByTitle('More options').click()
    await post.getByRole('menuitem', { name: 'Delete post' }).click()
    return page.getByRole('dialog', { name: 'Delete this post?' })
  }

  test('deletes it after asking, and it stays gone while Bluesky catches up', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const typo = makePost({ ...ME }, 'a post with a tpyo')
    fake.timeline = [typo, makePost(alice, 'alice stays')]
    await start(context, fake)
    const column = await open(page)

    const dialog = await askToDelete(page, column, 'tpyo')
    await expect(dialog).toContainText('a post with a tpyo')
    await expect(dialog).toContainText('cannot be undone')
    expect(fake.deletedRecords).toEqual([])
    await dialog.getByRole('button', { name: 'Delete' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(column.getByText('tpyo')).toHaveCount(0)
    expect(fake.deletedRecords).toEqual([typo.uri])

    // The timeline still returns the deleted post, alongside a newer one.
    fake.timeline = [makePost(bob, 'something newer'), ...fake.timeline]
    await refresh(page)
    await expect(column.getByText('something newer')).toBeVisible()
    await expect(column.getByText('alice stays')).toBeVisible()
    await expect(column.getByText('tpyo')).toHaveCount(0)
  })

  test('Cancel keeps the post', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost({ ...ME }, 'worth keeping')]
    await start(context, fake)
    const column = await open(page)

    const dialog = await askToDelete(page, column, 'worth keeping')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(column.getByText('worth keeping')).toBeVisible()
    expect(fake.calls).not.toContain('com.atproto.repo.deleteRecord')
  })

  test('says so when Bluesky refuses, and leaves the post in place', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [makePost({ ...ME }, 'still public')]
    fake.failing.add('com.atproto.repo.deleteRecord')
    await start(context, fake)
    const column = await open(page)

    const dialog = await askToDelete(page, column, 'still public')
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(dialog.locator('.error')).toBeVisible()
    await expect(column.getByText('still public')).toBeVisible()

    fake.failing.clear()
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(column.getByText('still public')).toHaveCount(0)
    await expect(column.getByText('Nothing here yet.')).toBeVisible()
  })

  test('an open thread says where the post was', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const root = makePost({ ...ME }, 'my question')
    const answer = makePost(alice, 'an answer')
    fake.timeline = [root]
    fake.threads.set(root.uri, { node: { post: root, replies: [{ post: answer, replies: [] }] }, parents: [] })
    await start(context, fake)
    const column = await open(page)
    await column.getByText('my question').click()

    const panel = column.locator('.panel')
    const dialog = await askToDelete(page, panel, 'my question')
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(panel.getByText('Post deleted')).toBeVisible()
    await expect(panel.getByText('an answer')).toBeVisible()
    await expect(column.getByText('my question')).toHaveCount(0)
  })
})

test.describe('writing posts', () => {
  const posts = (fake: FakeBluesky) => fake.records.filter((r) => r.collection === 'app.bsky.feed.post').map((r) => r.record)

  test('writes a new post', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('hello from the deck')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()

    await expect(composer).toHaveCount(0)
    expect(posts(fake)).toHaveLength(1)
    expect(posts(fake)[0]).toMatchObject({ text: 'hello from the deck' })
    expect(posts(fake)[0].reply).toBeUndefined()
  })

  test('replies to a post, keeping the thread root', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const root = makePost(bob, 'the start')
    const parent = makePost(alice, 'a reply')
    ;(parent.record as Record<string, unknown>).reply = {
      root: { uri: root.uri, cid: root.cid },
      parent: { uri: root.uri, cid: root.cid },
    }
    fake.timeline = [parent]
    await start(context, fake)
    const column = await open(page)

    await column.locator('.post', { hasText: 'a reply' }).getByTitle('Reply').click()
    const composer = page.getByRole('dialog', { name: 'Reply' })
    await composer.getByPlaceholder('Write your reply').fill('agreed')
    await composer.getByRole('button', { name: 'Reply', exact: true }).click()

    await expect(composer).toHaveCount(0)
    expect(posts(fake)[0]).toMatchObject({
      text: 'agreed',
      reply: { root: { uri: root.uri }, parent: { uri: parent.uri } },
    })
  })

  test('attaches an image with its alt text', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('a picture')
    // Choose the file as the picker would, without needing a file on disk.
    await composer.locator('input[type=file]').evaluate((input: HTMLInputElement, png) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
      const files = new DataTransfer()
      files.items.add(new File([bytes], 'dot.png', { type: 'image/png' }))
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, PNG)
    await composer.getByLabel('Alt text').fill('A single red dot')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()

    await expect(composer).toHaveCount(0)
    expect(fake.calls).toContain('com.atproto.repo.uploadBlob')
    const embed = posts(fake)[0].embed
    expect(embed.$type).toBe('app.bsky.embed.images')
    expect(embed.images).toHaveLength(1)
    expect(embed.images[0]).toMatchObject({ alt: 'A single red dot', image: { $type: 'blob' } })
  })

  /** Chooses a file as the picker would, without needing one on disk. */
  const pick = (composer: Locator, base64: string, name: string, type: string) =>
    composer.locator('input[type=file]').evaluate(
      (input: HTMLInputElement, { base64, name, type }) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
        const files = new DataTransfer()
        files.items.add(new File([bytes], name, { type }))
        input.files = files.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      },
      { base64, name, type },
    )

  test('posts a video once Bluesky has processed it', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const finished = fake.videoJob
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING', progress: 0 })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('a video')
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await composer.getByLabel('Alt text').fill('A blue square turning purple')

    await expect(composer.getByText('Bluesky is converting the video…', { exact: true })).toBeVisible()
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING', progress: 40 })
    await expect(composer.getByText('Bluesky is converting the video… 40%')).toBeVisible()

    fake.videoJob = finished
    await expect(composer.getByText('Ready to post')).toBeVisible()
    await composer.getByRole('button', { name: 'Post', exact: true }).click()
    await expect(composer).toHaveCount(0)

    expect([...fake.videoParts.keys()].sort()).toEqual([1, 2])
    expect(posts(fake)[0].embed).toMatchObject({
      $type: 'app.bsky.embed.video',
      video: { $type: 'blob' },
      alt: 'A blue square turning purple',
      aspectRatio: { width: 64, height: 36 },
    })
  })

  test('says why a video failed, and holds the post until it is dealt with', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const finished = fake.videoJob
    fake.videoJob = () => ({ state: 'JOB_STATE_FAILED', failureCode: 'pds_upload_failure' })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('a video')
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await expect(composer.getByRole('alert')).toContainText('could not save it to your account')
    await expect(composer.getByRole('button', { name: 'Post', exact: true })).toBeDisabled()

    fake.videoJob = finished
    await composer.getByRole('button', { name: 'Try again' }).click()
    await expect(composer.getByText('Ready to post')).toBeVisible()
  })

  test('Post can be pressed early: the post waits in the corner and goes out once', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const finished = fake.videoJob
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING', progress: 40 })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('sent early')
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()

    await expect(composer).toHaveCount(0)
    const waiting = page.getByRole('region', { name: 'Post waiting for its video' })
    await expect(waiting).toContainText('sent early')
    await expect(waiting).toContainText('Bluesky is converting the video… 40%')
    expect(posts(fake)).toHaveLength(0)

    // The deck stays usable: another post can go out in the meantime.
    await page.getByRole('button', { name: 'New post' }).click()
    await composer.getByPlaceholder("What's up?").fill('meanwhile')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()
    await expect(composer).toHaveCount(0)
    await expect(waiting).toBeVisible()

    fake.videoJob = finished
    await expect(waiting).toContainText('Posted')
    await expect(waiting).toHaveCount(0, { timeout: 8_000 })
    expect(posts(fake).map((p) => p.text)).toEqual(['meanwhile', 'sent early'])
    expect(posts(fake)[1].embed.$type).toBe('app.bsky.embed.video')
  })

  test('a waiting post whose video fails says so, and can be edited or tried again', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const finished = fake.videoJob
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING' })
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByPlaceholder("What's up?").fill('not lost')
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()

    const waiting = page.getByRole('region', { name: 'Post waiting for its video' })
    fake.videoJob = () => ({ state: 'JOB_STATE_FAILED', failureCode: 'pds_upload_failure' })
    await expect(waiting.getByRole('alert')).toContainText('Not posted.')

    await waiting.getByRole('button', { name: 'Edit' }).click()
    await expect(waiting).toHaveCount(0)
    await expect(composer.getByPlaceholder("What's up?")).toHaveValue('not lost')
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING' })
    await composer.getByRole('button', { name: 'Try again' }).click()
    await composer.getByRole('button', { name: 'Post', exact: true }).click()

    fake.videoJob = () => ({ state: 'JOB_STATE_FAILED' })
    await expect(waiting.getByRole('alert')).toBeVisible()
    fake.videoJob = finished
    await waiting.getByRole('button', { name: 'Try again' }).click()
    await expect(waiting).toContainText('Posted')
    expect(posts(fake).map((p) => p.text)).toEqual(['not lost'])
  })

  test('a waiting post never goes out from another account when its own is signed out', async ({ context, page }) => {
    const fake = new FakeBluesky()
    const finished = fake.videoJob
    fake.videoJob = () => ({ state: 'JOB_STATE_ENCODING' })
    await start(context, fake)
    await context.addInitScript(
      ({ me, work }) => {
        localStorage.setItem('skydeck.session.did:plc:work', JSON.stringify(work))
        localStorage.setItem('skydeck.accounts', JSON.stringify([
          { ...me, key: 'skydeck.session' },
          { did: work.did, handle: work.handle, key: 'skydeck.session.did:plc:work' },
        ]))
      },
      { me: ME, work: fake.issueSession(WORK) },
    )
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await composer.getByLabel('Post as').selectOption(`@${WORK.handle}`)
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await composer.getByRole('button', { name: 'Post', exact: true }).click()
    const waiting = page.getByRole('region', { name: 'Post waiting for its video' })
    await expect(waiting).toContainText(`from @${WORK.handle}`)

    // Another window signs that account out.
    const other = await context.newPage()
    await other.goto('./icon.svg')
    await other.evaluate(() => {
      const list = JSON.parse(localStorage.getItem('skydeck.accounts')!) as { did: string }[]
      localStorage.setItem('skydeck.accounts', JSON.stringify(list.filter((a) => a.did !== 'did:plc:work')))
    })
    await expect(waiting.getByRole('alert')).toContainText('no longer signed in')
    fake.videoJob = finished
    await page.waitForTimeout(2_500)
    expect(posts(fake)).toHaveLength(0)
  })

  test('sends the video to the other account when the composer is switched to it', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await context.addInitScript(
      ({ me, work }) => {
        localStorage.setItem('skydeck.session.did:plc:work', JSON.stringify(work))
        localStorage.setItem('skydeck.accounts', JSON.stringify([
          { ...me, key: 'skydeck.session' },
          { did: work.did, handle: work.handle, key: 'skydeck.session.did:plc:work' },
        ]))
      },
      { me: ME, work: fake.issueSession(WORK) },
    )
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await expect(composer.getByText('Ready to post')).toBeVisible()
    await composer.getByLabel('Alt text').fill('kept')

    // A video is saved to one account's server, where another account's post cannot use it.
    await composer.getByLabel('Post as').selectOption(`@${WORK.handle}`)
    await expect.poll(() => [...new Set(fake.videoOwners)]).toEqual([ME.did, WORK.did])
    await expect(composer.getByText('Ready to post')).toBeVisible()
    await composer.getByRole('button', { name: 'Post', exact: true }).click()
    await expect(composer).toHaveCount(0)
    expect(fake.records.at(-1)).toMatchObject({ repo: WORK.did, record: { embed: { alt: 'kept' } } })
  })

  test('takes images or a video, not both', async ({ context, page }) => {
    const fake = new FakeBluesky()
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'New post' }).click()
    const composer = page.getByRole('dialog', { name: 'New post' })
    await pick(composer, PNG, 'dot.png', 'image/png')
    await expect(composer.getByTitle('Remove image')).toBeVisible()
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await expect(composer.getByText('images or a video, not both')).toBeVisible()

    await composer.getByTitle('Remove image').click()
    await pick(composer, WEBM, 'clip.webm', 'video/webm')
    await expect(composer.getByText('Ready to post')).toBeVisible()
    await composer.getByTitle('Remove video').click()
    await expect(composer.getByTitle('Remove video')).toHaveCount(0)
  })
})

/** A 4×4 red PNG, base64-encoded. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg=='

/** One second of a 64×36 square changing colour (WebM, VP8), base64-encoded. */
const WEBM =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMXEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggElTbuMU6uEHFO7a1OsggLu7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAxV0GNTGF2ZjYwLjE2LjEwMUSJiECPQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYhoXAJjY3GzGZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAnvIargkLCBQLqBJJqBAlWwhFW5gQESVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjAuMTYuMTAxc3PWY8CLY8WIaFwCY2NxsxlnyKFFo4dFTkNPREVSRIeUTGF2YzYwLjMxLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QULngQCjw4EAAICwAwCdASpAACQAAEcIhYWIhYSIAgICdaoD+AP6Agc7evkIogU9EAD+/fVB/++qVGiQX/99VP/zsQnFrH/z6gCjrIEApwAxAgABEBAAGAAaTe/0ADa6xHMfAP7tr9+Hg2zDbdt/+cRNcExeX/GQo6yBAU0AMQIAARAQABgAGk3v9AA2usRzHwD+7a/fh4Nsw23bf/nETXBMXBnmAKOtgQH0ADECAAEQEAAYABpN7/QANrrEcx8A/u6Of67xtmG27b/89KC8tK8v+MgAo6yBApsAMQIAARAQABgAGk3v9AA2usRzHwD+7a/fh4Nsw23bf/npQXlpXl/xkKO/gQNBgFADAJ0BKkAAJAAARwiFhYiFhIgCAgJ1qgP4AgcI70meZjzcgJv/37S99pe+0v9e3/5xF+cRfnEX/m4AHFO7a6S7j7OBALeK94EB8YIBpvCBA7uRs4IDQbeL94EB8YIBpvCCAQE='

test.describe('several accounts', () => {
  const signIn = async (page: Page, dialog: string, handle: string) => {
    const login = page.getByRole('dialog', { name: dialog })
    await login.getByLabel('Handle').fill(handle)
    await login.getByLabel('App password').fill('abcd-efgh-ijkl-mnop')
    await login.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(login).toHaveCount(0)
  }

  /** A deck signed in to both accounts, with a Home column for each. */
  async function openBoth(context: BrowserContext, page: Page) {
    const fake = new FakeBluesky()
    fake.timelines.set(ME.did, [makePost(alice, 'seen by me')])
    fake.timelines.set(WORK.did, [makePost(bob, 'seen by work')])
    // Starts as a deck from before there could be several: one stored login, and columns that name no account.
    await start(context, fake)
    await open(page)
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Add another account…' }).click()
    await signIn(page, 'Sign in to Bluesky', WORK.handle)
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Done' }).click()

    await page.getByRole('button', { name: 'Add column' }).click()
    const adding = page.getByRole('dialog', { name: 'Add column' })
    await adding.getByLabel('Type').selectOption('home')
    await adding.getByLabel('Account').selectOption(`@${WORK.handle}`)
    await adding.getByRole('button', { name: 'Add', exact: true }).click()
    const mine = page.locator('section.column').nth(0)
    const work = page.locator('section.column').nth(1)
    await expect(mine.getByText('seen by me')).toBeVisible()
    await expect(work.getByText('seen by work')).toBeVisible()
    return { fake, mine, work }
  }

  test('each column shows and acts as its own account, and still does after a reload', async ({ context, page }) => {
    const { fake, mine, work } = await openBoth(context, page)
    await page.reload()
    await expect(mine.getByText('seen by me')).toBeVisible()
    await expect(work.getByText('seen by work')).toBeVisible()
    await expect(mine.getByText('seen by work')).toHaveCount(0)

    await work.getByTitle('Like', { exact: true }).click()
    await expect.poll(() => fake.records.map((r) => [r.collection, r.repo])).toEqual([['app.bsky.feed.like', WORK.did]])

    // A reply starts from the column's account; a new post from the main one, and can be switched.
    await work.getByTitle('Reply').click()
    const reply = page.getByRole('dialog', { name: 'Reply' })
    await expect(reply.getByLabel('Reply as')).toHaveValue(WORK.did)
    await reply.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'New post' }).click()
    const post = page.getByRole('dialog', { name: 'New post' })
    await expect(post.getByLabel('Post as')).toHaveValue(ME.did)
    await post.getByLabel('Post as').selectOption(`@${WORK.handle}`)
    await post.getByPlaceholder("What's up?").fill('from work')
    await post.getByRole('button', { name: 'Post', exact: true }).click()
    await expect(post).toHaveCount(0)
    expect(fake.records.at(-1)).toMatchObject({ repo: WORK.did, record: { text: 'from work' } })
  })

  test('a post by one account can be deleted from the other account’s column', async ({ context, page }) => {
    const { fake, mine, work } = await openBoth(context, page)
    const announcement = makePost({ ...WORK }, 'work announcement')
    fake.timelines.set(ME.did, [announcement])
    fake.timelines.set(WORK.did, [announcement])
    await mine.getByTitle('Refresh now').click()
    await work.getByTitle('Refresh now').click()
    await expect(work.getByText('work announcement')).toBeVisible()

    const post = mine.locator('.post', { hasText: 'work announcement' })
    await post.getByTitle('More options').click()
    await post.getByRole('menuitem', { name: 'Delete post' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete this post?' })
    await expect(dialog).toContainText(`@${WORK.handle}`)
    await dialog.getByRole('button', { name: 'Delete' }).click()

    // The fake refuses a deletion by any account but the post's own.
    await expect(dialog).toHaveCount(0)
    expect(fake.deletedRecords).toEqual([announcement.uri])
    await expect(mine.getByText('work announcement')).toHaveCount(0)
    await expect(work.getByText('work announcement')).toHaveCount(0)
  })

  test('adding a list offers the lists of the account the column is for', async ({ context, page }) => {
    const { fake } = await openBoth(context, page)
    const list = (name: string) => ({ name, purpose: 'curatelist' as const, posts: [makePost(alice, `from ${name}`)] })
    fake.lists.set(`at://${ME.did}/app.bsky.graph.list/a`, list('Mates'))
    fake.lists.set(`at://${WORK.did}/app.bsky.graph.list/b`, list('Colleagues'))

    await page.getByRole('button', { name: 'Add column' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add column' })
    await dialog.getByLabel('Type').selectOption('list')
    const choice = dialog.getByRole('combobox', { name: 'List', exact: true })
    await expect(choice.locator('option').first()).toHaveText('Mates')
    await dialog.getByLabel('Account').selectOption(`@${WORK.handle}`)
    await expect(choice.locator('option').first()).toHaveText('Colleagues')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()

    const column = page.locator('section.column').nth(2)
    await expect(column.getByText('from Colleagues')).toBeVisible()
    await expect(column.getByLabel('Account')).toHaveValue(WORK.did)
  })

  test('one login lapsing asks for that account and leaves the other updating', async ({ context, page }) => {
    const { fake, mine, work } = await openBoth(context, page)
    fake.revoke(WORK)
    await work.getByTitle('Refresh now').click()
    await expect(signInPrompt(page)).toContainText(`@${WORK.handle}`)

    // Putting it off leaves a banner, and the column says so itself.
    await signInPrompt(page).getByRole('button', { name: 'Not now' }).click()
    await expect(page.locator('main > .banner')).toContainText(`@${WORK.handle} needs signing in again`)
    await expect(work.locator('.health.error')).toContainText('expired')
    fake.timelines.set(ME.did, [makePost(bob, 'still going')])
    await mine.getByTitle('Refresh now').click()
    await expect(mine.getByText('still going')).toBeVisible()

    // It is still remembered after a reload, rather than its column changing account.
    await page.reload()
    await expect(mine.getByText('still going')).toBeVisible()
    fake.timelines.set(WORK.did, [makePost(alice, 'work is back')])
    await signIn(page, 'Sign in again', WORK.handle)
    await expect(work.getByText('work is back')).toBeVisible()
    await expect(page.locator('main > .banner')).toHaveCount(0)

    // A second lapse asks again, although the first was put off.
    fake.revoke(WORK)
    await work.getByTitle('Refresh now').click()
    await expect(signInPrompt(page)).toBeVisible()
  })

  test('signing out of the main account leaves its columns saying so', async ({ context, page }) => {
    const { mine, work } = await openBoth(context, page)
    // Another window follows the sign-out without being asked to sign in.
    const other = await context.newPage()
    await open(other)
    await expect(other.locator('section.column').nth(1).getByText('seen by work')).toBeVisible()

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: `Sign out @${ME.handle}` }).click()
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Done' }).click()
    for (const p of [page, other]) {
      await expect(p.locator('section.column').first()).toContainText(`belongs to @${ME.handle}, which is not signed in here`)
      await expect(p.locator('section.column').nth(1).getByText('seen by work')).toBeVisible()
      await expect(signInPrompt(p)).toHaveCount(0)
    }

    await mine.getByRole('button', { name: 'Sign in' }).click()
    await signIn(page, 'Sign in to Bluesky', ME.handle)
    await expect(mine.getByText('seen by me')).toBeVisible()
    await expect(work.getByText('seen by work')).toBeVisible()
  })

  test('two windows sharing two accounts keep both going when the logins are renewed', async ({ context, page }) => {
    const { fake } = await openBoth(context, page)
    const other = await context.newPage()
    await open(other)
    await expect(other.locator('section.column').nth(1).getByText('seen by work')).toBeVisible()

    fake.expireAccess()
    fake.timelines.set(ME.did, [makePost(alice, 'me renewed')])
    fake.timelines.set(WORK.did, [makePost(bob, 'work renewed')])
    await Promise.all(
      [page, other].map(async (p) => {
        // One after the other: a page has a single mouse.
        await p.getByTitle('Refresh now').nth(0).click()
        await p.getByTitle('Refresh now').nth(1).click()
      }),
    )
    for (const p of [page, other]) {
      await expect(p.getByText('me renewed')).toBeVisible()
      await expect(p.getByText('work renewed')).toBeVisible()
      await expect(signInPrompt(p)).toHaveCount(0)
    }
  })
})

test.describe('GIFs', () => {
  const gifPost = (text: string) =>
    makePost(alice, text, {
      embed: {
        $type: 'app.bsky.embed.external#view',
        external: {
          uri: 'https://static.klipy.com/ii/abc123/35/be/still.gif?hh=280&ww=498&mp4=small&webm=smaller',
          title: 'Groundbreaking Florals',
          description: 'Alt: Florals for spring',
        },
      },
    })
  const serve = (context: BrowserContext) =>
    context.route('https://k.gifs.bsky.app/ii/abc123/35/be/smaller.webm', (route) =>
      route.fulfill({ contentType: 'video/webm', body: Buffer.from(WEBM, 'base64') }),
    )
  const paused = (gif: Locator) => gif.locator('video').evaluate((v: HTMLVideoElement) => v.paused || v.readyState < 2)

  test('play in the post, without a link card, and pause on a click', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [gifPost('look at this')]
    await start(context, fake)
    await serve(context)
    const column = await open(page)

    const gif = column.getByRole('button', { name: 'Pause GIF: Florals for spring' })
    await expect.poll(() => paused(gif)).toBe(false)
    await expect(column.getByText('static.klipy.com')).toHaveCount(0)

    await gif.click()
    const play = column.getByRole('button', { name: 'Play GIF: Florals for spring' })
    await expect.poll(() => paused(play)).toBe(true)
    // The click was for the GIF, not to open the conversation.
    expect(fake.calls).not.toContain('app.bsky.feed.getPostThread')
  })

  test('stop while scrolled out of view', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [gifPost('look at this'), ...Array.from({ length: 30 }, (_, i) => makePost(bob, `filler ${i}`))]
    await start(context, fake)
    await serve(context)
    const column = await open(page)
    const gif = column.locator('.gif')
    await expect.poll(() => paused(gif)).toBe(false)

    await column.getByText('filler 29').scrollIntoViewIfNeeded()
    await expect.poll(() => paused(gif)).toBe(true)
    await gif.scrollIntoViewIfNeeded()
    await expect.poll(() => paused(gif)).toBe(false)
  })

  test('wait for a click when the device asks for less motion', async ({ context, page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const fake = new FakeBluesky()
    fake.timeline = [gifPost('look at this')]
    await start(context, fake)
    await serve(context)
    const column = await open(page)

    await column.getByRole('button', { name: 'Play GIF: Florals for spring' }).click()
    await expect.poll(() => paused(column.locator('.gif'))).toBe(false)
  })

  test('fall back to a link when they cannot be played', async ({ context, page }) => {
    const fake = new FakeBluesky()
    fake.timeline = [gifPost('look at this')]
    await start(context, fake)
    await context.route('https://k.gifs.bsky.app/**', (route) => route.fulfill({ status: 404 }))
    const column = await open(page)

    await expect(column.getByRole('link', { name: 'Groundbreaking Florals' })).toBeVisible()
  })
})
