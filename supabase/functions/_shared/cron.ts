// Authorises the internal cron call: no forwarding headers (the public path through Cloudflare,
// Caddy and the gateway always adds them) and the cron secret from Vault, compared in constant
// time.

const FORWARDED = ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'forwarded']

function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

export async function cronAuthorised(
  req: Request,
  secret: () => Promise<string | null>,
): Promise<boolean> {
  if (FORWARDED.some((h) => req.headers.has(h))) return false
  const given = req.headers.get('x-q3e-cron')
  if (!given) return false
  const expected = await secret()
  return !!expected && sameText(given, expected)
}

export { sameText }
