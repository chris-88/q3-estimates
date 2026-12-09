import { assert, assertEquals } from '@std/assert'
import { firstName, notifyPush, pushPayload, type PushInfo } from './push.ts'
import { FakeDb } from './testing/fakes.ts'
import {
  b64urlDecode,
  b64urlEncode,
  encryptPayload,
  sendWebPush,
  validVapid,
  vapidJwt,
  type VapidConfig,
} from './webpush.ts'

const dec = new TextDecoder()

async function vapidPair(): Promise<VapidConfig> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return { publicKey: b64urlEncode(pub), privateKey: jwk.d!, subject: 'mailto:push@example.com' }
}

/** A browser's side: its ECDH key pair and auth secret, and RFC 8291 decryption. */
async function browser() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh: b64urlEncode(pub),
    auth: b64urlEncode(auth),
  }
  async function decrypt(body: Uint8Array) {
    const salt = body.slice(0, 16)
    const idlen = body[20]!
    const asPublic = body.slice(21, 21 + idlen)
    const cipher = body.slice(21 + idlen)
    const asKey = await crypto.subtle.importKey(
      'raw',
      asPublic,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    )
    const ecdh = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, pair.privateKey, 256),
    )
    const hk = async (
      s: Uint8Array<ArrayBuffer>,
      ikm: Uint8Array<ArrayBuffer>,
      info: Uint8Array<ArrayBuffer>,
      n: number,
    ) =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: s, info },
          await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']),
          n * 8,
        ),
      )
    const te = new TextEncoder()
    const info = new Uint8Array([...te.encode('WebPush: info\0'), ...pub, ...asPublic])
    const ikm = await hk(auth, ecdh, info, 32)
    const cek = await hk(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
    const nonce = await hk(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher),
    )
    assertEquals(plain.at(-1), 2, 'last record delimiter')
    return dec.decode(plain.slice(0, -1))
  }
  return { sub, decrypt }
}

Deno.test('the payload encrypts as RFC 8291 says: a browser decrypts it', async () => {
  const { sub, decrypt } = await browser()
  const body = await encryptPayload(sub, new TextEncoder().encode('{"title":"Hi"}'))
  assertEquals(new DataView(body.buffer).getUint32(16), 4096, 'record size')
  assertEquals(body[20], 65)
  assertEquals(await decrypt(body), '{"title":"Hi"}')
})

