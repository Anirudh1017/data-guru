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
  theme?: 'dark' | 'light'
}

const DARK_THEME = {
  palette: ['#ffffff', '#d89455', '#7da6c2', '#74ba8f', '#cbb08c', '#b49bc7'],
  grid: '#262626',
  axis: '#383838',
  tick: '#a0a0a0',
  categoryTick: '#f2f2f2',
  dotStroke: '#161616',
  cursor: 'rgba(255, 255, 255, 0.05)',
  bestBar: '#ffffff',
  bar: '#cf8b4e',
  barOpacity: 0.86,
  tooltipBg: '#1c1c1c',
  tooltipBorder: '1px solid #363636',
  tooltipShadow: '0 12px 28px rgba(0, 0, 0, 0.65)',
  tooltipText: '#ffffff',
}

const LIGHT_THEME = {
  palette: ['#141414', '#a34e24', '#4b6b80', '#3f6f54', '#8c7258', '#7a638c'],
  grid: '#e6e6e3',
  axis: '#d4d4d0',
  tick: '#5c5c5a',
  categoryTick: '#0a0a0a',
  dotStroke: '#ffffff',
  cursor: 'rgba(10, 10, 10, 0.045)',
  bestBar: '#141414',
  bar: '#b56338',
  barOpacity: 0.82,
  tooltipBg: '#ffffff',
  tooltipBorder: '1px solid #d8d8d4',
  tooltipShadow: '0 8px 24px rgba(0, 0, 0, 0.1)',
  tooltipText: '#0a0a0a',
}

function shortDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return value
  const d = new Date(`${value.slice(0, 10)}T00:00:00`)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

const money = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`

export default function ChartView({ type, data, unit = '₹/quintal', theme = 'dark' }: Props) {
  if (!data.length) return null

  const t = theme === 'light' ? LIGHT_THEME : DARK_THEME
  const tooltipStyle = {
    backgroundColor: t.tooltipBg,
    border: t.tooltipBorder,
    borderRadius: '10px',
    boxShadow: t.tooltipShadow,
    padding: '10px 13px',
    fontSize: '13px',
    color: t.tooltipText,
  }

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
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            <XAxis
              dataKey="name"
              tickFormatter={shortDate}
              tick={{ fontSize: 11.5, fill: t.tick }}
              tickLine={false}
              axisLine={{ stroke: t.axis }}
              minTickGap={26}
            />
            <YAxis
              domain={[Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)]}
              tick={{ fontSize: 11.5, fill: t.tick }}
              tickLine={false}
              axisLine={false}
              width={58}
              tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              labelStyle={{ fontWeight: 600, color: t.tooltipText, marginBottom: 4 }}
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
                wrapperStyle={{ color: t.categoryTick, fontSize: '12px' }}
                formatter={(val) => String(val).replace(/\s*\(₹\/quintal\)/i, '')}
              />
            )}
            {activeKeys.map((key, idx) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                stroke={t.palette[idx % t.palette.length]}
                strokeWidth={2.2}
                dot={data.length <= 8 ? { r: 3.5, fill: t.palette[idx % t.palette.length], strokeWidth: 0 } : false}
                activeDot={{ r: 5, fill: t.palette[idx % t.palette.length], stroke: t.dotStroke, strokeWidth: 2 }}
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
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            <XAxis
              dataKey="name"
              tickFormatter={shortDate}
              tick={{ fontSize: 11.5, fill: t.tick }}
              tickLine={false}
              axisLine={{ stroke: t.axis }}
            />
            <YAxis
              tick={{ fontSize: 11.5, fill: t.tick }}
              tickLine={false}
              axisLine={false}
              width={58}
              tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              cursor={{ fill: t.cursor }}
              labelStyle={{ fontWeight: 600, color: t.tooltipText, marginBottom: 4 }}
              labelFormatter={(label) => shortDate(String(label))}
              formatter={(v, name) => [`${money(Number(v))}/qtl`, String(name).replace(/\s*\(₹\/quintal\)/i, '')]}
            />
            <Legend
              verticalAlign="top"
              height={30}
              iconType="circle"
              iconSize={8}
              wrapperStyle={{ color: t.categoryTick, fontSize: '12px' }}
              formatter={(val) => String(val).replace(/\s*\(₹\/quintal\)/i, '')}
            />
            {activeKeys.map((key, idx) => (
              <Bar
                key={key}
                dataKey={key}
                fill={t.palette[idx % t.palette.length]}
                radius={[5, 5, 0, 0]}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    )
  }

  const barHeight = Math.min(330, Math.max(185, data.length * 42 + 44))
  const lowestVal = Math.min(...data.map((d) => Number(d.value)))

  return (
    <div className="chart" style={{ height: `${barHeight}px` }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, left: 8, right: 24, bottom: 4 }}>
          <CartesianGrid horizontal={false} stroke={t.grid} strokeDasharray="3 3" />
          <XAxis
            type="number"
            tick={{ fontSize: 11.5, fill: t.tick }}
            tickLine={false}
            axisLine={{ stroke: t.axis }}
            tickFormatter={(v) => `₹${Number(v).toLocaleString('en-IN')}`}
          />
          <YAxis
            type="category"
            dataKey="name"
            tick={{ fontSize: 12.5, fill: t.categoryTick, fontWeight: 500 }}
            tickLine={false}
            axisLine={false}
            width={136}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={{ fill: t.cursor }}
            labelStyle={{ fontWeight: 600, color: t.tooltipText, marginBottom: 4 }}
            formatter={(v) => [`${money(Number(v))}/qtl`, unit]}
          />
          <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={20} isAnimationActive={false}>
            {data.map((pt, i) => (
              <Cell
                key={i}
                fill={Number(pt.value) === lowestVal ? t.bestBar : t.bar}
                fillOpacity={Number(pt.value) === lowestVal ? 0.96 : t.barOpacity}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
