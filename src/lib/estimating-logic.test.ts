import { emptyScope, type ProcessResponse } from '@/lib/estimate'
import { createSaver, type SaveStatus } from '@/api/use-autosave'
import { cleanScope, checkEditor, editorFromRow, editorToPatch } from './editor-state'
import { missingText, type EstimateRow } from './estimate-row'
import { historyLine } from './history'
import { mergeSuggestions } from './merge-suggestions'
import { runNewEstimate, type Deps } from './new-estimate'
import { emailLink, shareMessage, whatsAppLink } from './share'

const business = {
  name: 'Murphy Plastering',
  email: 'office@example.com',
  phone: null,
  taxMode: 'included',
  taxRatePct: null,
}

function row(overrides: Partial<EstimateRow> = {}): EstimateRow {
  return {
    id: 'e1',
    state: 'draft',
    customer_name: 'Aoife Byrne',
    customer_email: null,
    customer_phone: '087 123 4567',
    channel: 'whatsapp',
    draft: {
      title: 'Bathroom refit',
      jobAddress: null,
      inclusions: [{ id: 'a', text: 'Strip out', confirmed: true, source: 'trader' }],
      exclusions: [],
      exclusionsNoneSpecified: true,
      assumptions: [],
      customerSupplied: [],
      reviewFlags: [],
    },
    price_mode: 'detailed',
    detailed_inputs: {
      materialsCents: 120000,
      labour: { kind: 'days', days: 5, dailyRateCents: 30000 },
      otherCostsCents: [],
      companyCostPct: 10,
      profitPct: 20,
    },
    single_inputs: { centralCents: 400000 },
    range_pct: 10,
    tax_mode: null,
    tax_rate_pct: null,
    current_version_id: null,
    published_at: null,
    created_at: '2026-11-30T10:00:00Z',
    updated_at: '2026-11-30T10:00:00Z',
    ...overrides,
  }
}

const suggestions = {
  title: 'Kitchen tiling',
  customerName: 'Pat',
  jobAddress: 'Dublin 7',
  inclusions: [{ id: 'x', text: ' Tile splashback ', confirmed: true, source: 'ai' }],
  exclusions: [{ id: 'y', text: '', confirmed: false, source: 'ai' }],
  assumptions: [],
  customerSupplied: [{ id: 'z', text: 'Tiles', confirmed: false, source: 'ai' }],
  figures: { materialsCents: 50000, days: 2, labourCents: null, statedTotalCents: null },
  reviewFlags: ['No mention of grout colour'],
}

describe('merging a reading into the draft', () => {
  it('adds every suggested line unticked and only fills blanks', () => {
    const merged = mergeSuggestions({ ...emptyScope(), title: 'My title' }, null, suggestions)
    expect(merged.scope.title).toBe('My title')
    expect(merged.scope.jobAddress).toBe('Dublin 7')
    expect(merged.customerName).toBe('Pat')
    expect(merged.scope.inclusions).toEqual([
      expect.objectContaining({ text: 'Tile splashback', confirmed: false, source: 'ai' }),
    ])
    expect(merged.scope.exclusions).toEqual([])
    expect(merged.scope.customerSupplied[0]?.confirmed).toBe(false)
    expect(merged.scope.reviewFlags).toEqual(['No mention of grout colour'])
  })
})

