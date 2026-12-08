import { assert, assertEquals, assertMatch } from '@std/assert'
import { buildPublicSnapshot, emptyScope } from '../_lib/estimate/index.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { encodeGreyPng, imageSize, tilePng } from './png.ts'
import { handleLink, HOUSE_IMAGE, MAX_LOGO_BYTES, previewHtml, tokenFrom } from './link.ts'
import { ESTIMATE, FakeDb, FakeStorage, OWNER } from './testing/fakes.ts'

const LOGO = `${OWNER}/logo-1.png`

function snapshot(name: string, opts: { initials?: string | null; house?: boolean } = {}) {
  return buildPublicSnapshot({
    scope: {
      ...emptyScope(),
      title: 'Kitchen for Mrs Byrne at 1 Private Road',
      inclusions: [{ id: '1', text: 'Fit units', confirmed: true, source: 'trader' }],
      exclusionsNoneSpecified: true,
    },
    business: {
      name,
      email: 'office@example.com',
      phone: null,
      taxMode: 'none',
      taxRatePct: null,
      initials: opts.initials ?? null,
    },
    range: { lowerCents: 335_000, upperCents: 410_000 },
    taxLabel: 'No VAT',
    publishedAt: new Date('2026-12-08T10:00:00Z'),
    house: opts.house,
  })
}

async function setup(
  opts: { name?: string; initials?: string | null; house?: boolean; logo?: boolean } = {},
) {
  const db = new FakeDb()
  const storage = new FakeStorage()
  const token = randomToken()
  const tokenHash = await sha256Hex(token)
  db.links.set(tokenHash, {
    owner: OWNER,
    estimateId: ESTIMATE,
    publishKey: crypto.randomUUID(),
    tokenHash,
    formulaVersion: 'margin-v1',
    priceInput: {},
    quote: {},
    lowerCents: 335_000,
    centralCents: 371_250,
    upperCents: 410_000,
    snapshot: snapshot(opts.name ?? 'Doyle Plumbing', opts),
    logoPath: opts.logo ? LOGO : null,
    channel: 'whatsapp',
    revoked: false,
    views: 0,
  })
  if (opts.logo) {
    // A 2 x 3 greyscale PNG stands in for the stored logo.
    storage.logos.set(LOGO, {
      bytes: await encodeGreyPng(new Uint8Array(6).fill(9), 2, 3),
      contentType: 'image/png',
    })
  }
  return { db, storage, token, tokenHash, deps: { db, storage, addressSecret: 's' } }
}

const get = (path: string, init: RequestInit = {}) =>
  new Request(`http://functions:9000${path}`, {
    headers: { 'user-agent': 'WhatsApp/2.23' },
    ...init,
  })

function meta(html: string, property: string): string | null {
  const re = new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)">`)
  return re.exec(html)?.[1] ?? null
}

Deno.test(
  'the preview names the sender, shows the initials tile and sends the person on',
  async () => {
    const { token, deps } = await setup({ initials: 'DP' })
    const res = await handleLink(get(`/link/${token}`), deps)
    assertEquals(res.status, 200)
    assertEquals(res.headers.get('content-type'), 'text/html; charset=utf-8')
    assertEquals(res.headers.get('cache-control'), 'no-store')
    const html = await res.text()
    assertEquals(meta(html, 'og:title'), 'Estimate from Doyle Plumbing')
    assertEquals(meta(html, 'og:description'), 'Tap to open the estimate.')
    assertEquals(meta(html, 'og:url'), `https://e.q3interiors.ie/${token}`)
    assertEquals(meta(html, 'og:image'), `https://e.q3interiors.ie/${token}?image`)
    assertEquals(meta(html, 'og:image:width'), '600')
    assertEquals(meta(html, 'og:image:type'), 'image/png')
    assertEquals(meta(html, 'twitter:card'), 'summary')
    assertEquals(meta(html, 'robots'), 'noindex, nofollow')
    assertEquals(meta(html, 'referrer'), 'no-referrer')
    const app = `https://est.q3interiors.ie/#/e/${token}`
    assert(html.includes(`content="0;url=${app}"`), 'meta refresh')
    assert(html.includes(`<a href="${app}">`), 'visible link')
    assert(html.includes(`location.replace("${app}")`), 'script')
    // Nothing the landing does not already show before the tap.
    for (const secret of [
      'Byrne',
      'Private Road',
      'Kitchen',
      '3,350',
      '335000',
      'office@example.com',
    ])
      assert(!html.includes(secret), `the preview leaks ${secret}`)
  },
)

Deno.test('the image is the initials tile: a 600 x 600 PNG, cached briefly', async () => {
  const { token, deps } = await setup({ initials: 'DP' })
  const res = await handleLink(get(`/link/${token}?image`), deps)
  assertEquals(res.headers.get('content-type'), 'image/png')
  assertEquals(res.headers.get('cache-control'), 'public, max-age=300')
  const bytes = new Uint8Array(await res.arrayBuffer())
  assertEquals(imageSize(bytes), { type: 'image/png', width: 600, height: 600 })
  assert(bytes.length < 30_000, `tile is ${bytes.length} bytes`)
})

