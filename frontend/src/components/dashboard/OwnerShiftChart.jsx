"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  RadarArea,
  RadarAxis,
  RadarChart,
  RadarGrid,
  RadarLabels,
} from "@/components/ui/charts"
import { getLibraryShiftAnalytics } from "../../api/library"
import { getSeatHistoryByDate } from "../../api/seat"

// Ordered clockwise starting at 180° (Left -> Top -> Right -> Bottom)
const SHIFT_METRICS = [
  {
    key: "morning",
    shift: "6–11 AM",
    label: "6–11 AM",
    name: "Morning",
    timeRange: "6:00 AM – 11:00 AM",
    direction: "left",
    arrow: "←",
  },
  {
    key: "afternoon",
    shift: "11–4 PM",
    label: "11–4 PM",
    name: "Afternoon",
    timeRange: "11:00 AM – 4:00 PM",
    direction: "top",
    arrow: "↑",
  },
  {
    key: "evening",
    shift: "4–9 PM",
    label: "4–9 PM",
    name: "Evening",
    timeRange: "4:00 PM – 9:00 PM",
    direction: "right",
    arrow: "→",
  },
  {
    key: "night",
    shift: "9–6 AM",
    label: "9–6 AM",
    name: "Night",
    timeRange: "9:00 PM – 6:00 AM",
    direction: "bottom",
    arrow: "↓",
  },
]

function buildTimeSlotsFromSeatHistory(historyRes) {
  const tz = historyRes?.overview?.timezone || "Asia/Kolkata"
  const hourFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    hour12: false,
  })

  const buckets = {
    left: { users: new Set(), entries: 0 },
    top: { users: new Set(), entries: 0 },
    right: { users: new Set(), entries: 0 },
    bottom: { users: new Set(), entries: 0 },
  }
  const dayUsers = new Set()

  for (const seat of historyRes?.seats || []) {
    for (const sess of seat?.sessions || []) {
      if (!sess?.checkInTime) continue
      const userKey =
        sess.user?._id ||
        sess.user?.email ||
        sess.sessionId ||
        `${seat.seatNumber}-${sess.checkInTime}`

      dayUsers.add(String(userKey))

      const hourPart = hourFormatter
        .formatToParts(new Date(sess.checkInTime))
        .find((p) => p.type === "hour")?.value
      const checkInHour = Number(hourPart ?? 0) % 24

      let dir = "bottom"
      if (checkInHour >= 6 && checkInHour < 11) dir = "left"
      else if (checkInHour >= 11 && checkInHour < 16) dir = "top"
      else if (checkInHour >= 16 && checkInHour < 21) dir = "right"

      buckets[dir].users.add(String(userKey))
      buckets[dir].entries += 1
    }
  }

  return {
    chartData: SHIFT_METRICS.map((m) => ({
      shift: m.shift,
      label: m.name,
      timeRange: m.timeRange,
      direction: m.direction,
      visitors: buckets[m.direction].users.size,
      entries: buckets[m.direction].entries,
    })),
    totalVisitors:
      typeof historyRes?.overview?.uniqueVisitors === "number"
        ? historyRes.overview.uniqueVisitors
        : dayUsers.size,
  }
}

function hasDirectionalTimeSlots(items) {
  return (
    Array.isArray(items) &&
    items.some((d) => ["left", "top", "right", "bottom"].includes(d?.direction))
  )
}

