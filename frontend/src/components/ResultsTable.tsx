import { DownloadIcon } from './Icons'

interface Props {
  columns: string[]
  rows: (string | number)[][]
  caption?: string
}

function isPriceColumn(col: string): boolean {
  const lower = col.toLowerCase()
  return (
    lower.includes('₹') ||
    lower.includes('price') ||
    lower.includes('modal') ||
    lower.includes('min (') ||
    lower.includes('max (')
  )
}

function isDateColumn(col: string): boolean {
  return col.toLowerCase().includes('date')
}

function formatCell(cell: string | number, col: string): string {
  if (cell === null || cell === undefined || cell === '') return '—'
  if (typeof cell === 'number') {
    if (isPriceColumn(col)) {
      return `₹${Math.round(cell).toLocaleString('en-IN')}`
    }
    return cell.toLocaleString('en-IN')
  }
  const str = String(cell)
  if (isDateColumn(col) && /^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const d = new Date(`${str}T00:00:00`)
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    }
  }
  return str
}

function downloadCsv(columns: string[], rows: (string | number)[][]) {
  const escape = (val: string | number) => {
    const s = String(val ?? '')
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [columns.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'mandi-prices.csv'
  a.click()
  URL.revokeObjectURL(url)
}

export default function ResultsTable({ columns, rows, caption }: Props) {
  if (!columns.length) return null
  if (!rows.length) {
    return <div className="empty">No matching mandi rates found. Try another vegetable or state.</div>
  }

  const numericCols = columns.map((col, idx) =>
    isPriceColumn(col) || rows.some((r) => typeof r[idx] === 'number'),
  )
  const hasDateCol = columns.some(isDateColumn)
  const modalIdx = columns.findIndex((c) => {
    const l = c.toLowerCase()
    return l.includes('modal') || l.includes('avg price') || l === 'price (₹/quintal)'
  })

  let lowestRowIdx = -1
  if (!hasDateCol && rows.length >= 2 && modalIdx !== -1) {
    let minVal = Infinity
    rows.forEach((r, i) => {
      const v = r[modalIdx]
      if (typeof v === 'number' && v < minVal) {
        minVal = v
        lowestRowIdx = i
      }
    })
  }

  return (
    <div className="table-section">
      <div className="section-bar">
        <span className="section-label">{caption ?? 'Market rate breakdown'}</span>
        {rows.length >= 2 && (
          <button
            type="button"
            className="quiet-action"
            onClick={() => downloadCsv(columns, rows)}
            title="Download this table as CSV"
          >
            <DownloadIcon />
            <span>CSV</span>
          </button>
        )}
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {columns.map((c, j) => (
                <th key={c} className={numericCols[j] ? 'num-col' : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const isBest = i === lowestRowIdx
              return (
                <tr key={i} className={isBest ? 'row-best' : undefined}>
                  {r.map((cell, j) => (
                    <td key={j} className={numericCols[j] ? 'num-col' : undefined}>
                      {j === modalIdx && isBest ? (
                        <span className="best-cell">
                          <span className="best-tag">Lowest</span>
                          <span>{formatCell(cell, columns[j])}</span>
                        </span>
                      ) : (
                        formatCell(cell, columns[j])
                      )}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