Deno.test('a stored logo is streamed with its own type and size', async () => {
  const { token, deps } = await setup({ logo: true })
  const html = await (await handleLink(get(`/link/${token}`), deps)).text()
  assertEquals([meta(html, 'og:image:width'), meta(html, 'og:image:height')], ['2', '3'])
  const res = await handleLink(get(`/link/${token}?image`), deps)
  assertEquals(res.headers.get('content-type'), 'image/png')
  assertEquals(imageSize(new Uint8Array(await res.arrayBuffer()))?.height, 3)
})

Deno.test(
  'a logo over the size WhatsApp takes, or unreadable, falls back to the tile',
  async () => {
    const { token, deps, storage } = await setup({ logo: true, initials: 'DP' })
    storage.logos.set(LOGO, { bytes: new Uint8Array(MAX_LOGO_BYTES + 1), contentType: 'image/png' })
    let html = await (await handleLink(get(`/link/${token}`), deps)).text()
    assertEquals(meta(html, 'og:image:width'), '600')
    storage.logos.set(LOGO, {
      bytes: new TextEncoder().encode('<svg/>'),
      contentType: 'image/svg+xml',
    })
    html = await (await handleLink(get(`/link/${token}`), deps)).text()
    assertEquals(meta(html, 'og:image:width'), '600')
  },
)

Deno.test('a house estimate shows the Q3 icon', async () => {
  const { token, deps } = await setup({ name: 'Q3 Interiors', house: true })
  const html = await (await handleLink(get(`/link/${token}`), deps)).text()
  assertEquals(meta(html, 'og:title'), 'Estimate from Q3 Interiors')
  assertEquals(meta(html, 'og:image'), HOUSE_IMAGE.url)
  assertEquals(meta(html, 'og:image:width'), '512')
})

Deno.test('invalid, expired, withdrawn and malformed links read the same', async () => {
  const { token, tokenHash, db, deps } = await setup()
  const unknown = randomToken()
  const expired = await setup()
  expired.db.expired.add(expired.tokenHash)
  db.links.get(tokenHash)!.revoked = true
  const page = async (t: string, d = deps) => (await handleLink(get(`/link/${t}`), d)).text()
  // The same page but for the token in the addresses.
  const neutral = (html: string, t: string) => html.replaceAll(t, 'TOKEN')
  const answers = [
    neutral(await page(unknown), unknown),
    neutral(await page(expired.token, expired.deps), expired.token),
    neutral(await page(token), token),
    neutral(await page('abcdefghijklmnopqrstuvwxyz'), 'abcdefghijklmnopqrstuvwxyz'),
  ]
  for (const a of answers) assertEquals(a, answers[0])
  assertEquals(meta(answers[0]!, 'og:title'), 'Estimate')
  assertMatch(answers[0]!, /est\.q3interiors\.ie\/#\/e\/TOKEN/)
  const tile = await handleLink(get(`/link/${unknown}?image`), deps)
  assertEquals(new Uint8Array(await tile.arrayBuffer()), await tilePng(null))
})

Deno.test('ten previews never count as a view and write nothing', async () => {
  const { token, tokenHash, db, deps } = await setup({ initials: 'DP' })
  let viewed = 0
  db.recordView = () => {
    viewed += 1
    return Promise.resolve(null)
  }
  for (let i = 0; i < 10; i++) {
    await (await handleLink(get(`/link/${token}`), deps)).text()
    await (await handleLink(get(`/link/${token}?image`), deps)).arrayBuffer()
  }
  assertEquals(viewed, 0)
  assertEquals(db.links.get(tokenHash)?.views, 0)
  assertEquals(db.links.get(tokenHash)?.revoked, false)
  assertEquals(db.peeks, 20)
})

Deno.test('over the rate limit: the neutral preview, never a 429', async () => {
  const { token, db, deps } = await setup({ initials: 'DP' })
  db.rateAllowed = false
  const res = await handleLink(get(`/link/${token}`), deps)
  assertEquals(res.status, 200)
  assertEquals(meta(await res.text(), 'og:title'), 'Estimate')
})

Deno.test('HEAD has the headers and no body; other methods are refused', async () => {
  const { token, deps } = await setup()
  const head = await handleLink(get(`/link/${token}`, { method: 'HEAD' }), deps)
  assertEquals(head.status, 200)
  assertEquals(head.body, null)
  assertEquals((await handleLink(get(`/link/${token}`, { method: 'POST' }), deps)).status, 405)
})

Deno.test('the token comes from the route header first, else the path', () => {
  const t = 'A'.repeat(43)
  assertEquals(tokenFrom(get('/link', { headers: { 'x-q3e-link-path': `/${t}` } })), t)
  assertEquals(tokenFrom(get(`/link/${t}`)), t)
  assertEquals(tokenFrom(get('/link')), null)
})

Deno.test('everything from the database is escaped', () => {
  const html = previewHtml('A'.repeat(43), {
    title: 'Estimate from "Bob" <script>alert(1)</script> & Sons',
    picture: { kind: 'tile', initials: 'B' },
  })
  assert(!html.includes('<script>alert'), 'raw script')
  assert(html.includes('&quot;Bob&quot; &lt;script&gt;alert(1)&lt;/script&gt; &amp; Sons'))
})

Deno.test('initials the font lacks are left out; none left gives the neutral tile', async () => {
  assertEquals(await tilePng('☃'), await tilePng(null))
  assert(
    (await tilePng('óg')).length !== (await tilePng(null)).length,
    'lower case drawn upper case',
  )
})
