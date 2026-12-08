// Storage through the stack's internal gateway with the service key (which never leaves the
// functions container): the private `audio` bucket and signed URLs for the private `logos`.
import type { Storage } from './types.ts'

export function createStorage(opts: {
  url: string
  publicUrl: string
  serviceKey: string
  fetcher?: typeof fetch
}): Storage {
  const f = opts.fetcher ?? fetch
  const headers = { Authorization: `Bearer ${opts.serviceKey}`, apikey: opts.serviceKey }
  const object = `${opts.url}/storage/v1/object`
  const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/')
  return {
    async getAudio(path) {
      const res = await f(`${object}/audio/${encodePath(path)}`, {
        headers,
        signal: AbortSignal.timeout(20_000),
      })
      if (res.status === 400 || res.status === 404) {
        await res.body?.cancel()
        return null
      }
      if (!res.ok) throw new Error(`storage get ${res.status}`)
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      }
    },
    async removeAudio(paths) {
      if (paths.length === 0) return
      const res = await f(`${object}/audio`, {
        method: 'DELETE',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(20_000),
      })
      await res.body?.cancel()
      if (!res.ok) throw new Error(`storage remove ${res.status}`)
    },
    async getLogo(path, maxBytes) {
      const res = await f(`${object}/logos/${encodePath(path)}`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      })
      const declared = Number(res.headers.get('content-length') ?? '0')
      if (!res.ok || declared > maxBytes) {
        await res.body?.cancel()
        return null
      }
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > maxBytes) return null
      return { bytes, contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
    },
    async signLogo(path, seconds) {
      const res = await f(`${object}/sign/logos/${encodePath(path)}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) {
        await res.body?.cancel()
        return null
      }
      const body = (await res.json()) as { signedURL?: string }
      if (!body.signedURL) return null
      // The gateway answers with a path relative to /storage/v1; customers need the public host.
      return `${opts.publicUrl}/storage/v1${body.signedURL}`
    },
  }
}