export function OwnerShiftChart({ libraryId }) {
  const [chartData, setChartData] = React.useState([])
  const [loading, setLoading] = React.useState(true)
  const [totalVisitors, setTotalVisitors] = React.useState(0)
  const [hovered, setHovered] = React.useState(null)
  const [hoveredMetric, setHoveredMetric] = React.useState(null)

  // Date state initialized to today
  const [selectedDate, setSelectedDate] = React.useState(new Date())

  const formattedDateForAPI = selectedDate.toLocaleDateString("en-CA")
  const displayDate = selectedDate.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  })

  // Prevent navigating past today
  const isFutureDate = () => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const current = new Date(selectedDate)
    current.setHours(0, 0, 0, 0)
    return current >= today
  }

  React.useEffect(() => {
    if (!libraryId) return
    let cancelled = false

    const fetchData = async () => {
      setLoading(true)
      try {
        const response = await getLibraryShiftAnalytics(
          libraryId,
          formattedDateForAPI
        )
        if (cancelled) return

        if (response?.success && hasDirectionalTimeSlots(response.chartData)) {
          setChartData(response.chartData)
          setTotalVisitors(response.totalVisitors || 0)
          return
        }

        // Fallback for deployments whose /attendance-shifts still returns shift-code buckets
        const historyRes = await getSeatHistoryByDate(
          libraryId,
          formattedDateForAPI
        )
        if (cancelled) return

        if (historyRes?.success) {
          const derived = buildTimeSlotsFromSeatHistory(historyRes)
          setChartData(derived.chartData)
          setTotalVisitors(derived.totalVisitors)
        } else {
          setChartData([])
          setTotalVisitors(response?.totalVisitors || 0)
        }
      } catch {
        if (cancelled) return
        try {
          const historyRes = await getSeatHistoryByDate(
            libraryId,
            formattedDateForAPI
          )
          if (!cancelled && historyRes?.success) {
            const derived = buildTimeSlotsFromSeatHistory(historyRes)
            setChartData(derived.chartData)
            setTotalVisitors(derived.totalVisitors)
            return
          }
        } catch {
          // ignore fallback error
        }
        if (!cancelled) {
          setChartData([])
          setTotalVisitors(0)
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    fetchData()
    return () => {
      cancelled = true
    }
  }, [libraryId, formattedDateForAPI])

  const handlePrevDay = () => {
    setSelectedDate((prev) => {
      const newDate = new Date(prev)
      newDate.setDate(newDate.getDate() - 1)
      return newDate
    })
  }

  const handleNextDay = () => {
    setSelectedDate((prev) => {
      const newDate = new Date(prev)
      newDate.setDate(newDate.getDate() + 1)
      return newDate
    })
  }

  const { radarSeries, slotDetails, peakSlot } = React.useMemo(() => {
    const values = {}
    const details = {}
    let topSlot = null

    for (const metric of SHIFT_METRICS) {
      const match = chartData.find(
        (d) => d.direction === metric.direction || d.shift === metric.shift
      )
      const visitors = Number(match?.visitors || 0)
      const entries = Number(match?.entries ?? match?.visitors ?? 0)
      values[metric.key] = visitors
      details[metric.key] = { ...metric, visitors, entries }

      if (!topSlot || visitors > topSlot.visitors) {
        topSlot = details[metric.key]
      }
    }

    return {
      radarSeries: [
        {
          label: "Student Entries",
          values,
        },
      ],
      slotDetails: details,
      peakSlot: topSlot,
    }
  }, [chartData])

  const hoveredLine = React.useMemo(() => {
    if (hoveredMetric && slotDetails[hoveredMetric]) {
      const slot = slotDetails[hoveredMetric]
      return `Highlighting ${slot.name} (${slot.timeRange}) — ${slot.visitors} ${
        slot.visitors === 1 ? "student" : "students"
      }`
    }
    if (hovered !== null) {
      if (peakSlot && peakSlot.visitors > 0) {
        return `Highlighting Student Entries — Peak: ${peakSlot.name} (${peakSlot.shift}, ${peakSlot.visitors})`
      }
      return "Highlighting Student Entries"
    }
    if (totalVisitors === 0) {
      return "No student entries recorded for this day"
    }
    return "Hover shape or time range to inspect entries"
  }, [hovered, hoveredMetric, slotDetails, peakSlot, totalVisitors])

  if (!libraryId) {
    return null
  }

  return (
    <Card className="py-0 border-slate-200 dark:border-white/[0.05] shadow-xl shadow-slate-200/50 dark:shadow-none overflow-hidden group transition-all w-full h-full flex flex-col">
      <CardHeader className="flex flex-col items-stretch border-b border-slate-100 dark:border-white/5 px-4 pt-4 pb-3 sm:px-6 sm:pt-6 sm:pb-4">
        <div className="flex justify-between items-center w-full">
          <div className="text-left">
            <CardTitle className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
              Shifts
            </CardTitle>
            <CardDescription className="hidden sm:block text-slate-500 dark:text-slate-400">
              Student entry distribution by time range
            </CardDescription>
          </div>

          <div className="flex items-center space-x-1 sm:space-x-2 bg-slate-100 dark:bg-slate-800 rounded-full p-1 mt-0">
            <button
              onClick={handlePrevDay}
              className="p-1 sm:p-1.5 rounded-full hover:bg-white dark:hover:bg-slate-700 transition-colors"
              aria-label="Previous Day"
            >
              <ChevronLeft className="w-4 h-4 text-slate-600 dark:text-slate-300" />
            </button>
            <span className="text-[11px] sm:text-sm font-medium w-16 sm:w-32 text-center text-slate-700 dark:text-slate-200 uppercase sm:capitalize whitespace-nowrap overflow-hidden text-ellipsis">
              {selectedDate.toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
              })}
            </span>
            <button
              onClick={handleNextDay}
              disabled={isFutureDate()}
              className={`p-1 sm:p-1.5 rounded-full transition-colors ${
                isFutureDate()
                  ? "opacity-50 cursor-not-allowed"
                  : "hover:bg-white dark:hover:bg-slate-700"
              }`}
              aria-label="Next Day"
            >
              <ChevronRight className="w-4 h-4 text-slate-600 dark:text-slate-300" />
            </button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="flex-1 px-3 sm:px-6 py-4 bg-slate-50/50 dark:bg-black/20 flex items-center justify-center">
        {loading ? (
          <div className="h-[250px] w-full flex items-center justify-center">
            <div className="animate-spin w-8 h-8 rounded-full border-2 border-indigo-500 border-t-transparent"></div>
          </div>
        ) : (
          <RadarChart
            ariaLabel="Shift entry radar chart"
            className="mx-auto w-full max-w-[360px]"
            data={radarSeries}
            hoveredIndex={hovered}
            hoveredMetric={hoveredMetric}
            levels={4}
            metrics={SHIFT_METRICS}
            startAngle={180}
            onHoverChange={setHovered}
            onMetricHoverChange={setHoveredMetric}
          >
            <RadarGrid showLabels={false} />
            <RadarAxis />
            <RadarLabels interactive showValues />
            <RadarArea color="var(--chart-3)" index={0} showPoints showArrows />
          </RadarChart>
        )}
      </CardContent>

      <CardFooter className="flex-col items-start gap-1.5 text-sm border-t border-slate-100 dark:border-white/5 py-3 sm:py-4 px-4 sm:px-6 bg-slate-50/80 dark:bg-black/40">
        <div className="flex items-center justify-between w-full gap-2">
          <div className="font-medium leading-snug text-slate-800 dark:text-slate-200 truncate">
            {hoveredLine}
          </div>
          <div className="flex items-center gap-1.5 shrink-0 font-bold text-slate-800 dark:text-slate-200">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Total
            </span>
            <span className="text-violet-500 dark:text-violet-400 text-base tabular-nums">
              {loading ? "..." : totalVisitors}
            </span>
          </div>
        </div>
        <div className="text-slate-500 dark:text-slate-400 text-xs leading-none">
          Distribution for {displayDate}
        </div>
      </CardFooter>
    </Card>
  )
}
