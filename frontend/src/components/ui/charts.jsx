"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

const RadarContext = React.createContext(null)

function useRadar() {
  const ctx = React.useContext(RadarContext)
  if (!ctx) {
    throw new Error("Radar subcomponents must be used inside <RadarChart />")
  }
  return ctx
}

const VIEWBOX_WIDTH = 380
const VIEWBOX_HEIGHT = 320
const CENTER_X = VIEWBOX_WIDTH / 2
const CENTER_Y = VIEWBOX_HEIGHT / 2
const OUTER_RADIUS = 96

function getSpokeAngleRad(index, total, startAngleDeg) {
  const step = 360 / Math.max(1, total)
  const angleDeg = startAngleDeg - index * step
  return (angleDeg * Math.PI) / 180
}

function polarToCartesian(cx, cy, r, angleRad) {
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy - r * Math.sin(angleRad),
  }
}

export function RadarChart({
  ariaLabel = "Radar Chart",
  className,
  data = [],
  metrics = [],
  levels = 4,
  maxValue,
  startAngle = 180,
  hoveredIndex: controlledHoveredIndex,
  onHoverChange,
  hoveredMetric: controlledHoveredMetric,
  onMetricHoverChange,
  children,
}) {
  const [internalHoveredIndex, setInternalHoveredIndex] = React.useState(null)
  const [internalHoveredMetric, setInternalHoveredMetric] = React.useState(null)

  const hoveredIndex =
    controlledHoveredIndex !== undefined
      ? controlledHoveredIndex
      : internalHoveredIndex
  const setHoveredIndex = onHoverChange || setInternalHoveredIndex

  const hoveredMetric =
    controlledHoveredMetric !== undefined
      ? controlledHoveredMetric
      : internalHoveredMetric
  const setHoveredMetric = onMetricHoverChange || setInternalHoveredMetric

  const computedMax = React.useMemo(() => {
    if (typeof maxValue === "number" && maxValue > 0) return maxValue
    let highest = 0
    for (const series of data) {
      for (const metric of metrics) {
        const val = Number(series?.values?.[metric.key] ?? 0)
        if (val > highest) highest = val
      }
    }
    return highest > 0 ? highest : 1
  }, [data, metrics, maxValue])

  const contextValue = React.useMemo(
    () => ({
      data,
      metrics,
      levels,
      maxValue: computedMax,
      startAngle,
      cx: CENTER_X,
      cy: CENTER_Y,
      radius: OUTER_RADIUS,
      hoveredIndex,
      setHoveredIndex,
      hoveredMetric,
      setHoveredMetric,
    }),
    [
      data,
      metrics,
      levels,
      computedMax,
      startAngle,
      hoveredIndex,
      setHoveredIndex,
      hoveredMetric,
      setHoveredMetric,
    ]
  )

  return (
    <RadarContext.Provider value={contextValue}>
      <div className={cn("w-full select-none", className)}>
        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`}
          className="w-full h-auto overflow-visible"
          onMouseLeave={() => {
            setHoveredIndex(null)
            setHoveredMetric(null)
          }}
        >
          {children}
        </svg>
      </div>
    </RadarContext.Provider>
  )
}

export function RadarGrid({ showLabels = false, className }) {
  const { metrics, levels, maxValue, startAngle, cx, cy, radius } = useRadar()
  const count = metrics.length
  if (count < 3) return null

  const rings = Array.from({ length: levels }, (_, idx) => {
    const levelRatio = (idx + 1) / levels
    const r = radius * levelRatio
    const pts = metrics
      .map((_, mIdx) => {
        const rad = getSpokeAngleRad(mIdx, count, startAngle)
        const { x, y } = polarToCartesian(cx, cy, r, rad)
        return `${x.toFixed(2)},${y.toFixed(2)}`
      })
      .join(" ")
    return { levelRatio, r, pts, label: Math.round(maxValue * levelRatio) }
  })

  return (
    <g className={cn("radar-grid", className)}>
      {rings.map((ring, idx) => (
        <React.Fragment key={`ring-${idx}`}>
          <polygon
            points={ring.pts}
            fill="none"
            stroke="var(--border)"
            strokeWidth={idx === levels - 1 ? 1.25 : 1}
            strokeOpacity={idx === levels - 1 ? 0.85 : 0.55}
          />
          {showLabels && (
            <text
              x={cx + 4}
              y={cy - ring.r + 3}
              className="fill-slate-400 dark:fill-slate-500 text-[9px] tabular-nums"
            >
              {ring.label}
            </text>
          )}
        </React.Fragment>
      ))}
    </g>
  )
}

export function RadarAxis({ className }) {
  const { metrics, startAngle, cx, cy, radius, hoveredIndex, hoveredMetric } =
    useRadar()
  const count = metrics.length
  if (count < 3) return null

  const isAnyHovered = hoveredIndex !== null

  return (
    <g className={cn("radar-axis", className)}>
      {metrics.map((metric, idx) => {
        const rad = getSpokeAngleRad(idx, count, startAngle)
        const { x, y } = polarToCartesian(cx, cy, radius, rad)
        const isSpokeHighlighted = isAnyHovered || hoveredMetric === metric.key

        return (
          <line
            key={`axis-${metric.key}`}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="var(--border)"
            strokeWidth={isSpokeHighlighted ? 1.5 : 1}
            strokeOpacity={isSpokeHighlighted ? 0.95 : 0.55}
            className="transition-all duration-200"
          />
        )
      })}
    </g>
  )
}

export function RadarLabels({
  interactive = false,
  showValues = true,
  seriesIndex = 0,
  className,
}) {
  const {
    data,
    metrics,
    startAngle,
    cx,
    cy,
    radius,
    hoveredIndex,
    setHoveredMetric,
    hoveredMetric,
  } = useRadar()
  const count = metrics.length
  if (count < 3) return null

  const isChartHovered = hoveredIndex !== null
  const activeSeries = data[seriesIndex]

  return (
    <g className={cn("radar-labels", className)}>
      {metrics.map((metric, idx) => {
        const rad = getSpokeAngleRad(idx, count, startAngle)
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        const labelRadius = radius + 16
        const { x, y } = polarToCartesian(cx, cy, labelRadius, rad)

        const val = Number(activeSeries?.values?.[metric.key] ?? 0)
        const isMetricHovered = hoveredMetric === metric.key
        const isBright = isChartHovered || isMetricHovered

        let textAnchor = "middle"
        let dx = 0
        let dyLabel = 0
        let dyBadge = 0

        if (Math.abs(cos) > 0.5) {
          textAnchor = cos < 0 ? "end" : "start"
          dx = cos < 0 ? -4 : 4
          dyLabel = showValues ? -6 : 0
          dyBadge = 11
        } else if (sin > 0.5) {
          textAnchor = "middle"
          dyLabel = -4
          dyBadge = -21
        } else {
          textAnchor = "middle"
          dyLabel = 6
          dyBadge = 23
        }

        const valStr = String(val)
        const badgeWidth = Math.max(26, valStr.length * 7.5 + 14)
        const badgeHeight = 18
        const badgeX =
          textAnchor === "end"
            ? x + dx - badgeWidth
            : textAnchor === "start"
            ? x + dx
            : x - badgeWidth / 2

        const labelText = metric.arrow
          ? cos > 0.5
            ? `${metric.label} ${metric.arrow}`
            : `${metric.arrow} ${metric.label}`
          : metric.label

        return (
          <g
            key={`label-${metric.key}`}
            className={cn(
              "transition-opacity duration-200",
              interactive ? "cursor-pointer" : "",
              isBright ? "opacity-100" : "opacity-80"
            )}
            onMouseEnter={
              interactive ? () => setHoveredMetric(metric.key) : undefined
            }
            onMouseLeave={
              interactive ? () => setHoveredMetric(null) : undefined
            }
            onClick={
              interactive
                ? () =>
                    setHoveredMetric(
                      hoveredMetric === metric.key ? null : metric.key
                    )
                : undefined
            }
          >
            <text
              x={x + dx}
              y={y + dyLabel}
              textAnchor={textAnchor}
              dominantBaseline="central"
              className={cn(
                "text-[11px] transition-colors duration-200",
                isBright
                  ? "fill-slate-900 dark:fill-white font-semibold"
                  : "fill-slate-600 dark:fill-slate-400 font-medium"
              )}
            >
              {labelText}
            </text>
            {showValues && (
              <>
                <rect
                  x={badgeX}
                  y={y + dyBadge - badgeHeight / 2}
                  width={badgeWidth}
                  height={badgeHeight}
                  rx={9}
                  strokeWidth={1}
                  className={cn(
                    "transition-all duration-200",
                    isMetricHovered || (isBright && val > 0)
                      ? "fill-violet-500/20 stroke-violet-500/60"
                      : val > 0
                      ? "fill-violet-500/12 stroke-violet-500/35"
                      : "fill-slate-200/70 dark:fill-slate-800/70 stroke-slate-300/60 dark:stroke-white/10"
                  )}
                />
                <text
                  x={badgeX + badgeWidth / 2}
                  y={y + dyBadge}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={cn(
                    "text-[11px] tabular-nums transition-colors duration-200",
                    isMetricHovered || val > 0
                      ? "fill-violet-700 dark:fill-violet-300 font-bold"
                      : "fill-slate-500 dark:fill-slate-400 font-medium"
                  )}
                >
                  {valStr}
                </text>
              </>
            )}
          </g>
        )
      })}
    </g>
  )
}

export function RadarArea({
  index = 0,
  color = "var(--chart-3)",
  showPoints = true,
  showArrows = true,
  className,
}) {
  const {
    data,
    metrics,
    maxValue,
    startAngle,
    cx,
    cy,
    radius,
    hoveredIndex,
    setHoveredIndex,
    hoveredMetric,
    setHoveredMetric,
  } = useRadar()

  const series = data[index]
  if (!series || metrics.length < 3) return null

  const count = metrics.length
  const points = metrics.map((metric, mIdx) => {
    const rawValue = Number(series?.values?.[metric.key] ?? 0)
    const ratio = Math.max(0, Math.min(1, rawValue / maxValue))
    const r = radius * ratio
    const rad = getSpokeAngleRad(mIdx, count, startAngle)
    const { x, y } = polarToCartesian(cx, cy, r, rad)
    return {
      key: metric.key,
      value: rawValue,
      x,
      y,
      r,
    }
  })

  const hasAnyValue = points.some((p) => p.value > 0)
  if (!hasAnyValue) return null

  const polygonPoints = points
    .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(" ")

  const isHovered = hoveredIndex === index
  const isDimmed = hoveredIndex !== null && hoveredIndex !== index

  return (
    <g
      className={cn("radar-area transition-opacity duration-200", className)}
      style={{ opacity: isDimmed ? 0.25 : 1 }}
      onMouseEnter={() => setHoveredIndex(index)}
      onMouseLeave={() => setHoveredIndex(null)}
    >
      <polygon
        points={polygonPoints}
        fill={color}
        fillOpacity={isHovered ? 0.38 : 0.24}
        stroke={color}
        strokeWidth={isHovered ? 2.5 : 2}
        strokeLinejoin="round"
        className="transition-all duration-200 cursor-pointer"
      />

      {showArrows &&
        points.map((pt) => {
          if (pt.value <= 0 || pt.r <= 2) return null
          const dx = pt.x - cx
          const dy = pt.y - cy
          const ux = dx / pt.r
          const uy = dy / pt.r
          const px = -uy
          const py = ux

          const headLen = Math.min(10, pt.r * 0.45)
          const headHalfWidth = 4.2
          const shaftEndX = pt.x - ux * (headLen * 0.75)
          const shaftEndY = pt.y - uy * (headLen * 0.75)
          const baseX = pt.x - ux * headLen
          const baseY = pt.y - uy * headLen

          const arrowPoints = [
            `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`,
            `${(baseX + px * headHalfWidth).toFixed(2)},${(baseY + py * headHalfWidth).toFixed(2)}`,
            `${(baseX - px * headHalfWidth).toFixed(2)},${(baseY - py * headHalfWidth).toFixed(2)}`,
          ].join(" ")

          const isPtActive = isHovered || hoveredMetric === pt.key

          return (
            <g key={`arrow-${pt.key}`} className="pointer-events-none">
              <line
                x1={cx}
                y1={cy}
                x2={shaftEndX}
                y2={shaftEndY}
                stroke={color}
                strokeWidth={isPtActive ? 2.6 : 2}
                strokeLinecap="round"
                strokeOpacity={isPtActive ? 1 : 0.85}
                className="transition-all duration-200"
              />
              <polygon
                points={arrowPoints}
                fill={color}
                stroke="var(--card)"
                strokeWidth={1.1}
                strokeLinejoin="round"
              />
            </g>
          )
        })}

      {showPoints &&
        points.map((pt) => {
          const isPtActive = hoveredMetric === pt.key
          return (
            <circle
              key={`pt-${pt.key}`}
              cx={pt.x}
              cy={pt.y}
              r={isPtActive ? 6 : pt.value > 0 ? 4 : 2.5}
              fill={pt.value > 0 ? color : "var(--muted-foreground)"}
              fillOpacity={pt.value > 0 ? 1 : 0.45}
              stroke="var(--card)"
              strokeWidth={1.5}
              className="transition-all duration-150 cursor-pointer"
              onMouseEnter={() => setHoveredMetric(pt.key)}
              onMouseLeave={() => setHoveredMetric(null)}
            />
          )
        })}
    </g>
  )
}
