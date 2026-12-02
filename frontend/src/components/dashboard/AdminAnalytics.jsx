import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    BarChart, Bar, PieChart, Pie, Cell,
    XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
    AreaChart, Area
} from 'recharts';
import {
    TrendingUp, Users, Calendar, Clock, LayoutDashboard,
    ChevronLeft, ChevronRight, DollarSign, Activity
} from 'lucide-react';
import axiosClient from '../../api/axiosClient';
import { toast } from 'react-toastify';
import LoadingSpinner from '../LoadingSpinner';

const PIE_COLORS = ['#10B981', '#F43F5E', '#64748B'];

const formatINR = (val) => `₹${Number(val || 0).toLocaleString('en-IN')}`;

const formatStudyHours = (minutes) => {
    const mins = Math.max(0, Math.round(Number(minutes) || 0));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
};

const AdminAnalytics = ({ libraryId }) => {
    const now = new Date();
    const curMonth = now.getMonth() + 1;
    const curYear = now.getFullYear();

    const [selectedPeriod, setSelectedPeriod] = useState({ month: curMonth, year: curYear });
    const [revenueGranularity, setRevenueGranularity] = useState('daily'); // 'daily' | 'weekly'
    const [stats, setStats] = useState(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    // In-memory cache per (libraryId, year, month) for instant month switching
    const cacheRef = useRef(new Map());

    useEffect(() => {
        if (!libraryId) return;
        let cancelled = false;
        const cacheKey = `${libraryId}-${selectedPeriod.year}-${selectedPeriod.month}`;
        const cached = cacheRef.current.get(cacheKey);

        if (cached) {
            setStats(cached);
            setLoading(false);
            return;
        }

        const fetchAnalytics = async () => {
            if (!stats) setLoading(true);
            else setRefreshing(true);

            try {
                const res = await axiosClient.get(`/library/${libraryId}/statistics`, {
                    params: { month: selectedPeriod.month, year: selectedPeriod.year }
                });
                if (!cancelled) {
                    cacheRef.current.set(cacheKey, res.data);
                    setStats(res.data);
                }
            } catch {
                if (!cancelled) toast.error("Failed to load analytics data");
            } finally {
                if (!cancelled) {
                    setLoading(false);
                    setRefreshing(false);
                }
            }
        };

        fetchAnalytics();
        return () => { cancelled = true; };
    }, [libraryId, selectedPeriod.month, selectedPeriod.year]);

    const isCurrentMonth = selectedPeriod.year === curYear && selectedPeriod.month === curMonth;
    const isFutureMonth =
        selectedPeriod.year > curYear ||
        (selectedPeriod.year === curYear && selectedPeriod.month >= curMonth);

    const handlePrevMonth = () => {
        setSelectedPeriod(prev =>
            prev.month === 1
                ? { month: 12, year: prev.year - 1 }
                : { month: prev.month - 1, year: prev.year }
        );
    };

    const handleNextMonth = () => {
        if (isFutureMonth) return;
        setSelectedPeriod(prev =>
            prev.month === 12
                ? { month: 1, year: prev.year + 1 }
                : { month: prev.month + 1, year: prev.year }
        );
    };

    const handleResetCurrentMonth = () => {
        setSelectedPeriod({ month: curMonth, year: curYear });
    };

    const monthLabel = useMemo(() => {
        return new Date(selectedPeriod.year, selectedPeriod.month - 1, 1).toLocaleDateString('en-US', {
            month: 'long',
            year: 'numeric'
        });
    }, [selectedPeriod.month, selectedPeriod.year]);

    const shortMonthLabel = useMemo(() => {
        return new Date(selectedPeriod.year, selectedPeriod.month - 1, 1).toLocaleDateString('en-US', {
            month: 'short',
            year: 'numeric'
        });
    }, [selectedPeriod.month, selectedPeriod.year]);

    // 1. Month-based Revenue Series (Daily or Weekly)
    const revenueData = useMemo(() => {
        const series = stats?.monthlyRevenueSeries || [];
        if (revenueGranularity === 'daily') {
            return series.map(item => ({
                label: item.day,
                fullDate: item.date,
                revenue: item.revenue || 0
            }));
        }

        // Weekly buckets (Weeks 1-5 of selected month)
        const weeks = [];
        for (let i = 0; i < series.length; i += 7) {
            const slice = series.slice(i, i + 7);
            const weekNum = Math.floor(i / 7) + 1;
            const totalRev = slice.reduce((sum, d) => sum + (d.revenue || 0), 0);
            const startDay = slice[0]?.day;
            const endDay = slice[slice.length - 1]?.day;
            weeks.push({
                label: `W${weekNum} (${startDay}-${endDay})`,
                fullDate: `Week ${weekNum} (${startDay}–${endDay})`,
                revenue: totalRev
            });
        }
        return weeks;
    }, [stats?.monthlyRevenueSeries, revenueGranularity]);

    // 2. Complete (All-Time) Membership Status Distribution
    const membershipDistribution = useMemo(() => {
        const sm = stats?.subscriptionMetrics;
        if (!sm) return [];
        return [
            { name: 'Active', value: sm.activeSubscriptions || 0 },
            { name: 'Expired', value: sm.expiredSubscriptions || 0 },
            { name: 'Cancelled', value: sm.cancelledSubscriptions || 0 }
        ];
    }, [stats?.subscriptionMetrics]);

    const totalMembersAllTime = useMemo(
        () => membershipDistribution.reduce((sum, item) => sum + item.value, 0),
        [membershipDistribution]
    );

    // 3. Month-based Shifts Data
    const shiftData = stats?.monthlyShifts || [];

    // 4. Month-based Daily Attendance Volume
    const attendanceChart = useMemo(() => {
        return (stats?.monthlyAttendanceChart || []).map(item => {
            const [y, m, d] = item.date.split('-').map(Number);
            const fullDate = new Date(y, m - 1, d).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric'
            });
            return {
                ...item,
                day: String(d).padStart(2, '0'),
                fullDate
            };
        });
    }, [stats?.monthlyAttendanceChart]);

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center h-[55vh] gap-4">
                <LoadingSpinner />
                <p className="text-gray-500 font-medium text-sm">Loading analytics...</p>
            </div>
        );
    }

    if (!stats) {
        return <div className="text-center py-20 text-gray-500">No analytics data available.</div>;
    }

    const monthAttendance = stats.attendanceMetrics?.selectedMonth || {};
    const monthFinance = stats.financialMetrics || {};

    return (
        <div className="space-y-6 pb-12">
            {/* ── Month Selector & Month KPI Bar ──────────────────────────── */}
            <div className="bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400">
                            <Calendar size={18} />
                        </div>
                        <div>
                            <h2 className="text-base sm:text-lg font-extrabold text-gray-900 dark:text-white flex items-center gap-2">
                                Monthly Analytics · {monthLabel}
                                {refreshing && (
                                    <span className="inline-block w-3.5 h-3.5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                                )}
                            </h2>
                            <p className="text-xs text-gray-500 dark:text-gray-400">
                                Revenue, shifts & attendance reflect {monthLabel}; Membership distribution shows complete data
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-auto">
                        {!isCurrentMonth && (
                            <button
                                type="button"
                                onClick={handleResetCurrentMonth}
                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/20 transition-colors"
                            >
                                Current Month
                            </button>
                        )}
                        <div className="flex items-center gap-1 bg-gray-100 dark:bg-white/5 p-1 rounded-xl border border-gray-200/70 dark:border-white/10">
                            <button
                                type="button"
                                onClick={handlePrevMonth}
                                aria-label="Previous month"
                                className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-white/10 text-gray-600 dark:text-gray-300 transition-colors"
                            >
                                <ChevronLeft size={16} />
                            </button>
                            <span className="text-xs font-bold px-2.5 min-w-[96px] text-center text-gray-800 dark:text-gray-200">
                                {shortMonthLabel}
                            </span>
                            <button
                                type="button"
                                onClick={handleNextMonth}
                                disabled={isFutureMonth}
                                aria-label="Next month"
                                className="p-1.5 rounded-lg hover:bg-white dark:hover:bg-white/10 text-gray-600 dark:text-gray-300 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                            >
                                <ChevronRight size={16} />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Month-Scoped KPI Summary Row */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                    <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-500/20">
                        <div className="flex items-center justify-between text-[11px] font-bold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider">
                            <span>{shortMonthLabel} Revenue</span>
                            <DollarSign size={14} />
                        </div>
                        <div className="text-xl font-black text-gray-900 dark:text-white mt-1">
                            {formatINR(monthFinance.selectedMonthRevenue)}
                        </div>
                        <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 font-medium">
                            {monthFinance.selectedMonthSubscriptionsCount || 0} plan{(monthFinance.selectedMonthSubscriptionsCount || 0) === 1 ? '' : 's'} started
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/20">
                        <div className="flex items-center justify-between text-[11px] font-bold text-blue-700 dark:text-blue-300 uppercase tracking-wider">
                            <span>Monthly Visitors</span>
                            <Users size={14} />
                        </div>
                        <div className="text-xl font-black text-gray-900 dark:text-white mt-1">
                            {monthAttendance.uniqueVisitors || 0}
                        </div>
                        <div className="text-[11px] text-blue-700/80 dark:text-blue-300/80 font-medium">
                            Unique members visited
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-pink-50/70 dark:bg-pink-500/10 border border-pink-100 dark:border-pink-500/20">
                        <div className="flex items-center justify-between text-[11px] font-bold text-pink-700 dark:text-pink-300 uppercase tracking-wider">
                            <span>Total Check-ins</span>
                            <Activity size={14} />
                        </div>
                        <div className="text-xl font-black text-gray-900 dark:text-white mt-1">
                            {monthAttendance.totalSessions || 0}
                        </div>
                        <div className="text-[11px] text-pink-700/80 dark:text-pink-300/80 font-medium">
                            Across {monthAttendance.activeDays || 0} active day{(monthAttendance.activeDays || 0) === 1 ? '' : 's'}
                        </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-purple-50/70 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20">
                        <div className="flex items-center justify-between text-[11px] font-bold text-purple-700 dark:text-purple-300 uppercase tracking-wider">
                            <span>Study Hours</span>
                            <Clock size={14} />
                        </div>
                        <div className="text-xl font-black text-gray-900 dark:text-white mt-1">
                            {formatStudyHours(monthAttendance.totalMinutesUsed || 0)}
                        </div>
                        <div className="text-[11px] text-purple-700/80 dark:text-purple-300/80 font-medium">
                            Logged in {shortMonthLabel}
                        </div>
                    </div>
                </div>
            </div>

            {/* ── Row 1: Month Revenue Stream & Complete Membership Status ── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Revenue Trend Chart (Month-Scoped) */}
                <div className="bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 p-6 rounded-2xl shadow-xs">
                    <div className="flex items-center justify-between mb-6 gap-2">
                        <div>
                            <div className="flex items-center gap-2">
                                <TrendingUp className="text-emerald-500" size={20} />
                                <h3 className="font-bold text-gray-900 dark:text-white">
                                    Revenue Stream ({shortMonthLabel})
                                </h3>
                            </div>
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                                Total: <strong className="text-gray-800 dark:text-gray-200">{formatINR(monthFinance.selectedMonthRevenue)}</strong>
                            </p>
                        </div>
                        <select
                            aria-label="Revenue chart grouping"
                            value={revenueGranularity}
                            onChange={(e) => setRevenueGranularity(e.target.value)}
                            className="text-xs font-semibold bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-gray-200 cursor-pointer"
                        >
                            <option value="daily">Daily</option>
                            <option value="weekly">Weekly</option>
                        </select>
                    </div>
                    <div className="h-[260px]">
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={revenueData}>
                                <defs>
                                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="5%" stopColor="#10B981" stopOpacity={0.32} />
                                        <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                                    </linearGradient>
                                </defs>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#333" strokeOpacity={0.2} />
                                <XAxis
                                    dataKey="label"
                                    axisLine={false}
                                    tickLine={false}
                                    minTickGap={16}
                                    tick={{ fill: '#888', fontSize: 10 }}
                                />
                                <YAxis
                                    axisLine={false}
                                    tickLine={false}
                                    tickFormatter={(v) => `₹${v}`}
                                    tick={{ fill: '#888', fontSize: 10 }}
                                />
                                <Tooltip
                                    formatter={(value) => [formatINR(value), 'Revenue']}
                                    labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''}
                                    contentStyle={{ backgroundColor: '#18181b', border: '1px solid #333', borderRadius: '12px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.3)' }}
                                    itemStyle={{ color: '#fff' }}
                                    labelStyle={{ color: '#6ee7b7', fontWeight: 700 }}
                                />
                                <Area type="monotone" dataKey="revenue" stroke="#10B981" fillOpacity={1} fill="url(#colorRevenue)" strokeWidth={2.5} />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                {/* Membership Status Distribution (Complete / All-Time Data) */}
                <div className="bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 p-6 rounded-2xl shadow-xs flex flex-col">
                    <div className="flex items-center justify-between mb-6 gap-2">
                        <div className="flex items-center gap-2">
                            <Users className="text-blue-500" size={20} />
                            <h3 className="font-bold text-gray-900 dark:text-white">Membership Status Distribution</h3>
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-200/70 dark:border-blue-500/20">
                            All Time · {totalMembersAllTime}
                        </span>
                    </div>

                    {totalMembersAllTime === 0 ? (
                        <div className="flex-1 flex items-center justify-center py-12 text-sm text-gray-400">
                            No subscriptions recorded yet.
                        </div>
                    ) : (
                        <div className="flex-1 flex flex-col md:flex-row items-center gap-4 sm:gap-8">
                            <div className="h-[220px] w-full md:w-1/2">
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie
                                            data={membershipDistribution}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={58}
                                            outerRadius={86}
                                            paddingAngle={5}
                                            dataKey="value"
                                        >
                                            {membershipDistribution.map((entry, index) => (
                                                <Cell key={`cell-${entry.name}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                                            ))}
                                        </Pie>
                                        <Tooltip
                                            formatter={(value, name) => [`${value} (${Math.round((value / totalMembersAllTime) * 100)}%)`, name]}
                                            contentStyle={{ backgroundColor: '#18181b', border: '1px solid #333', borderRadius: '12px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.3)' }}
                                            itemStyle={{ color: '#fff' }}
                                            labelStyle={{ color: '#fff' }}
                                        />
                                    </PieChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="space-y-3 w-full md:w-1/2">
                                {membershipDistribution.map((entry, index) => {
                                    const pct = totalMembersAllTime > 0 ? Math.round((entry.value / totalMembersAllTime) * 100) : 0;
                                    return (
                                        <div key={entry.name} className="flex items-center justify-between p-3 rounded-xl bg-gray-50/70 dark:bg-white/[0.03] border border-gray-100 dark:border-white/5">
                                            <div className="flex items-center gap-3">
                                                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: PIE_COLORS[index % PIE_COLORS.length] }} />
                                                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{entry.name}</span>
                                            </div>
                                            <div className="text-right">
                                                <span className="font-bold text-gray-900 dark:text-white">{entry.value}</span>
                                                <span className="text-[11px] text-gray-400 ml-1.5">({pct}%)</span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* ── Row 2: Month Shifts & Month Attendance Volume ───────────── */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Shifts Breakdown (Month-Scoped) */}
                <div className="lg:col-span-1 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 p-6 rounded-2xl shadow-xs flex flex-col">
                    <div className="flex items-center justify-between mb-6 gap-2">
                        <div className="flex items-center gap-2">
                            <Clock className="text-orange-500" size={20} />
                            <h3 className="font-bold text-gray-900 dark:text-white">Shifts ({shortMonthLabel})</h3>
                        </div>
                    </div>

                    {shiftData.length === 0 ? (
                        <div className="flex-1 flex items-center justify-center py-16 text-xs text-gray-400 text-center">
                            No shift activity recorded in {monthLabel}.
                        </div>
                    ) : (
                        <>
                            <div className="h-[240px]">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={shiftData}>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#333" strokeOpacity={0.2} />
                                        <XAxis dataKey="shift" hide />
                                        <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: '#888', fontSize: 10 }} />
                                        <Tooltip
                                            formatter={(value, name, item) => [
                                                `${value} unique · ${item?.payload?.visits || 0} check-ins`,
                                                'Visitors'
                                            ]}
                                            contentStyle={{ backgroundColor: '#18181b', border: '1px solid #333', borderRadius: '12px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.3)' }}
                                            itemStyle={{ color: '#fff' }}
                                            labelStyle={{ color: '#fbbf24', fontWeight: 700 }}
                                        />
                                        <Bar dataKey="visitors" fill="#F59E0B" radius={[6, 6, 0, 0]} barSize={28} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-2">
                                {shiftData.map((item) => (
                                    <div key={item.shift} className="text-[11px] flex items-center justify-between text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-white/5 py-1.5 px-2.5 rounded-lg border border-gray-100 dark:border-white/5">
                                        <span className="truncate font-medium">{item.shift}</span>
                                        <span className="font-bold text-amber-600 dark:text-amber-400 ml-1.5">{item.visitors}</span>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </div>

                {/* Daily Occupancy / Attendance Volume (Month-Scoped) */}
                <div className="lg:col-span-2 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 p-6 rounded-2xl shadow-xs">
                    <div className="flex items-center justify-between mb-6 gap-2">
                        <div className="flex items-center gap-2">
                            <LayoutDashboard className="text-pink-500" size={20} />
                            <h3 className="font-bold text-gray-900 dark:text-white">
                                Daily Attendance Volume ({shortMonthLabel})
                            </h3>
                        </div>
                        <span className="text-xs text-gray-500 dark:text-gray-400 font-medium">
                            {monthAttendance.totalSessions || 0} total check-ins
                        </span>
                    </div>
                    <div className="h-[280px]">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={attendanceChart}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#333" strokeOpacity={0.2} />
                                <XAxis
                                    dataKey="day"
                                    axisLine={false}
                                    tickLine={false}
                                    minTickGap={12}
                                    tick={{ fill: '#888', fontSize: 10 }}
                                />
                                <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: '#888', fontSize: 10 }} />
                                <Tooltip
                                    labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''}
                                    formatter={(value, name, item) => [
                                        `${value} visitors · ${item?.payload?.totalCheckins || 0} check-ins`,
                                        'Attendance'
                                    ]}
                                    contentStyle={{ backgroundColor: '#18181b', border: '1px solid #333', borderRadius: '12px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.3)' }}
                                    itemStyle={{ color: '#fff' }}
                                    labelStyle={{ color: '#f472b6', fontWeight: 700 }}
                                />
                                <Bar dataKey="totalSessions" name="Unique Visitors" fill="#EC4899" radius={[4, 4, 0, 0]} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AdminAnalytics;
