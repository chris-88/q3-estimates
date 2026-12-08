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

export type Mail = { to: string; subject: string; text: string; html: string }

export interface Mailer {
  send(mail: Mail): Promise<void>
}

export class SmtpError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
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
    `From: ${encodeWord(config.fromName)} <${config.from}>`,
    `To: <${mail.to}>`,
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
  constructor(public conn: Conn) {}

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
      throw new SmtpError(`smtp_${line.split(/[ :]/)[0]!.toLowerCase()}_${r.code}`)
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
  const s = new Session(await transport.open(config.host, config.port, tls))
  try {
    const hello = await s.reply()
    if (hello.code !== 220) throw new SmtpError(`smtp_greeting_${hello.code}`)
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
    if (done.code !== 250) throw new SmtpError(`smtp_data_${done.code}`)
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
