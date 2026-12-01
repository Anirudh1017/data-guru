import { useMemo, useState } from 'react'

interface Props {
  columns: string[]
  rows: (string | number)[][]
}

export interface RateOption {
  label: string
  price: number
}

const QUICK_QUINTALS = [1, 5, 10, 25, 50]

export function extractRateOptions(columns: string[], rows: (string | number)[][]): RateOption[] {
  if (!columns.length || !rows.length) return []
  const lowered = columns.map((c) => c.toLowerCase())
  const modalIdx = lowered.findIndex(
    (c) => c.includes('avg modal') || c.includes('modal') || c.includes('avg price') || c.includes('price'),
  )
  if (modalIdx === -1) return []

  const labelIdx = lowered.findIndex(
    (c) => c.includes('market') || c.includes('state') || c.includes('commodity') || c.includes('district') || c.includes('date'),
  )
  const stateIdx = lowered.findIndex((c) => c === 'state')

  const seen = new Set<string>()
  const options: RateOption[] = []
  for (const row of rows) {
    const raw = row[modalIdx]
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue
    let lbl = labelIdx !== -1 && row[labelIdx] != null ? String(row[labelIdx]) : `Rate`
    if (stateIdx !== -1 && stateIdx !== labelIdx && row[stateIdx] && String(row[stateIdx]) !== lbl) {
      lbl = `${lbl}, ${String(row[stateIdx])}`
    }
    const key = `${lbl}|${Math.round(raw)}`
    if (seen.has(key)) continue
    seen.add(key)
    options.push({ label: lbl, price: Math.round(raw) })
    if (options.length >= 12) break
  }
  return options
}

function fmtINR(amount: number): string {
  const n = Math.round(amount)
  const sign = n < 0 ? '-' : ''
  return `${sign}₹${Math.abs(n).toLocaleString('en-IN')}`
}

export default function LotCalculator({ columns, rows }: Props) {
  const options = useMemo(() => extractRateOptions(columns, rows), [columns, rows])
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [quintals, setQuintals] = useState('10')
  const [deductionPerQtl, setDeductionPerQtl] = useState('0')

  if (!options.length) return null

  const safeIdx = Math.min(selectedIdx, options.length - 1)
  const active = options[safeIdx]
  const qty = Math.max(0, Number.parseFloat(quintals) || 0)
  const fee = Math.max(0, Number.parseFloat(deductionPerQtl) || 0)

  const gross = active.price * qty
  const totalDeduction = fee * qty
  const net = Math.max(0, gross - totalDeduction)

  const highest = Math.max(...options.map((o) => o.price))
  const lowest = Math.min(...options.map((o) => o.price))
  const spreadVsHigh = (highest - active.price) * qty
  const spreadVsLow = (active.price - lowest) * qty

  return (
    <div className="calc-drawer" role="region" aria-label="Wholesale lot value calculator">
      <div className="calc-head">
        <div>
          <span className="section-label">Wholesale Lot Calculator</span>
          <p className="calc-sub">Estimate gross &amp; net mandi value strictly in wholesale quintals (₹/qtl).</p>
        </div>
        <div className="calc-presets" role="group" aria-label="Quick quintal presets">
          {QUICK_QUINTALS.map((q) => (
            <button
              key={q}
              type="button"
              className={`calc-preset-btn ${Number(quintals) === q ? 'is-active' : ''}`}
              onClick={() => setQuintals(String(q))}
            >
              {q} qtl
            </button>
          ))}
        </div>
      </div>

      <div className="calc-controls">
        <label className="calc-field">
          <span>Mandi rate</span>
          <select
            value={safeIdx}
            onChange={(e) => setSelectedIdx(Number(e.target.value))}
          >
            {options.map((o, idx) => (
              <option key={`${o.label}-${idx}`} value={idx}>
                {o.label} — ₹{o.price.toLocaleString('en-IN')}/qtl
              </option>
            ))}
          </select>
        </label>

        <label className="calc-field calc-field-sm">
          <span>Quantity (quintals)</span>
          <input
            type="number"
            min="0"
            step="1"
            inputMode="decimal"
            value={quintals}
            onChange={(e) => setQuintals(e.target.value)}
          />
        </label>

        <label className="calc-field calc-field-sm">
          <span>Transport / fee (₹/qtl)</span>
          <input
            type="number"
            min="0"
            step="10"
            inputMode="decimal"
            value={deductionPerQtl}
            onChange={(e) => setDeductionPerQtl(e.target.value)}
          />
        </label>
      </div>

      <div className="calc-outputs">
        <div className="calc-metric calc-metric-primary">
          <span className="calc-metric-label">Gross wholesale value</span>
          <strong className="calc-metric-val">{fmtINR(gross)}</strong>
          <span className="calc-metric-note">
            {qty.toLocaleString('en-IN')} qtl × ₹{active.price.toLocaleString('en-IN')}/qtl
          </span>
        </div>

        <div className="calc-metric">
          <span className="calc-metric-label">Net realization</span>
          <strong className="calc-metric-val">{fmtINR(net)}</strong>
          <span className="calc-metric-note">
            {totalDeduction > 0 ? `After ${fmtINR(totalDeduction)} transport/fees` : 'No deductions applied'}
          </span>
        </div>

        {options.length >= 2 && (
          <div className="calc-metric">
            <span className="calc-metric-label">
              {spreadVsHigh > 0 ? 'Savings vs highest mandi' : 'Spread above lowest mandi'}
            </span>
            <strong className={`calc-metric-val ${spreadVsHigh > 0 ? 'calc-val-good' : ''}`}>
              {spreadVsHigh > 0 ? fmtINR(spreadVsHigh) : fmtINR(spreadVsLow)}
            </strong>
            <span className="calc-metric-note">
              {spreadVsHigh > 0
                ? `Peak listed rate is ₹${highest.toLocaleString('en-IN')}/qtl`
                : `Lowest listed rate is ₹${lowest.toLocaleString('en-IN')}/qtl`}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
