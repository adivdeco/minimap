import React, { useState, useEffect, useMemo, useRef, useId } from 'react';
import {
    X, ChevronLeft, ChevronRight, CalendarDays, Armchair, Users, Clock,
    Activity, Search, Layers, List, History, Mail, Phone, Sparkles, CheckCircle2
} from 'lucide-react';
import { getSeatHistoryCalendar, getSeatHistoryByDate } from '../api/seat';
import { formatTime12h } from '../lib/utils';
import { toast } from 'react-toastify';

const formatDuration = (minutes) => {
    const mins = Math.max(0, Math.round(Number(minutes) || 0));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
};

const formatClock = (isoString, timezone) => {
    if (!isoString) return '—';
    try {
        return new Date(isoString).toLocaleTimeString('en-IN', {
            timeZone: timezone || 'Asia/Kolkata',
            hour: 'numeric',
            minute: '2-digit',
            hour12: true
        });
    } catch {
        return new Date(isoString).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
    }
};

const getCheckoutBadge = (session) => {
    if (session.isOngoing) {
        return {
            label: 'Inside Now',
            classes: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
            dot: true
        };
    }
    if (session.checkoutReason === 'shift_ended') {
        return {
            label: 'Shift Ended',
            classes: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30'
        };
    }
    if (session.sessionStatus === 'auto_released' || session.checkoutReason === 'auto_expiry') {
        return {
            label: 'Auto-Released',
            classes: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
        };
    }
    if (session.checkoutReason === 'admin_override') {
        return {
            label: 'Admin Vacated',
            classes: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
        };
    }
    return {
        label: 'Checked Out',
        classes: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-white/10 dark:text-slate-300 dark:border-white/10'
    };
};

const getHeatmapStyle = (rate, isSelected) => {
    if (isSelected) {
        return 'bg-indigo-600 text-white border-indigo-600 shadow-lg shadow-indigo-500/30';
    }
    if (!rate || rate <= 0) {
        return 'bg-slate-50/70 dark:bg-white/[0.03] text-slate-500 dark:text-slate-400 border-transparent hover:bg-slate-100 dark:hover:bg-white/10';
    }
    if (rate < 35) {
        return 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/20 hover:border-emerald-400';
    }
    if (rate < 70) {
        return 'bg-teal-100/80 dark:bg-teal-500/20 text-teal-800 dark:text-teal-200 border-teal-300/80 dark:border-teal-500/30 hover:border-teal-500';
    }
    return 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-800 dark:text-indigo-200 border-indigo-300 dark:border-indigo-500/40 hover:border-indigo-500';
};