describe('starting an estimate from notes', () => {
  function deps(process: () => Promise<ProcessResponse>): Deps & { calls: string[] } {
    const calls: string[] = []
    return {
      calls,
      createEstimate: async () => {
        calls.push('create')
        return 'e1'
      },
      upload: async () => {
        calls.push('upload')
        return 'u/e1/op.webm'
      },
      process: async () => {
        calls.push('process')
        return process()
      },
      loadEstimate: async () => row({ draft: emptyScope(), customer_name: null }),
      saveScope: async () => {
        calls.push('save')
      },
      keepNotes: () => calls.push('keep'),
    }
  }

  it('goes to review by hand when AI is not configured, notes kept', async () => {
    const d = deps(async () => ({ status: 'ai_not_configured' }))
    const outcome = await runNewEstimate(
      { estimateId: null, operationId: 'op', audioPath: null },
      { kind: 'text', text: 'Bathroom' },
      d,
    )
    expect(outcome).toEqual({ kind: 'review', estimateId: 'e1', reading: 'not_configured' })
    expect(d.calls).toEqual(['create', 'keep', 'process'])
  })

  it('merges a reading and saves it', async () => {
    const d = deps(async () => ({
      status: 'processed',
      operationId: 'op',
      suggestions,
      freeDraftsRemaining: 2,
    }))
    const outcome = await runNewEstimate(
      { estimateId: null, operationId: 'op', audioPath: null },
      { kind: 'text', text: 'Kitchen' },
      d,
    )
    expect(outcome).toEqual({ kind: 'review', estimateId: 'e1', reading: 'processed' })
    expect(d.calls).toContain('save')
  })

  it('keeps the trader on the screen when the connection drops, and retries with the same ids', async () => {
    let fail = true
    const d = deps(async () => {
      if (fail) throw { code: 'offline' }
      return { status: 'ai_not_configured' }
    })
    const attempt = { estimateId: null, operationId: 'op', audioPath: null }
    expect(await runNewEstimate(attempt, { kind: 'audio', durationSeconds: 30 }, d)).toEqual({
      kind: 'stay',
      estimateId: 'e1',
      problem: 'offline',
    })
    fail = false
    await runNewEstimate(attempt, { kind: 'audio', durationSeconds: 30 }, d)
    expect(d.calls.filter((c) => c === 'create')).toHaveLength(1)
    expect(d.calls.filter((c) => c === 'upload')).toHaveLength(1)
  })

  it('keeps a recording whose upload failed', async () => {
    const d = deps(async () => ({ status: 'ai_not_configured' }))
    d.upload = async () => {
      throw new Error('network')
    }
    expect(
      await runNewEstimate(
        { estimateId: null, operationId: 'op', audioPath: null },
        { kind: 'audio', durationSeconds: 30 },
        d,
      ),
    ).toEqual({ kind: 'stay', estimateId: 'e1', problem: 'upload' })
  })

  it('lets the trader fill in by hand after a failed reading or a used-up allowance', async () => {
    for (const [code, reading] of [
      ['ai_failed', 'failed'],
      ['allowance_exhausted', 'allowance'],
      ['something_new', 'failed'],
    ] as const) {
      const d = deps(async () => {
        throw { code }
      })
      expect(
        await runNewEstimate(
          { estimateId: 'e1', operationId: 'op', audioPath: null },
          { kind: 'text', text: 'x' },
          d,
        ),
      ).toEqual({ kind: 'review', estimateId: 'e1', reading })
    }
  })
})

describe('the review screen state', () => {
  it('reads a row and writes it back, dropping blank lines', () => {
    const state = editorFromRow(row())
    state.scope.inclusions.push({ id: 'b', text: '   ', confirmed: true, source: 'trader' })
    const patch = editorToPatch(state)
    expect((patch.draft as ReturnType<typeof emptyScope>).inclusions).toHaveLength(1)
    expect(patch.customer_email).toBeNull()
    expect(patch.tax_rate_pct).toBeNull()
  })

  it('keeps both modes when switching', () => {
    const state = editorFromRow(row())
    const patch = editorToPatch({ ...state, pricing: { ...state.pricing, mode: 'single' } })
    expect(patch.price_mode).toBe('single')
    expect(patch.detailed_inputs).toMatchObject({ materialsCents: 120000 })
    expect(patch.single_inputs).toEqual({ centralCents: 400000 })
  })

  it('blocks sending while a suggested line is unchecked', () => {
    const state = editorFromRow(row())
    state.scope.assumptions.push({ id: 'c', text: 'Walls sound', confirmed: false, source: 'ai' })
    const check = checkEditor(state, business)
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.missing.map((m) => m.code)).toEqual(['unconfirmed_items'])
  })

  it('reads an unreadable draft and unknown channel as empty', () => {
    const state = editorFromRow(row({ draft: 'nonsense', channel: 'carrier_pigeon' }))
    expect(state.scope).toEqual(cleanScope(emptyScope()))
    expect(state.channel).toBeNull()
  })

  it('words a missing code from a newer release plainly', () => {
    expect(missingText({ code: 'new_rule' }, null)).toMatch(/Reload the app/)
    expect(missingText({ code: 'destination' }, 'email')).toBe("The customer's email address")
  })
})

