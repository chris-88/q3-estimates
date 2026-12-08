// A minimal PNG encoder (8-bit greyscale, no filtering) on the platform's CompressionStream, and
// the tile drawn for a link preview: the trader's initials, white on black, from the glyph masks
// in glyphs.ts. No image library: the masks are made once at build time from Roboto.
import { GLYPH_BASELINE, GLYPH_CAP_HEIGHT, GLYPH_HEIGHT, GLYPHS } from './glyphs.ts'

export const TILE_SIZE = 600
const INK = 255
const TILE = 0
/** The neutral tile (unknown, expired or withdrawn links): plain soft grey, nothing on it. */
const NEUTRAL = 245

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff
  for (const p of parts) for (const b of p) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function pipe(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
) {
  const out = new Blob([bytes]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}

function chunk(type: string, data: Uint8Array): Uint8Array[] {
  const name = new TextEncoder().encode(type)
  return [u32(data.length), name, data, u32(crc32([name, data]))]
}

/** A greyscale PNG from `pixels` (width x height bytes, row by row). */
export async function encodeGreyPng(
  pixels: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const raw = new Uint8Array((width + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0 // filter: none
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
  }
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr.set([8, 0, 0, 0, 0], 8) // 8-bit, greyscale, deflate, no filter method, no interlace
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', await pipe(raw, new CompressionStream('deflate'))),
    ...chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

type Mask = { width: number; alpha: Uint8Array }
const masks = new Map<string, Mask>()

async function mask(ch: string): Promise<Mask | null> {
  const known = masks.get(ch)
  if (known) return known
  const glyph = GLYPHS[ch]
  if (!glyph) return null
  const packed = Uint8Array.from(atob(glyph.data), (c) => c.charCodeAt(0))
  const m = { width: glyph.width, alpha: await pipe(packed, new DecompressionStream('deflate')) }
  masks.set(ch, m)
  return m
}

/** The characters of `initials` the tile can draw (upper case; anything else is left out). */
export function drawable(initials: string | null | undefined): string[] {
  return [...(initials ?? '').trim().toLocaleUpperCase('en-IE')].filter((c) => c in GLYPHS)
}

/**
 * The preview tile: up to three initials, white on black, centred on their cap height; scaled
 * down to fit 72% of the width. No drawable initials: the neutral tile.
 */
export async function tilePng(
  initials: string | null | undefined,
): Promise<Uint8Array<ArrayBuffer>> {
  const size = TILE_SIZE
  const chars = drawable(initials).slice(0, 3)
  if (chars.length === 0)
    return encodeGreyPng(new Uint8Array(size * size).fill(NEUTRAL), size, size)
  const glyphs = (await Promise.all(chars.map(mask))).filter((m): m is Mask => m !== null)
  const total = glyphs.reduce((n, g) => n + g.width, 0)
  const scale = Math.min(1, (size * 0.72) / total)
  const pixels = new Uint8Array(size * size).fill(TILE)
  // Cap height centred: the baseline sits half a cap height below the middle.
  const baseline = size / 2 + (GLYPH_CAP_HEIGHT * scale) / 2
  const top = baseline - GLYPH_BASELINE * scale
  let left = (size - total * scale) / 2
  for (const g of glyphs) {
    const w = g.width * scale
    const h = GLYPH_HEIGHT * scale
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(size, Math.ceil(top + h)); y++) {
      const sy = (y + 0.5 - top) / scale - 0.5
      for (let x = Math.max(0, Math.floor(left)); x < Math.min(size, Math.ceil(left + w)); x++) {
        const sx = (x + 0.5 - left) / scale - 0.5
        const a = sample(g, sx, sy)
        if (a > 0) {
          const i = y * size + x
          pixels[i] = Math.min(255, pixels[i]! + Math.round(((INK - TILE) * a) / 255))
        }
      }
    }
    left += w
  }
  return encodeGreyPng(pixels, size, size)
}

/** Bilinear sample of a glyph mask; 0 outside it. */
function sample(g: Mask, x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const at = (px: number, py: number) =>
    px < 0 || py < 0 || px >= g.width || py >= GLYPH_HEIGHT ? 0 : g.alpha[py * g.width + px]!
  const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx
  const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx
  return top * (1 - fy) + bottom * fy
}

/** Width and height of a PNG, JPEG or WebP, read from its header; null when not recognised. */
export function imageSize(
  bytes: Uint8Array,
): { type: string; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(1, 4) === 'PNG' && ascii(12, 16) === 'IHDR')
    return { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null
      const marker = bytes[at + 1]!
      const length = view.getUint16(at + 2)
      // Start-of-frame markers carry the size (not DHT c4, JPG c8 or DAC cc).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { type: 'image/jpeg', height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
      at += 2 + length
    }
    return null
  }
  if (bytes.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    const kind = ascii(12, 16)
    if (kind === 'VP8X')
      return {
        type: 'image/webp',
        width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)),
        height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)),
      }
    if (kind === 'VP8 ')
      return {
        type: 'image/webp',
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      }
    if (kind === 'VP8L') {
      const b = view.getUint32(21, true)
      return { type: 'image/webp', width: 1 + (b & 0x3fff), height: 1 + ((b >>> 14) & 0x3fff) }
    }
  }
  return null
}
