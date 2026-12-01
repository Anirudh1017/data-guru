import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'

export interface ChartPoint {
  name: string
  value: number
  [key: string]: string | number
}

interface Props {
  type: 'bar' | 'line'
  data: ChartPoint[]
  unit?: string
}

const PALETTE = ['#184e3b', '#b85d19', '#2f7a5a', '#8c5a2b', '#3a6b82', '#648543']

function shortDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value
  const d = new Date(`${value.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

const money = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`

const TOOLTIP_STYLE = {
  backgroundColor: '#ffffff',
  border: '1px solid #dfd7c8',
  borderRadius: '10px',
  boxShadow: '0 8px 24px rgba(23, 35, 29, 0.1)',
  padding: '10px 13px',
  fontSize: '13px',
  color: '#17231d',
}

export default function ChartView({ type, data, unit = '₹/quintal' }: Props) {
  if (!data.length) return null

  const seriesKeys = Object.keys(data[0] || {}).filter(
    (k) => k !== 'name' && k !== 'value' && typeof data[0][k] === 'number',
  )
  const activeKeys = seriesKeys.length >= 2 ? seriesKeys : ['value']

  if (type === 'line') {
    const values = data.flatMap((d) =>
      activeKeys.map((k) => Number(d[k])).filter((v) => !Number.isNaN(v)),
    )
    const min = Math.min(...values)
    const max = Math.max(...values)
    const pad = Math.max((max - min) * 0.16, max * 0.015, 10)
    return (
      <div className="chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 10, left: 4, right: 18, bottom: 4 }}>
            <CartesianGrid vertical={false} stroke="#e9e3d7" strokeDasharray="3 3" />
            <XAxis
              dataKey="name"
              tickFormatter={shortDate}
              tick={{ fontSize: 11.5, fill: '#526158' }}
              tickLine={false}
              axisLine={{ stroke: '#e2dbcd' }}
              minTickGap={26}
            />
            <YAxis
              domain={[Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)]}
              tick={{ fontSize: 11.5, fill: '#526158' }}
              tickLine={false}
              axisLine={false}
              width={58}
              tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
            />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              labelStyle={{ fontWeight: 600, color: '#17231d', marginBottom: 4 }}
              labelFormatter={(label) => shortDate(String(label))}
              formatter={(v, name) => [
                `${money(Number(v))}/qtl`,
                activeKeys.length > 1 ? String(name).replace(/\s*\(₹\/quintal\)/i, '') : unit,
              ]}
            />
            {activeKeys.length > 1 && (
              <Legend
                verticalAlign="top"
                height={30}
                iconType="circle"
                iconSize={8}
                formatter={(val) => String(val).replace(/\s*\(₹\/quintal\)/i, '')}
              />
            )}
            {activeKeys.map((key, idx) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                stroke={PALETTE[idx % PALETTE.length]}
                strokeWidth={2.4}
                dot={data.length <= 8 ? { r: 3.5, fill: PALETTE[idx % PALETTE.length], strokeWidth: 0 } : false}
                activeDot={{ r: 5, fill: PALETTE[idx % PALETTE.length], stroke: '#fff', strokeWidth: 2 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    )
  }

  if (activeKeys.length > 1) {
    return (
      <div className="chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 10, left: 4, right: 18, bottom: 4 }}>
            <CartesianGrid vertical={false} stroke="#e9e3d7" strokeDasharray="3 3" />
            <XAxis
              dataKey="name"
              tickFormatter={shortDate}
              tick={{ fontSize: 11.5, fill: '#526158' }}
              tickLine={false}
              axisLine={{ stroke: '#e2dbcd' }}
            />
            <YAxis
              tick={{ fontSize: 11.5, fill: '#526158' }}
              tickLine={false}
              axisLine={false}
              width={58}
              tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
            />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              cursor={{ fill: 'rgba(24, 78, 59, 0.05)' }}
              labelFormatter={(label) => shortDate(String(label))}
              formatter={(v, name) => [`${money(Number(v))}/qtl`, String(name).replace(/\s*\(₹\/quintal\)/i, '')]}
            />
            <Legend
              verticalAlign="top"
              height={30}
              iconType="circle"
              iconSize={8}
              formatter={(val) => String(val).replace(/\s*\(₹\/quintal\)/i, '')}
            />
            {activeKeys.map((key, idx) => (
              <Bar
                key={key}
                dataKey={key}
                fill={PALETTE[idx % PALETTE.length]}
                radius={[5, 5, 0, 0]}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    )
  }

  const barHeight = Math.min(340, Math.max(190, data.length * 44 + 44))
  const lowestVal = Math.min(...data.map((d) => Number(d.value)))

  return (
    <div className="chart" style={{ height: `${barHeight}px` }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, left: 8, right: 24, bottom: 4 }}>
          <CartesianGrid horizontal={false} stroke="#e9e3d7" strokeDasharray="3 3" />
          <XAxis
            type="number"
            tick={{ fontSize: 11.5, fill: '#526158' }}
            tickLine={false}
            axisLine={{ stroke: '#e2dbcd' }}
            tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
          />
          <YAxis
            type="category"
            dataKey="name"
            tick={{ fontSize: 12.5, fill: '#17231d', fontWeight: 500 }}
            tickLine={false}
            axisLine={false}
            width={136}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ fill: 'rgba(24, 78, 59, 0.05)' }}
            formatter={(v) => [`${money(Number(v))}/qtl`, unit]}
          />
          <Bar dataKey="value" radius={[0, 7, 7, 0]} barSize={22} isAnimationActive={false}>
            {data.map((pt, i) => (
              <Cell
                key={i}
                fill={Number(pt.value) === lowestVal ? '#184e3b' : '#b85d19'}
                fillOpacity={Number(pt.value) === lowestVal ? 1 : 0.78}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