const SeatHistoryModal = ({ isOpen, libraryId, initialSeatNumber = '', onClose }) => {
    const dialogRef = useRef(null);
    const titleId = useId();
    const searchInputId = useId();
    const regionLabelId = useId();

    const todayStr = useMemo(() => new Date().toLocaleDateString('en-CA'), []);
    const [selectedDate, setSelectedDate] = useState(todayStr);
    const [viewMonth, setViewMonth] = useState(() => {
        const now = new Date();
        return { month: now.getMonth() + 1, year: now.getFullYear() };
    });

    const [calendarDays, setCalendarDays] = useState([]);
    const [calendarLoading, setCalendarLoading] = useState(false);

    const [dayHistory, setDayHistory] = useState(null);
    const [dayLoading, setDayLoading] = useState(false);

    const [searchQuery, setSearchQuery] = useState(initialSeatNumber);
    const [occupancyFilter, setOccupancyFilter] = useState('used'); // 'all' | 'used' | 'unused'
    const [categoryFilter, setCategoryFilter] = useState('All');
    const [viewStyle, setViewStyle] = useState('seats'); // 'seats' | 'log'
    const [expandedSeats, setExpandedSeats] = useState({});

    useEffect(() => {
        if (isOpen) {
            setSearchQuery(initialSeatNumber || '');
            setOccupancyFilter(initialSeatNumber ? 'all' : 'used');
            if (dialogRef.current && !dialogRef.current.open) {
                dialogRef.current.showModal();
            }
        } else if (dialogRef.current?.open) {
            dialogRef.current.close();
        }
    }, [isOpen, initialSeatNumber]);

    const handleDialogClose = () => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
    };

    // Load monthly heatmap summary
    useEffect(() => {
        if (!isOpen || !libraryId) return;
        let cancelled = false;

        const fetchCalendar = async () => {
            setCalendarLoading(true);
            try {
                const res = await getSeatHistoryCalendar(libraryId, viewMonth.month, viewMonth.year);
                if (!cancelled && res.success) {
                    setCalendarDays(res.days || []);
                }
            } catch {
                if (!cancelled) toast.error('Failed to load calendar summary');
            } finally {
                if (!cancelled) setCalendarLoading(false);
            }
        };

        fetchCalendar();
        return () => { cancelled = true; };
    }, [isOpen, libraryId, viewMonth.month, viewMonth.year]);

    // Load selected day's seat occupancy details
    useEffect(() => {
        if (!isOpen || !libraryId || !selectedDate) return;
        let cancelled = false;

        const fetchDayDetails = async () => {
            setDayLoading(true);
            try {
                const res = await getSeatHistoryByDate(libraryId, selectedDate);
                if (!cancelled && res.success) {
                    setDayHistory(res);
                }
            } catch {
                if (!cancelled) toast.error('Failed to load seat occupancy for selected date');
            } finally {
                if (!cancelled) setDayLoading(false);
            }
        };

        fetchDayDetails();
        return () => { cancelled = true; };
    }, [isOpen, libraryId, selectedDate]);

    const calendarMap = useMemo(() => {
        const m = new Map();
        for (const d of calendarDays) {
            m.set(d.date, d);
        }
        return m;
    }, [calendarDays]);

    const monthSummary = useMemo(() => {
        let activeDays = 0;
        let totalVisits = 0;
        let totalMinutes = 0;
        for (const d of calendarDays) {
            if (d.totalSessions > 0) {
                activeDays += 1;
                totalVisits += d.totalSessions;
                totalMinutes += d.totalMinutes || 0;
            }
        }
        return { activeDays, totalVisits, totalMinutes };
    }, [calendarDays]);

    const nowDate = new Date();
    const isCurrentOrFutureMonth =
        viewMonth.year > nowDate.getFullYear() ||
        (viewMonth.year === nowDate.getFullYear() && viewMonth.month >= nowDate.getMonth() + 1);

    const handlePrevMonth = () => {
        setViewMonth(prev => prev.month === 1
            ? { month: 12, year: prev.year - 1 }
            : { month: prev.month - 1, year: prev.year });
    };

    const handleNextMonth = () => {
        if (isCurrentOrFutureMonth) return;
        setViewMonth(prev => prev.month === 12
            ? { month: 1, year: prev.year + 1 }
            : { month: prev.month + 1, year: prev.year });
    };

    const handleJumpToday = () => {
        const now = new Date();
        setViewMonth({ month: now.getMonth() + 1, year: now.getFullYear() });
        setSelectedDate(now.toLocaleDateString('en-CA'));
    };

    const monthTitle = new Date(viewMonth.year, viewMonth.month - 1, 1).toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric'
    });
    const firstDayOffset = (new Date(viewMonth.year, viewMonth.month - 1, 1).getDay() + 6) % 7; // Mon = 0
    const daysInMonth = new Date(viewMonth.year, viewMonth.month, 0).getDate();

    const formattedSelectedDate = useMemo(() => {
        if (!selectedDate) return '';
        const [y, m, d] = selectedDate.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            year: 'numeric'
        });
    }, [selectedDate]);

    const allSeats = dayHistory?.seats || [];
    const overview = dayHistory?.overview;
    const tz = overview?.timezone || 'Asia/Kolkata';

    const categories = useMemo(() => {
        const cats = new Set(allSeats.map(s => s.category || 'General'));
        return ['All', ...Array.from(cats)];
    }, [allSeats]);

    const filteredSeats = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return allSeats.filter(seat => {
            if (occupancyFilter === 'used' && seat.sessionCount === 0) return false;
            if (occupancyFilter === 'unused' && seat.sessionCount > 0) return false;
            if (categoryFilter !== 'All' && (seat.category || 'General') !== categoryFilter) return false;

            if (!q) return true;
            if (seat.seatNumber?.toLowerCase().includes(q)) return true;
            if (seat.category?.toLowerCase().includes(q)) return true;
            return (seat.sessions || []).some(s =>
                s.user?.name?.toLowerCase().includes(q) ||
                s.user?.email?.toLowerCase().includes(q) ||
                s.user?.phone?.toLowerCase().includes(q) ||
                s.shiftName?.toLowerCase().includes(q)
            );
        });
    }, [allSeats, occupancyFilter, categoryFilter, searchQuery]);

    const chronologicalSessions = useMemo(() => {
        const rows = [];
        for (const seat of filteredSeats) {
            for (const sess of (seat.sessions || [])) {
                rows.push({
                    ...sess,
                    seatNumber: seat.seatNumber,
                    category: seat.category
                });
            }
        }
        rows.sort((a, b) => new Date(a.checkInTime || 0) - new Date(b.checkInTime || 0));
        return rows;
    }, [filteredSeats]);

    const toggleSeatExpand = (seatKey) => {
        setExpandedSeats(prev => ({
            ...prev,
            [seatKey]: prev[seatKey] === false ? true : false
        }));
    };

    return (
        <dialog
            ref={dialogRef}
            closedby="closerequest"
            aria-labelledby={titleId}
            onClose={handleDialogClose}
            className="p-0 m-auto bg-transparent w-[calc(100%-1.5rem)] max-w-6xl rounded-3xl shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-md overflow-visible"
        >
            {isOpen && (
                <div className="bg-white dark:bg-[#0D0E12] text-slate-900 dark:text-white rounded-3xl border border-slate-200 dark:border-white/10 overflow-hidden max-h-[92vh] flex flex-col">

                    {/* ── Top Header ───────────────────────────────────────── */}
                    <div className="px-6 py-5 bg-gradient-to-r from-indigo-600 via-blue-600 to-violet-600 text-white flex flex-wrap items-center justify-between gap-4 shrink-0">
                        <div className="flex items-center gap-3.5">
                            <div className="p-2.5 rounded-2xl bg-white/15 backdrop-blur-md border border-white/20">
                                <History className="w-6 h-6" aria-hidden="true" />
                            </div>
                            <div>
                                <h1 id={titleId} className="text-xl font-extrabold tracking-tight">
                                    Seat Occupancy History
                                </h1>
                                <p className="text-xs text-white/80 mt-0.5">
                                    Browse date-wise seat usage, occupants, timings & shift breakdown
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2.5">
                            <button
                                type="button"
                                onClick={handleJumpToday}
                                className="px-3.5 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 text-xs font-bold transition-colors"
                            >
                                Today
                            </button>
                            <button
                                type="button"
                                onClick={handleDialogClose}
                                aria-label="Close seat occupancy history"
                                className="p-2 rounded-full bg-white/15 hover:bg-white/25 transition-colors"
                            >
                                <X className="w-5 h-5" aria-hidden="true" />
                            </button>
                        </div>
                    </div>

                    {/* ── Main Content Workspace ───────────────────────────── */}
                    <div className="flex-1 overflow-y-auto p-5 sm:p-6">
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">

                            {/* LEFT (4 cols): Elegant Interactive Calendar */}
                            <aside className="lg:col-span-4 bg-slate-50/70 dark:bg-[#14151B] border border-slate-200/80 dark:border-white/10 rounded-3xl p-5 shadow-xs lg:sticky lg:top-0">
                                {/* Month Navigation */}
                                <div className="flex items-center justify-between mb-4">
                                    <div>
                                        <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                                            <CalendarDays className="w-4 h-4 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                                            {monthTitle}
                                        </h2>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                            {monthSummary.activeDays} active days · {monthSummary.totalVisits} check-ins
                                        </p>
                                    </div>

                                    <div className="flex items-center gap-1 bg-white dark:bg-white/5 p-1 rounded-xl border border-slate-200/70 dark:border-white/10">
                                        <button
                                            type="button"
                                            onClick={handlePrevMonth}
                                            aria-label="Previous month"
                                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 transition-colors"
                                        >
                                            <ChevronLeft size={16} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleNextMonth}
                                            disabled={isCurrentOrFutureMonth}
                                            aria-label="Next month"
                                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                                        >
                                            <ChevronRight size={16} />
                                        </button>
                                    </div>
                                </div>

                                {/* Weekday Headers */}
                                <div className="grid grid-cols-7 gap-1.5 mb-2 text-center">
                                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => (
                                        <span key={day} className="text-[10px] font-bold text-slate-400 uppercase tracking-wider py-1">
                                            {day}
                                        </span>
                                    ))}
                                </div>

                                {/* Calendar Grid */}
                                <div className={`grid grid-cols-7 gap-1.5 ${calendarLoading ? 'opacity-60' : ''}`}>
                                    {[...Array(firstDayOffset)].map((_, idx) => (
                                        <div key={`empty-${idx}`} className="h-11 rounded-xl" />
                                    ))}

                                    {[...Array(daysInMonth)].map((_, idx) => {
                                        const dayNum = idx + 1;
                                        const dateKey = `${viewMonth.year}-${String(viewMonth.month).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                                        const summary = calendarMap.get(dateKey);
                                        const isFuture = dateKey > todayStr;
                                        const isToday = dateKey === todayStr;
                                        const isSelected = dateKey === selectedDate;
                                        const seatsUsed = summary?.seatsUsed || 0;
                                        const rate = summary?.occupancyRate || 0;

                                        return (
                                            <button
                                                key={dateKey}
                                                type="button"
                                                disabled={isFuture}
                                                onClick={() => setSelectedDate(dateKey)}
                                                aria-label={`${dateKey}, ${seatsUsed} seats used`}
                                                aria-pressed={isSelected}
                                                className={`h-11 rounded-xl border flex flex-col items-center justify-center relative transition-all text-xs font-bold ${
                                                    isFuture
                                                        ? 'opacity-30 cursor-not-allowed border-transparent text-slate-400'
                                                        : getHeatmapStyle(rate, isSelected)
                                                } ${isToday && !isSelected ? 'ring-2 ring-indigo-500/70 ring-offset-1 dark:ring-offset-[#14151B]' : ''}`}
                                            >
                                                <span>{dayNum}</span>
                                                {seatsUsed > 0 && !isFuture && (
                                                    <span className={`text-[9px] leading-none mt-0.5 font-semibold ${isSelected ? 'text-white/90' : 'opacity-80'}`}>
                                                        {seatsUsed}s
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>

                                {/* Heatmap Legend */}
                                <div className="mt-5 pt-4 border-t border-slate-200/80 dark:border-white/10 space-y-2.5">
                                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                                        <span className="font-semibold">Occupancy Intensity</span>
                                        <span>s = seats used</span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                                        <span className="inline-flex items-center gap-1">
                                            <span className="w-3 h-3 rounded bg-slate-200 dark:bg-white/10 border border-slate-300 dark:border-white/10" /> None
                                        </span>
                                        <span className="inline-flex items-center gap-1">
                                            <span className="w-3 h-3 rounded bg-emerald-100 dark:bg-emerald-500/20 border border-emerald-300" /> &lt;35%
                                        </span>
                                        <span className="inline-flex items-center gap-1">
                                            <span className="w-3 h-3 rounded bg-teal-200 dark:bg-teal-500/30 border border-teal-400" /> 35–69%
                                        </span>
                                        <span className="inline-flex items-center gap-1">
                                            <span className="w-3 h-3 rounded bg-indigo-200 dark:bg-indigo-500/40 border border-indigo-400" /> 70%+
                                        </span>
                                    </div>
                                </div>
                            </aside>

                            {/* RIGHT (8 cols): Per-Day Overview & Seat List */}
                            <div className="lg:col-span-8 space-y-5">

                                {/* Selected Date Banner + Utilization Bar */}
                                <div className="bg-white dark:bg-[#14151B] border border-slate-200/90 dark:border-white/10 rounded-3xl p-5 shadow-xs">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                                                    {formattedSelectedDate}
                                                </h2>
                                                {overview?.isToday && (
                                                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
                                                        Live Today
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                Per-day seat occupancy overview ({tz})
                                            </p>
                                        </div>

                                        {/* View Style Toggle */}
                                        <div className="inline-flex bg-slate-100 dark:bg-white/5 p-1 rounded-xl border border-slate-200/70 dark:border-white/10 self-start sm:self-auto">
                                            <button
                                                type="button"
                                                onClick={() => setViewStyle('seats')}
                                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${viewStyle === 'seats'
                                                    ? 'bg-white dark:bg-white/10 text-indigo-600 dark:text-white shadow-xs'
                                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                                                }`}
                                            >
                                                <Layers size={14} aria-hidden="true" /> By Seat
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setViewStyle('log')}
                                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${viewStyle === 'log'
                                                    ? 'bg-white dark:bg-white/10 text-indigo-600 dark:text-white shadow-xs'
                                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                                                }`}
                                            >
                                                <List size={14} aria-hidden="true" /> Timeline Log
                                            </button>
                                        </div>
                                    </div>

                                    {/* Per-Day KPI Grid */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                                        <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/20">
                                            <div className="flex items-center justify-between text-[11px] font-bold text-indigo-600 dark:text-indigo-300 uppercase tracking-wider">
                                                <span>Seats Used</span>
                                                <Armchair size={14} aria-hidden="true" />
                                            </div>
                                            <div className="text-xl font-black text-slate-900 dark:text-white mt-1">
                                                {dayLoading ? '—' : `${overview?.occupiedSeatsCount || 0} / ${overview?.totalSeats || 0}`}
                                            </div>
                                            <div className="text-[11px] text-indigo-600/80 dark:text-indigo-300/80 font-medium">
                                                {dayLoading ? '...' : `${overview?.occupancyPercentage || 0}% utilization`}
                                            </div>
                                        </div>

                                        <div className="p-3.5 rounded-2xl bg-blue-50/70 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/20">
                                            <div className="flex items-center justify-between text-[11px] font-bold text-blue-600 dark:text-blue-300 uppercase tracking-wider">
                                                <span>Check-ins</span>
                                                <Activity size={14} aria-hidden="true" />
                                            </div>
                                            <div className="text-xl font-black text-slate-900 dark:text-white mt-1">
                                                {dayLoading ? '—' : (overview?.totalSessions || 0)}
                                            </div>
                                            <div className="text-[11px] text-blue-600/80 dark:text-blue-300/80 font-medium">
                                                Total seat sessions
                                            </div>
                                        </div>

                                        <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-500/20">
                                            <div className="flex items-center justify-between text-[11px] font-bold text-emerald-600 dark:text-emerald-300 uppercase tracking-wider">
                                                <span>Visitors</span>
                                                <Users size={14} aria-hidden="true" />
                                            </div>
                                            <div className="text-xl font-black text-slate-900 dark:text-white mt-1">
                                                {dayLoading ? '—' : (overview?.uniqueVisitors || 0)}
                                            </div>
                                            <div className="text-[11px] text-emerald-600/80 dark:text-emerald-300/80 font-medium">
                                                Peak {dayLoading ? '—' : (overview?.peakConcurrent || 0)} at once
                                            </div>
                                        </div>

                                        <div className="p-3.5 rounded-2xl bg-purple-50/70 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20">
                                            <div className="flex items-center justify-between text-[11px] font-bold text-purple-600 dark:text-purple-300 uppercase tracking-wider">
                                                <span>Study Time</span>
                                                <Clock size={14} aria-hidden="true" />
                                            </div>
                                            <div className="text-xl font-black text-slate-900 dark:text-white mt-1">
                                                {dayLoading ? '—' : formatDuration(overview?.totalMinutes || 0)}
                                            </div>
                                            <div className="text-[11px] text-purple-600/80 dark:text-purple-300/80 font-medium">
                                                {dayLoading ? '...' : `${overview?.unusedSeatsCount || 0} seats unused`}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Utilization Progress Bar */}
                                    {!dayLoading && overview && (
                                        <div>
                                            <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-white/10 overflow-hidden">
                                                <div
                                                    className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-blue-500 to-emerald-500 transition-all duration-500"
                                                    style={{ width: `${Math.min(100, overview.occupancyPercentage || 0)}%` }}
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Search & Filter Bar */}
                                <div className="bg-white dark:bg-[#14151B] border border-slate-200/90 dark:border-white/10 rounded-2xl p-3.5 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                                    <search className="relative flex-1">
                                        <label htmlFor={searchInputId} className="sr-only">Search seat number or member</label>
                                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                                        <input
                                            id={searchInputId}
                                            type="search"
                                            value={searchQuery}
                                            onChange={(e) => setSearchQuery(e.target.value)}
                                            placeholder="Search seat # (e.g. G-1) or member name, email, phone..."
                                            className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                                        />
                                    </search>

                                    <div className="flex flex-wrap items-center gap-2">
                                        <div className="inline-flex bg-slate-100 dark:bg-white/5 p-0.5 rounded-xl border border-slate-200/70 dark:border-white/10">
                                            {[
                                                { id: 'used', label: 'Occupied' },
                                                { id: 'all', label: 'All Seats' },
                                                { id: 'unused', label: 'Unused' }
                                            ].map(f => (
                                                <button
                                                    key={f.id}
                                                    type="button"
                                                    onClick={() => setOccupancyFilter(f.id)}
                                                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${occupancyFilter === f.id
                                                        ? 'bg-white dark:bg-white/10 text-indigo-600 dark:text-white shadow-xs'
                                                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                                                    }`}
                                                >
                                                    {f.label}
                                                </button>
                                            ))}
                                        </div>

                                        {categories.length > 2 && (
                                            <select
                                                aria-label="Filter by seat category"
                                                value={categoryFilter}
                                                onChange={(e) => setCategoryFilter(e.target.value)}
                                                className="px-3 py-1.5 bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200"
                                            >
                                                {categories.map(cat => (
                                                    <option key={cat} value={cat}>{cat}</option>
                                                ))}
                                            </select>
                                        )}
                                    </div>
                                </div>

                                {/* Seat Occupancy Details */}
                                {dayLoading ? (
                                    <div className="bg-white dark:bg-[#14151B] border border-slate-200/90 dark:border-white/10 rounded-3xl p-14 flex flex-col items-center justify-center">
                                        <div className="w-9 h-9 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mb-3" />
                                        <p className="text-xs font-semibold text-slate-500">Loading seat occupancy details...</p>
                                    </div>
                                ) : filteredSeats.length === 0 ? (
                                    <div className="bg-white dark:bg-[#14151B] border border-dashed border-slate-200 dark:border-white/10 rounded-3xl p-12 text-center">
                                        <Sparkles className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" aria-hidden="true" />
                                        <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                                            No seat occupancy records match your filters
                                        </p>
                                        <p className="text-xs text-slate-400 mt-1">
                                            Try switching to "All Seats" or picking another date from the calendar.
                                        </p>
                                    </div>
                                ) : viewStyle === 'seats' ? (
                                    <div className="space-y-3">
                                        {filteredSeats.map(seat => {
                                            const seatKey = seat._id || seat.seatNumber;
                                            const isExpanded = expandedSeats[seatKey] !== false;
                                            const hasSessions = seat.sessionCount > 0;

                                            return (
                                                <div
                                                    key={seatKey}
                                                    className="bg-white dark:bg-[#14151B] border border-slate-200/90 dark:border-white/10 rounded-2xl overflow-hidden shadow-xs"
                                                >
                                                    {/* Seat Header */}
                                                    <button
                                                        type="button"
                                                        onClick={() => hasSessions && toggleSeatExpand(seatKey)}
                                                        aria-expanded={hasSessions ? isExpanded : undefined}
                                                        className={`w-full px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-left ${hasSessions ? 'hover:bg-slate-50/70 dark:hover:bg-white/[0.02] cursor-pointer' : 'cursor-default'}`}
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <div className={`w-11 h-11 rounded-xl flex flex-col items-center justify-center border font-black text-sm ${hasSessions
                                                                ? 'bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300'
                                                                : 'bg-slate-50 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400'
                                                            }`}>
                                                                <span className="leading-none">{seat.seatNumber}</span>
                                                            </div>
                                                            <div>
                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                                                                        Seat {seat.seatNumber}
                                                                    </span>
                                                                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-300">
                                                                        {seat.category}
                                                                    </span>
                                                                    {seat.isArchivedSeat && (
                                                                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-amber-100 text-amber-700">
                                                                            Archived Seat
                                                                        </span>
                                                                    )}
                                                                    {seat.isCurrentlyOccupiedToday && (
                                                                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
                                                                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> Active Now
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                                    {hasSessions
                                                                        ? `${seat.sessionCount} session${seat.sessionCount > 1 ? 's' : ''} · ${seat.uniqueMembersCount} member${seat.uniqueMembersCount > 1 ? 's' : ''} · ${formatDuration(seat.totalMinutes)} occupied`
                                                                        : `No check-ins on this date (Current status: ${seat.currentStatus})`}
                                                                </p>
                                                            </div>
                                                        </div>

                                                        {hasSessions && (
                                                            <div className="flex items-center gap-2">
                                                                <div className="flex -space-x-2">
                                                                    {seat.sessions.slice(0, 4).map((s, idx) => (
                                                                        s.user?.avatar ? (
                                                                            <img
                                                                                key={idx}
                                                                                src={s.user.avatar}
                                                                                alt={s.user.name}
                                                                                referrerPolicy="no-referrer"
                                                                                className="w-7 h-7 rounded-full object-cover border-2 border-white dark:border-[#14151B]"
                                                                            />
                                                                        ) : (
                                                                            <div
                                                                                key={idx}
                                                                                className="w-7 h-7 rounded-full bg-indigo-100 dark:bg-indigo-500/30 text-indigo-700 dark:text-indigo-200 border-2 border-white dark:border-[#14151B] flex items-center justify-center text-[10px] font-bold"
                                                                            >
                                                                                {s.user?.name?.[0] || 'U'}
                                                                            </div>
                                                                        )
                                                                    ))}
                                                                </div>
                                                                <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                                                                    {isExpanded ? 'Hide' : 'Details'}
                                                                </span>
                                                            </div>
                                                        )}
                                                    </button>

                                                    {/* Sessions List for This Seat */}
                                                    {hasSessions && isExpanded && (
                                                        <div className="border-t border-slate-100 dark:border-white/5 bg-slate-50/50 dark:bg-black/20 p-3 space-y-2">
                                                            {seat.sessions.map((sess, idx) => {
                                                                const badge = getCheckoutBadge(sess);
                                                                return (
                                                                    <div
                                                                        key={sess.sessionId || idx}
                                                                        className="p-3 rounded-xl bg-white dark:bg-[#191A22] border border-slate-200/70 dark:border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                                                    >
                                                                        {/* Member Info */}
                                                                        <div className="flex items-center gap-3 min-w-0">
                                                                            {sess.user?.avatar ? (
                                                                                <img
                                                                                    src={sess.user.avatar}
                                                                                    alt={sess.user.name}
                                                                                    referrerPolicy="no-referrer"
                                                                                    className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-white/10 shrink-0"
                                                                                />
                                                                            ) : (
                                                                                <div className="w-9 h-9 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold text-xs shrink-0">
                                                                                    {sess.user?.name?.[0] || 'U'}
                                                                                </div>
                                                                            )}
                                                                            <div className="min-w-0">
                                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                                                                        {sess.user?.name || 'Unknown'}
                                                                                    </span>
                                                                                    {sess.planName && (
                                                                                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-200/70 dark:border-purple-500/20">
                                                                                            {sess.planName}
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                                                                    {sess.user?.email && (
                                                                                        <span className="inline-flex items-center gap-1 truncate">
                                                                                            <Mail size={11} aria-hidden="true" /> {sess.user.email}
                                                                                        </span>
                                                                                    )}
                                                                                    {sess.user?.phone && (
                                                                                        <span className="inline-flex items-center gap-1">
                                                                                            <Phone size={11} aria-hidden="true" /> {sess.user.phone}
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                            </div>
                                                                        </div>

                                                                        {/* Timing, Shift & Status */}
                                                                        <div className="flex flex-wrap items-center gap-2 sm:justify-end shrink-0">
                                                                            <div className="text-right">
                                                                                <div className="text-xs font-bold text-slate-800 dark:text-slate-100 font-mono">
                                                                                    {formatClock(sess.checkInTime, tz)} → {sess.isOngoing ? 'Now' : formatClock(sess.checkOutTime, tz)}
                                                                                </div>
                                                                                <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center sm:justify-end gap-1.5 mt-0.5">
                                                                                    <span>{formatDuration(sess.durationMinutes)}</span>
                                                                                    <span>·</span>
                                                                                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                                                                                        {sess.accessMode === 'FIXED_SHIFT'
                                                                                            ? (sess.shiftName || sess.shiftCode || 'Fixed Shift')
                                                                                            : 'Daily Quota'}
                                                                                    </span>
                                                                                    {sess.scheduledStart && sess.scheduledEnd && sess.accessMode === 'FIXED_SHIFT' && (
                                                                                        <span className="opacity-75">
                                                                                            ({formatTime12h(new Date(sess.scheduledStart).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }))})
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                            </div>

                                                                            <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border ${badge.classes}`}>
                                                                                {badge.dot ? (
                                                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                                                                ) : (
                                                                                    <CheckCircle2 size={11} aria-hidden="true" />
                                                                                )}
                                                                                {badge.label}
                                                                            </span>
                                                                        </div>
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    /* Chronological Table View (Accessible Responsive Table) */
                                    chronologicalSessions.length === 0 ? (
                                        <div className="bg-white dark:bg-[#14151B] border border-dashed border-slate-200 dark:border-white/10 rounded-3xl p-12 text-center">
                                            <p className="text-sm font-bold text-slate-600 dark:text-slate-300">No check-in sessions recorded for this selection.</p>
                                        </div>
                                    ) : (
                                        <div
                                            tabIndex={0}
                                            role="region"
                                            aria-labelledby={regionLabelId}
                                            className="bg-white dark:bg-[#14151B] border border-slate-200/90 dark:border-white/10 rounded-2xl overflow-auto max-h-[520px] shadow-xs"
                                        >
                                            <table className="min-w-full border-separate border-spacing-0 text-left text-xs">
                                                <caption id={regionLabelId} className="sr-only">
                                                    Seat occupancy log for {formattedSelectedDate}
                                                </caption>
                                                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-[#1B1C24] text-slate-500 dark:text-slate-400 uppercase text-[10px] font-bold tracking-wider">
                                                    <tr>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Seat</th>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Member</th>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Timing</th>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Duration</th>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Mode / Shift</th>
                                                        <th scope="col" className="px-4 py-3 border-b border-slate-200 dark:border-white/10">Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                                                    {chronologicalSessions.map((sess, idx) => {
                                                        const badge = getCheckoutBadge(sess);
                                                        return (
                                                            <tr key={sess.sessionId || idx} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                                                                <th scope="row" className="sticky left-0 bg-white dark:bg-[#14151B] px-4 py-3 font-extrabold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                                                                    {sess.seatNumber}
                                                                    <span className="block text-[10px] font-medium text-slate-400">{sess.category}</span>
                                                                </th>
                                                                <td className="px-4 py-3 whitespace-nowrap">
                                                                    <div className="font-bold text-slate-900 dark:text-white">{sess.user?.name || 'Unknown'}</div>
                                                                    <div className="text-[11px] text-slate-400">{sess.user?.phone || sess.user?.email}</div>
                                                                </td>
                                                                <td className="px-4 py-3 font-mono whitespace-nowrap text-slate-700 dark:text-slate-200">
                                                                    {formatClock(sess.checkInTime, tz)} → {sess.isOngoing ? 'Now' : formatClock(sess.checkOutTime, tz)}
                                                                </td>
                                                                <td className="px-4 py-3 font-bold whitespace-nowrap text-slate-800 dark:text-slate-100">
                                                                    {formatDuration(sess.durationMinutes)}
                                                                </td>
                                                                <td className="px-4 py-3 whitespace-nowrap">
                                                                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                                                                        {sess.accessMode === 'FIXED_SHIFT' ? (sess.shiftName || sess.shiftCode || 'Fixed Shift') : 'Daily Quota'}
                                                                    </span>
                                                                    {sess.planName && <span className="block text-[10px] text-slate-400">{sess.planName}</span>}
                                                                </td>
                                                                <td className="px-4 py-3 whitespace-nowrap">
                                                                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${badge.classes}`}>
                                                                        {badge.label}
                                                                    </span>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                            </table>
                                        </div>
                                    )
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </dialog>
    );
};

export default SeatHistoryModal;