Deno.test(
  'the VAPID JWT is ES256, for the push service origin, and verifies with the public key',
  async () => {
    const config = await vapidPair()
    assert(validVapid(config))
    const jwt = await vapidJwt(
      config,
      'https://fcm.googleapis.com',
      new Date('2026-12-09T12:00:00Z'),
    )
    const [h, c, s] = jwt.split('.')
    assertEquals(JSON.parse(dec.decode(b64urlDecode(h!))), { typ: 'JWT', alg: 'ES256' })
    assertEquals(JSON.parse(dec.decode(b64urlDecode(c!))), {
      aud: 'https://fcm.googleapis.com',
      exp: Math.floor(Date.parse('2026-12-09T12:00:00Z') / 1000) + 43_200,
      sub: 'mailto:push@example.com',
    })
    const key = await crypto.subtle.importKey(
      'raw',
      b64urlDecode(config.publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    assert(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        b64urlDecode(s!),
        new TextEncoder().encode(`${h}.${c}`),
      ),
    )
    assert(!validVapid({ ...config, privateKey: 'short' }))
    assert(!validVapid({ ...config, subject: 'push@example.com' }))
  },
)

Deno.test(
  'sendWebPush posts an encrypted body with the VAPID header; unreachable reads 0',
  async () => {
    const config = await vapidPair()
    const { sub, decrypt } = await browser()
    let seen: Request | null = null
    const fetcher = (input: string | URL | Request, init?: RequestInit) => {
      seen = new Request(input, init)
      return Promise.resolve(new Response(null, { status: 201 }))
    }
    assertEquals(await sendWebPush(config, sub, { title: 'Hi' }, fetcher as typeof fetch), 201)
    const r = seen as unknown as Request
    assertEquals(r.headers.get('content-encoding'), 'aes128gcm')
    assertEquals(r.headers.get('ttl'), '86400')
    assert(r.headers.get('authorization')!.startsWith('vapid t='))
    assert(r.headers.get('authorization')!.endsWith(`, k=${config.publicKey}`))
    assertEquals(await decrypt(new Uint8Array(await r.arrayBuffer())), '{"title":"Hi"}')
    const down = () => Promise.reject(new Error('offline'))
    assertEquals(await sendWebPush(config, sub, {}, down as typeof fetch), 0)
  },
)

const info = (over: Partial<PushInfo> = {}): PushInfo => ({
  estimateId: 'e1',
  customerName: 'Aoife Byrne',
  jobTitle: 'Bathroom refit',
  answer: null,
  optionName: null,
  priceCents: null,
  subscriptions: [],
  ...over,
})

Deno.test('the words: first name, the action, the price where there is one, the job title', () => {
  assertEquals(pushPayload('viewed', info()), {
    title: 'Aoife opened your estimate',
    body: 'Bathroom refit',
    estimateId: 'e1',
    url: '/#/estimates/e1',
  })
  assertEquals(
    pushPayload('answer', info({ answer: 'wants_quote' })).title,
    'Aoife would like a quote',
  )
  assertEquals(
    pushPayload('answer', info({ answer: 'declined' })).title,
    'Aoife said no to your estimate',
  )
  assertEquals(
    pushPayload('answer', info({ answer: 'chose', optionName: 'Upgraded', priceCents: 1_000_000 }))
      .title,
    'Aoife chose Upgraded: €10,000',
  )
  assertEquals(
    pushPayload('quote_answer', info({ answer: 'accepted', priceCents: 980_050 })).title,
    'Aoife accepted your quote: €9,800.50',
  )
  assertEquals(
    pushPayload('quote_answer', info({ answer: 'declined' })).title,
    'Aoife said no to your quote',
  )
  assertEquals(pushPayload('answer', info({ answer: 'something_new' })).title, 'Aoife answered')
  assertEquals(firstName(null), 'Your customer')
  assertEquals(firstName('  '), 'Your customer')
  assertEquals(pushPayload('viewed', info({ jobTitle: null })).body, 'Open the job')
  // Nothing else about the customer: no surname, no contact.
  assert(!JSON.stringify(pushPayload('answer', info({ answer: 'wants_quote' }))).includes('Byrne'))
})

Deno.test(
  'notifyPush: claims once, sends to each phone, removes the gone ones; without keys nothing',
  async () => {
    const config = await vapidPair()
    const a = await browser()
    const b = await browser()
    const db = new FakeDb()
    const results: [string, number][] = []
    let claims = 0
    db.pushClaim = () => {
      claims += 1
      return Promise.resolve(
        claims > 1
          ? null
          : info({
              answer: 'wants_quote',
              subscriptions: [
                { id: 's1', ...a.sub },
                { id: 's2', ...b.sub, endpoint: 'https://web.push.apple.com/gone' },
              ],
            }),
      )
    }
    db.pushResult = (id, status) => {
      results.push([id, status])
      return Promise.resolve()
    }
    const fetcher = (input: string | URL | Request) =>
      Promise.resolve(new Response(null, { status: String(input).includes('/gone') ? 410 : 201 }))
    assertEquals(
      (await notifyPush(db, config, 'answer', 'r1', fetcher as typeof fetch)).sort(),
      [201, 410],
    )
    assertEquals(results.sort(), [
      ['s1', 201],
      ['s2', 410],
    ])
    assertEquals(await notifyPush(db, config, 'answer', 'r1', fetcher as typeof fetch), [], 'once')
    assertEquals(await notifyPush(db, null, 'answer', 'r1', fetcher as typeof fetch), [])
    assertEquals(claims, 2, 'no keys: not even claimed')
    db.pushClaim = () => Promise.reject(new Error('db down'))
    assertEquals(
      await notifyPush(db, config, 'answer', 'r1', fetcher as typeof fetch),
      [],
      'never throws',
    )
  },
)
