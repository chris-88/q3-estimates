// A small SMTP client for transactional mail through the stack's own SMTP account (the one GoTrue
// sends sign-in codes with), so no new service. Implicit TLS on port 465, else STARTTLS when the
// server offers it; AUTH PLAIN only over TLS. One message per connection. The message is MIME
// multipart/alternative (plain text and HTML), UTF-8, base64 bodies, RFC 2047 headers.

export type MailConfig = {
  host: string
  port: number
  user: string | null
  pass: string | null
  /** The sender address (GoTrue's SMTP_ADMIN_EMAIL). */
  from: string
  fromName: string
}

export type Mail = {
  to: string
  subject: string
  text: string
  html: string
  /** Round 20: a sender name for this mail (else the configured one), e.g. "<Business> via Q3". */
  fromName?: string
  /** Round 20: where replies go; left out unless it is a plain address. */
  replyTo?: string | null
}

export interface Mailer {
  send(mail: Mail): Promise<void>
}

export class SmtpError extends Error {
  /** `reason`: the server's reply when it refused, masked (maskReply); empty otherwise. */
  constructor(
    readonly code: string,
    readonly reason = '',
  ) {
    super(code)
  }
}

const REASON_MAX = 200

/** Is this code point a control character (C0 or DEL)? */
const control = (c: string) => (c.codePointAt(0) ?? 0) <= 0x1f || c === '\u007f'

/**
 * A server reply made safe to log and store: the SMTP settings (host, user, password, sender)
 * replaced by [setting], every address cut to its domain (…@example.com), control characters
 * dropped, at most 200 characters. Never carries the message body or a token (neither is in a
 * reply the client asks for).
 */
export function maskReply(lines: string[], settings: (string | null | undefined)[]): string {
  let text = lines.join(' ')
  const secret = settings
    .filter((v): v is string => typeof v === 'string' && v.length >= 4)
    .sort((a, b) => b.length - a.length)
  for (const v of secret) text = text.split(v).join('[setting]')
  text = [...text]
    .map((c) => (control(c) ? ' ' : c))
    .join('')
    .replace(/[^\s<>()[\]"',;:@]+@([A-Za-z0-9.-]+)/g, '…@$1')
    .replace(/\s+/g, ' ')
    .trim()
  return [...text].slice(0, REASON_MAX).join('')
}

/** The byte stream the client talks over: a Deno connection, or a fake in tests. */
export type Conn = {
  read(p: Uint8Array): Promise<number | null>
  write(p: Uint8Array): Promise<number>
  close(): void
}

export type Transport = {
  open(host: string, port: number, tls: boolean): Promise<Conn>
  startTls(conn: Conn, host: string): Promise<Conn>
}

const denoTransport: Transport = {
  async open(host, port, tls) {
    return tls
      ? await Deno.connectTls({ hostname: host, port })
      : await Deno.connect({ hostname: host, port })
  },
  async startTls(conn, host) {
    return await Deno.startTls(conn as Deno.TcpConn, { hostname: host })
  },
}

const ADDRESS = /^[^\s<>"'(),;:\\@]+@[^\s<>"'(),;:\\@]+\.[^\s<>"'(),;:\\@]+$/

/** A plain address that is safe on an SMTP command line and in a header. */
export function safeAddress(address: string): boolean {
  return address.length <= 254 && ADDRESS.test(address)
}

const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

/** An RFC 2047 encoded word (UTF-8, base64): never lets CR or LF into a header. */
export const encodeWord = (text: string) => `=?UTF-8?B?${b64(text.replace(/[\r\n]+/g, ' '))}?=`

const wrap = (text: string) => b64(text).replace(/.{1,76}/g, '$&\r\n')

export function buildMessage(mail: Mail, config: MailConfig, now = new Date()): string {
  const boundary = `q3e-${crypto.randomUUID()}`
  const domain = config.from.split('@')[1] ?? 'localhost'
  return [
    `From: ${encodeWord(mail.fromName ?? config.fromName)} <${config.from}>`,
    `To: <${mail.to}>`,
    ...(mail.replyTo && safeAddress(mail.replyTo) ? [`Reply-To: <${mail.replyTo}>`] : []),
    `Subject: ${encodeWord(mail.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(mail.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(mail.html),
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

class Session {
  private buffer = ''
  private decoder = new TextDecoder()
  constructor(
    public conn: Conn,
    private settings: (string | null | undefined)[] = [],
  ) {}

  refused(code: string, lines: string[]): SmtpError {
    return new SmtpError(code, maskReply(lines, this.settings))
  }

  async reply(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = []
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl).replace(/\r$/, '')
        this.buffer = this.buffer.slice(nl + 1)
        lines.push(line)
        if (line.length < 4 || line[3] !== '-') return { code: Number(line.slice(0, 3)), lines }
        continue
      }
      const chunk = new Uint8Array(4096)
      const n = await this.conn.read(chunk)
      if (n === null) throw new SmtpError('smtp_closed')
      this.buffer += this.decoder.decode(chunk.subarray(0, n), { stream: true })
      if (this.buffer.length > 65_536) throw new SmtpError('smtp_reply_too_long')
    }
  }

  async write(text: string) {
    const bytes = new TextEncoder().encode(text)
    let at = 0
    while (at < bytes.length) at += await this.conn.write(bytes.subarray(at))
  }

  async command(line: string, expect: number[]) {
    await this.write(`${line}\r\n`)
    const r = await this.reply()
    if (!expect.includes(r.code))
      throw this.refused(`smtp_${line.split(/[ :]/)[0]!.toLowerCase()}_${r.code}`, r.lines)
    return r
  }
}

export async function sendMail(
  config: MailConfig,
  mail: Mail,
  transport: Transport = denoTransport,
  now = new Date(),
): Promise<void> {
  if (!safeAddress(mail.to) || !safeAddress(config.from)) throw new SmtpError('smtp_bad_address')
  let tls = config.port === 465
  const s = new Session(await transport.open(config.host, config.port, tls), [
    config.host,
    config.user,
    config.pass,
    config.from,
  ])
  try {
    const hello = await s.reply()
    if (hello.code !== 220) throw s.refused(`smtp_greeting_${hello.code}`, hello.lines)
    let ehlo = await s.command('EHLO q3-estimates', [250])
    if (!tls && ehlo.lines.some((l) => /^250[ -]STARTTLS\b/i.test(l))) {
      await s.command('STARTTLS', [220])
      s.conn = await transport.startTls(s.conn, config.host)
      tls = true
      ehlo = await s.command('EHLO q3-estimates', [250])
    }
    if (config.user) {
      if (!tls) throw new SmtpError('smtp_no_tls')
      await s.command(`AUTH PLAIN ${b64(`\u0000${config.user}\u0000${config.pass ?? ''}`)}`, [235])
    }
    await s.command(`MAIL FROM:<${config.from}>`, [250])
    await s.command(`RCPT TO:<${mail.to}>`, [250, 251])
    await s.command('DATA', [354])
    // Base64 bodies and encoded headers never start a line with a dot; stuff any that do anyway.
    const body = buildMessage(mail, config, now).replace(/^\./gm, '..')
    await s.write(`${body}\r\n.\r\n`)
    const done = await s.reply()
    if (done.code !== 250) throw s.refused(`smtp_data_${done.code}`, done.lines)
    await s.write('QUIT\r\n').catch(() => undefined)
  } finally {
    try {
      s.conn.close()
    } catch {
      // already closed
    }
  }
}

export function createMailer(config: MailConfig, transport?: Transport): Mailer {
  return { send: (mail) => sendMail(config, mail, transport) }
}
