// Standard web push (round 17; vault q3-estimates-push-brief), with the platform's WebCrypto only:
// a VAPID JWT (RFC 8292, ES256) and an aes128gcm-encrypted payload (RFC 8291 / RFC 8188).
//
// Keys, as `npx web-push generate-vapid-keys` prints them: Q3E_VAPID_PUBLIC_KEY is the base64url
// raw uncompressed P-256 public key (65 bytes, 87 characters, starting "B"); Q3E_VAPID_PRIVATE_KEY
// is the base64url raw private scalar d (32 bytes, 43 characters); Q3E_VAPID_SUBJECT is a mailto:
// or https: URL. With any of them unset, nothing is sent.

export type VapidConfig = { publicKey: string; privateKey: string; subject: string }
export type PushSubscription = { endpoint: string; p256dh: string; auth: string }

const enc = new TextEncoder()

export function b64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(text.length / 4) * 4, '=')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** The VAPID keys are a usable pair of the right shape. */
export function validVapid(config: VapidConfig): boolean {
  try {
    const pub = b64urlDecode(config.publicKey)
    const d = b64urlDecode(config.privateKey)
    return (
      pub.length === 65 &&
      pub[0] === 4 &&
      d.length === 32 &&
      /^(mailto:|https:)/.test(config.subject)
    )
  } catch {
    return false
  }
}

async function signingKey(config: VapidConfig) {
  const pub = b64urlDecode(config.publicKey)
  return await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      d: config.privateKey,
      x: b64urlEncode(pub.subarray(1, 33)),
      y: b64urlEncode(pub.subarray(33, 65)),
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
}

/** The VAPID JWT for a push service's origin, good for 12 hours. */
export async function vapidJwt(
  config: VapidConfig,
  audience: string,
  now = new Date(),
): Promise<string> {
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64urlEncode(
    enc.encode(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60,
        sub: config.subject,
      }),
    ),
  )
  const input = `${header}.${claims}`
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      await signingKey(config),
      enc.encode(input),
    ),
  )
  return `${input}.${b64urlEncode(signature)}`
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8),
  )
}

/**
 * The aes128gcm body for one subscription (RFC 8291): a fresh ECDH key pair and salt each time,
 * one record, the padding delimiter 0x02.
 */
export async function encryptPayload(
  sub: PushSubscription,
  payload: Uint8Array<ArrayBuffer>,
  ephemeral?: CryptoKeyPair,
  salt: Uint8Array<ArrayBuffer> = crypto.getRandomValues(new Uint8Array(16)),
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = b64urlDecode(sub.p256dh)
  const authSecret = b64urlDecode(sub.auth)
  const pair =
    ephemeral ??
    ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ])) as CryptoKeyPair)
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const ecdh = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, pair.privateKey, 256),
  )
  const ikm = await hkdf(
    authSecret,
    ecdh,
    concat(enc.encode('WebPush: info\0'), uaPublic, asPublic),
    32,
  )
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      key,
      concat(payload, new Uint8Array([2])),
    ),
  )
  const header = new Uint8Array(21)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, 4096)
  header[20] = asPublic.length
  return concat(header, asPublic, cipher)
}

/**
 * Send one push. Returns the push service's status (201 is delivered to the service; 404 and 410
 * mean the subscription is gone), or 0 when it could not be reached. Never throws.
 */
export async function sendWebPush(
  config: VapidConfig,
  sub: PushSubscription,
  payload: unknown,
  fetcher: typeof fetch = fetch,
): Promise<number> {
  try {
    const endpoint = new URL(sub.endpoint)
    const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)))
    const jwt = await vapidJwt(config, endpoint.origin)
    const res = await fetcher(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${jwt}, k=${config.publicKey}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: 'normal',
      },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    await res.body?.cancel()
    return res.status
  } catch {
    return 0
  }
}
