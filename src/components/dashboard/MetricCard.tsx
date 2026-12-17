import type { MetricCardData } from '@/features/dashboard/dashboard-data'

function Sparkline({ values }: { values: number[] }) {
  const w = 72
  const h = 28
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const points = values
    .map((v, i) => {
      const x = (i / Math.max(values.length - 1, 1)) * w
      const y = h - ((v - min) / span) * (h - 4) - 2
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="hidden h-7 w-[72px] shrink-0 text-brand-600 sm:block" aria-hidden>
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.85"
      />
    </svg>
  )
}

export function MetricCard({ metric }: { metric: MetricCardData }) {
  const spark =
    metric.spark?.length && metric.spark.some((v) => v !== 0)
      ? metric.spark
      : null
  return (
    <article className="motion-rise flex min-w-0 items-center gap-3 rounded-2xl border border-line bg-panel px-3.5 py-3 sm:px-4 sm:py-3.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-muted">
          {metric.label}
        </p>
        <p
          className={[
            'mt-1.5 truncate text-[20px] leading-[1.15] font-semibold tracking-tight text-ink',
            /\d/.test(metric.value) ? 'num' : '',
          ].join(' ')}
          title={metric.value}
        >
          {metric.value}
        </p>
        {metric.delta.trim() ? (
          <p
            className={[
              'mt-1.5 truncate text-[12px] first-letter:uppercase',
              metric.positive ? 'text-muted' : 'font-medium text-amber-800',
            ].join(' ')}
            title={metric.delta}
          >
            {metric.delta}
          </p>
        ) : null}
      </div>
      {spark ? <Sparkline values={spark} /> : null}
    </article>
  )
}
