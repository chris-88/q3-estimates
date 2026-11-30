// The two AI providers behind small interfaces (types.ts), chosen by environment:
//   extraction     Anthropic Messages API, structured JSON output. Q3E_ANTHROPIC_API_KEY,
//                  model Q3E_EXTRACT_MODEL (default claude-haiku-5-5).
//   transcription  Q3E_TRANSCRIBE_PROVIDER = deepgram (the only one built) with
//                  Q3E_TRANSCRIBE_API_KEY: Deepgram Nova-3 on its EU endpoint, opted out of
//                  model training on every request.
// Missing keys give null, and the process function answers `ai_not_configured`.
import Anthropic from '@anthropic-ai/sdk'
import {
  EXTRACTION_JSON_SCHEMA,
  EXTRACTION_SYSTEM_PROMPT,
  extractionUserMessage,
} from '../_lib/estimate/index.ts'
import { AiError, type Extractor, type Transcriber } from './types.ts'

export const DEFAULT_EXTRACT_MODEL = 'claude-haiku-5-5'

type Env = (name: string) => string | null

export function createExtractor(env: Env, fetcher?: typeof fetch): Extractor | null {
  const apiKey = env('Q3E_ANTHROPIC_API_KEY')
  if (!apiKey) return null
  const model = env('Q3E_EXTRACT_MODEL') ?? DEFAULT_EXTRACT_MODEL
  const client = new Anthropic({
    apiKey,
    // Only the key given here: never a token or profile from the environment.
    authToken: null,
    timeout: 60_000,
    maxRetries: 1,
    ...(fetcher ? { fetch: fetcher } : {}),
  })
  return {
    provider: 'anthropic',
    model,
    async extract(notes) {
      let response: Anthropic.Message
      try {
        response = await client.messages.create({
          model,
          max_tokens: 4000,
          system: EXTRACTION_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: extractionUserMessage(notes) }],
          output_config: {
            effort: 'low',
            format: { type: 'json_schema', schema: EXTRACTION_JSON_SCHEMA },
          },
        })
      } catch (e) {
        throw new AiError(
          e instanceof Anthropic.RateLimitError
            ? 'provider_rate_limited'
            : e instanceof Anthropic.APIError
              ? `provider_${e.status ?? 'error'}`
              : 'provider_unreachable',
        )
      }
      const usage = {
        extract_provider: 'anthropic',
        extract_model: model,
        input_tokens: response.usage.input_tokens,
        output_tokens: response.usage.output_tokens,
      }
      if (response.stop_reason === 'refusal') throw new AiError('provider_refused', usage)
      if (response.stop_reason === 'max_tokens') throw new AiError('output_truncated', usage)
      const text = response.content.find((b) => b.type === 'text')
      if (!text || text.type !== 'text') throw new AiError('no_output', usage)
      let output: unknown
      try {
        output = JSON.parse(text.text)
      } catch {
        throw new AiError('invalid_extraction', usage)
      }
      return {
        output,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      }
    },
  }
}

/** Trade words Deepgram should listen for (keyterm prompting). Short on purpose. */
export const TRADE_KEYTERMS = [
  'plasterboard',
  'skirting',
  'architrave',
  'RSJ',
  'consumer unit',
  'skim',
  'screed',
  'soffit',
  'fascia',
  'downlights',
  'stud wall',
  'tiling',
]

export const DEEPGRAM_EU_URL = 'https://api.eu.deepgram.com/v1/listen'

export function createTranscriber(env: Env, fetcher: typeof fetch = fetch): Transcriber | null {
  const provider = env('Q3E_TRANSCRIBE_PROVIDER') ?? 'deepgram'
  const apiKey = env('Q3E_TRANSCRIBE_API_KEY')
  if (!apiKey || provider !== 'deepgram') return null
  const model = env('Q3E_TRANSCRIBE_MODEL') ?? 'nova-3'
  return {
    provider: 'deepgram',
    model,
    async transcribe(audio, contentType) {
      const url = new URL(DEEPGRAM_EU_URL)
      url.searchParams.set('model', model)
      url.searchParams.set('language', 'en')
      url.searchParams.set('smart_format', 'true')
      // Opt out of Deepgram's model improvement programme: audio is not kept for training.
      url.searchParams.set('mip_opt_out', 'true')
      for (const term of TRADE_KEYTERMS) url.searchParams.append('keyterm', term)
      let res: Response
      try {
        res = await fetcher(url, {
          method: 'POST',
          headers: { Authorization: `Token ${apiKey}`, 'Content-Type': contentType },
          body: new Uint8Array(audio),
          signal: AbortSignal.timeout(60_000),
        })
      } catch {
        throw new AiError('transcribe_unreachable')
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new AiError(`transcribe_${res.status}`)
      }
      const body = (await res.json()) as {
        metadata?: { duration?: number }
        results?: { channels?: { alternatives?: { transcript?: string }[] }[] }
      }
      const text = body.results?.channels?.[0]?.alternatives?.[0]?.transcript
      if (typeof text !== 'string') throw new AiError('transcribe_no_output')
      const duration = body.metadata?.duration
      return { text, durationSeconds: typeof duration === 'number' ? duration : null }
    },
  }
}
