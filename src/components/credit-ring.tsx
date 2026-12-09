import { useContext } from 'react'
import { Link } from 'react-router'
import { useCreditSummary } from '@/api/credits'
import { HouseContext } from '@/house-context'
import { creditRing, ringLabel, type RingTone } from '@/lib/credit-ring'
import { cn } from '@/lib/utils'

/*
 * The credit ring (round 19): a circle the size of the account button, to its left, with the
 * number of estimates he can still send and a ring that empties to 12 o'clock as he sends. The
 * ash palette's muted hues; the number is always there, so colour is never the only signal.
 * Tapping it opens Credit. Nothing for Q3 staff, and nothing while the summary loads or fails.
 */

const STROKE: Record<RingTone, string> = {
  green: '#98bd88',
  amber: '#d6b273',
  red: '#d27f7f',
}

const SIZE = 48
const WIDTH = 4
const R = (SIZE - WIDTH) / 2
const C = 2 * Math.PI * R

export function CreditRing() {
  const house = useContext(HouseContext)
  const summary = useCreditSummary({ enabled: !house })
  if (house || !summary.data) return null
  const ring = creditRing(summary.data)
  if (!ring) return null
  const drawn = ring.fraction * C
  return (
    <Link
      to="/credits"
      aria-label={ringLabel(ring.left)}
      data-tone={ring.tone}
      className="relative mr-2 ml-auto inline-flex size-12 shrink-0 items-center justify-center rounded-full"
    >
      <svg
        aria-hidden="true"
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="absolute inset-0 -rotate-90"
      >
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          stroke="var(--color-rule)"
          strokeWidth={WIDTH}
        />
        {/* The remaining arc ends at 12 o'clock: it starts (1 - f) of the way round. */}
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          stroke={STROKE[ring.tone]}
          strokeWidth={WIDTH}
          strokeDasharray={`${drawn} ${C}`}
          strokeDashoffset={-(C - drawn)}
          className="transition-[stroke-dashoffset,stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
        />
      </svg>
      <span
        className={cn(
          'text-ink relative font-medium tabular-nums',
          ring.left >= 100 ? 'text-xs' : 'text-sm',
        )}
      >
        {ring.left}
      </span>
    </Link>
  )
}
