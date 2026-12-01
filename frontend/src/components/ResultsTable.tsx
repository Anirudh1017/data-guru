import { useMemo, useState } from 'react'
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
  const [sortCol, setSortCol] = useState<number | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [filterText, setFilterText] = useState('')

  const numericCols = useMemo(
    () => columns.map((col, idx) => isPriceColumn(col) || rows.some((r) => typeof r[idx] === 'number')),
    [columns, rows],
  )
  const hasDateCol = useMemo(() => columns.some(isDateColumn), [columns])
  const modalIdx = useMemo(
    () =>
      columns.findIndex((c) => {
        const l = c.toLowerCase()
        return l.includes('modal') || l.includes('avg price') || l === 'price (₹/quintal)'
      }),
    [columns],
  )

  const lowestValue = useMemo(() => {
    if (hasDateCol || rows.length < 2 || modalIdx === -1) return null
    let minVal = Infinity
    for (const r of rows) {
      const v = r[modalIdx]
      if (typeof v === 'number' && v < minVal) minVal = v
    }
    return Number.isFinite(minVal) ? minVal : null
  }, [hasDateCol, rows, modalIdx])

  const displayRows = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    let list = q
      ? rows.filter((r) =>
          r.some((cell, idx) => {
            const raw = String(cell ?? '').toLowerCase()
            if (raw.includes(q)) return true
            const fmt = formatCell(cell, columns[idx]).toLowerCase()
            return fmt.includes(q)
          }),
        )
      : rows

    if (sortCol !== null && sortCol >= 0 && sortCol < columns.length) {
      const idx = sortCol
      const mult = sortDir === 'asc' ? 1 : -1
      list = [...list].sort((a, b) => {
        const va = a[idx]
        const vb = b[idx]
        if (va === vb) return 0
        if (va === null || va === undefined || va === '') return 1
        if (vb === null || vb === undefined || vb === '') return -1
        if (typeof va === 'number' && typeof vb === 'number') {
          return (va - vb) * mult
        }
        return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) * mult
      })
    }
    return list
  }, [rows, columns, filterText, sortCol, sortDir])

  if (!columns.length) return null
  if (!rows.length) {
    return <div className="empty">No matching mandi rates found. Try another vegetable or state.</div>
  }

  function toggleSort(colIdx: number) {
    if (sortCol === colIdx) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortCol(colIdx)
      setSortDir('asc')
    }
  }

  let taggedBestOnce = false
  const showFilter = rows.length >= 6

  return (
    <div className="table-section">
      <div className="section-bar">
        <span className="section-label">
          {caption ?? 'Market rate breakdown'}
          {filterText.trim() && (
            <span className="table-count-note"> · {displayRows.length} of {rows.length}</span>
          )}
        </span>
        <div className="table-tools">
          {showFilter && (
            <input
              type="search"
              className="table-filter"
              placeholder="Filter rows…"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              aria-label="Filter table rows"
            />
          )}
          {rows.length >= 2 && (
            <button
              type="button"
              className="quiet-action"
              onClick={() => downloadCsv(columns, displayRows)}
              title="Download this table as CSV"
            >
              <DownloadIcon />
              <span>CSV</span>
            </button>
          )}
        </div>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {columns.map((c, j) => {
                const isSorted = sortCol === j
                return (
                  <th
                    key={c}
                    className={`${numericCols[j] ? 'num-col' : ''} ${rows.length >= 2 ? 'th-sortable' : ''}`.trim()}
                    aria-sort={isSorted ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  >
                    {rows.length >= 2 ? (
                      <button
                        type="button"
                        className="th-sort-btn"
                        data-sort={isSorted ? sortDir : 'none'}
                        onClick={() => toggleSort(j)}
                        title={`Sort by ${c}`}
                      >
                        {c}
                      </button>
                    ) : (
                      c
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {displayRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="table-no-match">
                  No rows match “{filterText}”.
                </td>
              </tr>
            ) : (
              displayRows.map((r, i) => {
                const isBest =
                  !taggedBestOnce &&
                  lowestValue !== null &&
                  modalIdx !== -1 &&
                  typeof r[modalIdx] === 'number' &&
                  r[modalIdx] === lowestValue
                if (isBest) taggedBestOnce = true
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
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
