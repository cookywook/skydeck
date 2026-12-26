import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { FakeBluesky, ME, makePost, person, type Post } from './fake-bluesky'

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
    await start(context, fake)
    await open(page)

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
    await expect(page.getByLabel('Handle')).toBeVisible()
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
    await expect(column.locator('.post', { hasText: 'my own post' }).getByTitle('More options')).toHaveCount(0)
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
})

/** A 4×4 red PNG, base64-encoded. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg=='
