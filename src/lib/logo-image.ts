/*
 * A logo the trader picks, made ready for the private `logos` bucket (PNG, JPEG or WebP, 1 MB at
 * most). A phone photo of a van door is usually several MB, so the image is scaled down in the
 * browser to 512px on its longest side and saved as PNG (JPEG if the PNG is still too big). If the
 * browser cannot decode it, a small enough PNG, JPEG or WebP is sent as it is.
 */
export const LOGO_MAX_BYTES = 1_048_576
const MAX_SIDE = 512

export type PreparedLogo = { blob: Blob; type: string; extension: string }

export class LogoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LogoError'
  }
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

async function scaled(file: File): Promise<PreparedLogo | null> {
  if (typeof createImageBitmap !== 'function') return null
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const png = await toBlob(canvas, 'image/png')
  if (png && png.size <= LOGO_MAX_BYTES) return { blob: png, type: 'image/png', extension: 'png' }
  const jpeg = await toBlob(canvas, 'image/jpeg', 0.85)
  if (jpeg && jpeg.size <= LOGO_MAX_BYTES)
    return { blob: jpeg, type: 'image/jpeg', extension: 'jpg' }
  return null
}

export async function prepareLogo(file: File): Promise<PreparedLogo> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new LogoError('Choose a picture: a PNG, JPEG or WebP image.')
  }
  const ready = await scaled(file)
  if (ready) return ready
  const extension = EXTENSIONS[file.type]
  if (extension && file.size <= LOGO_MAX_BYTES) return { blob: file, type: file.type, extension }
  if (extension) throw new LogoError('That picture is too big. Choose one under 1 MB.')
  throw new LogoError('That picture could not be read. Choose a PNG, JPEG or WebP image.')
}