describe('home history lines', () => {
  it('shows a ready draft with its live range', () => {
    const line = historyLine({ estimate: row(), version: null, link: null }, business)
    expect(line).toMatchObject({
      title: 'Bathroom refit',
      customer: 'Aoife Byrne',
      status: 'Ready to send',
      range: '€3,341.25 – €4,083.75',
    })
  })

  it('shows a sent estimate with the range it went out with, and expiry', () => {
    const line = historyLine(
      {
        estimate: row({ state: 'shared', current_version_id: 'v1' }),
        version: {
          id: 'v1',
          estimate_id: 'e1',
          version_number: 1,
          lower_cents: 100000,
          upper_cents: 120000,
          created_at: '2026-10-01T10:00:00Z',
        },
        link: {
          id: 'l1',
          estimate_id: 'e1',
          version_id: 'v1',
          created_at: '2026-10-01T10:00:00Z',
          expires_at: '2026-10-31T10:00:00Z',
          revoked_at: null,
          first_viewed_at: null,
          view_count: 0,
        },
      },
      business,
      new Date('2026-11-30T10:00:00Z'),
    )
    expect(line).toMatchObject({
      status: 'Link expired',
      range: '€1,000.00 – €1,200.00',
      date: '1 Oct 2026',
    })
  })

  it('does not fail on a state it does not know', () => {
    const line = historyLine(
      { estimate: row({ state: 'archived_somehow' }), version: null, link: null },
      business,
    )
    expect(line.status).toBe('Updated')
  })
})

describe('sharing', () => {
  it('builds the message and the WhatsApp and email links', () => {
    const message = shareMessage({
      customerName: 'Aoife Byrne',
      businessName: 'Murphy Plastering',
      jobTitle: 'Bathroom refit',
      url: 'https://est.q3interiors.ie/#/e/abc',
    })
    expect(message).toBe(
      'Hi Aoife, here is your estimate for Bathroom refit from Murphy Plastering: https://est.q3interiors.ie/#/e/abc',
    )
    expect(whatsAppLink('087 123 4567', 'hi')).toBe('https://wa.me/353871234567?text=hi')
    expect(whatsAppLink(null, 'hi')).toBe('https://wa.me/?text=hi')
    expect(emailLink('aoife@example.com', 'Murphy', 'hi there')).toBe(
      'mailto:aoife@example.com?subject=Your%20estimate%20from%20Murphy&body=hi%20there',
    )
  })
})

describe('autosave', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('writes the latest value once after the pause, and retries a failed write', async () => {
    const statuses: SaveStatus[] = []
    const written: number[] = []
    let fail = true
    const saver = createSaver<number>(
      async (value) => {
        if (fail) throw new Error('offline')
        written.push(value)
      },
      (s) => statuses.push(s),
      800,
    )
    saver.change(1)
    saver.change(2)
    await vi.advanceTimersByTimeAsync(800)
    expect(statuses).toContain('retrying')
    fail = false
    await vi.advanceTimersByTimeAsync(2000)
    expect(written).toEqual([2])
    expect(statuses.at(-1)).toBe('saved')
    saver.change(3)
    expect(await saver.flush()).toBe(true)
    expect(written).toEqual([2, 3])
    saver.dispose()
  })
})
