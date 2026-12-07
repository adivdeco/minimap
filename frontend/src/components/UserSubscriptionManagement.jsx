import React, { useState, useEffect, useRef, useId } from 'react';
import { useAuth } from '../context/AuthContext';
import { activateSubscriptionOffline, updateSubscriptionAccess, grantGracePeriod, deleteSubscription } from '../api/entry';
import { getLibraryPlans } from '../api/plan';
import axiosClient from '../api/axiosClient';
import { toast } from 'react-toastify';
import {
    Plus, Search, Calendar, DollarSign, Mail, Phone, Clock, User, X,
    Gift, Trash2, Download, AlertCircle, Timer, Edit2
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { formatTime12h, formatTimeRange12h } from '../lib/utils';

// ── Shift Preset Suggestions (prefill only; server always validates) ───────────
const SHIFT_PRESETS = [
    { label: 'Morning  (6:00 AM – 11:00 AM)', code: 'MOR', name: 'Morning Shift', startTime: '06:00', endTime: '11:00', earlyEntryGraceMinutes: 10, allowLateEntry: false },
    { label: 'Afternoon (11:00 AM – 4:00 PM)', code: 'AFT', name: 'Afternoon Shift', startTime: '11:00', endTime: '16:00', earlyEntryGraceMinutes: 10, allowLateEntry: false },
    { label: 'Evening  (4:00 PM – 9:00 PM)',  code: 'EVE', name: 'Evening Shift',   startTime: '16:00', endTime: '21:00', earlyEntryGraceMinutes: 10, allowLateEntry: true },
    { label: 'Night    (9:00 PM – 6:00 AM)',  code: 'NGT', name: 'Night Shift',     startTime: '21:00', endTime: '06:00', earlyEntryGraceMinutes: 15, allowLateEntry: true },
    { label: 'Full Day (6:00 AM – 10:00 PM)', code: 'FUL', name: 'Full Day',       startTime: '06:00', endTime: '22:00', earlyEntryGraceMinutes: 15, allowLateEntry: true },
    { label: 'Custom…', code: 'CUSTOM', name: '', startTime: '', endTime: '', earlyEntryGraceMinutes: 10, allowLateEntry: false }
];

const EMPTY_SHIFT = { code: '', name: '', startTime: '', endTime: '', earlyEntryGraceMinutes: 10, allowLateEntry: false };

const EMPTY_FORM = {
    planId: '',
    pricePaid: '',
    startDate: new Date().toLocaleDateString('en-CA'),
    endDate: '',
    paymentMethod: 'cash',
    accessMode: 'DAILY_QUOTA',
    dailyQuotaMinutes: '',
    shift: { ...EMPTY_SHIFT }
};

const formatQuotaMinutes = (minutes) => {
    const mins = Number(minutes);
    if (!Number.isFinite(mins) || mins <= 0) return '';
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hrs === 0) return `${rem}m`;
    if (rem === 0) return `${hrs}h`;
    return `${hrs}h ${rem}m`;
};

const validateAccessConfig = (formState) => {
    if (formState.accessMode === 'FIXED_SHIFT') {
        const { code, name, startTime, endTime, earlyEntryGraceMinutes } = formState.shift;
        if (!code?.trim() || !name?.trim() || !startTime || !endTime) {
            toast.error("Fixed Shift requires code, name, start time, and end time.");
            return false;
        }
        const timeRe = /^([01]\d|2[0-3]):([0-5]\d)$/;
        if (!timeRe.test(startTime) || !timeRe.test(endTime)) {
            toast.error("Shift times must be in HH:mm (24-hour) format.");
            return false;
        }
        if (earlyEntryGraceMinutes !== '' && Number(earlyEntryGraceMinutes) < 0) {
            toast.error("Early entry grace minutes cannot be negative.");
            return false;
        }
    } else if (formState.dailyQuotaMinutes !== '' && formState.dailyQuotaMinutes !== null && Number(formState.dailyQuotaMinutes) <= 0) {
        toast.error("Daily quota must be greater than 0 minutes.");
        return false;
    }
    return true;
};

const buildAccessPayload = (formState) => {
    const shiftPayload = formState.accessMode === 'FIXED_SHIFT'
        ? {
            code:                   formState.shift.code.trim().toUpperCase(),
            name:                   formState.shift.name.trim(),
            startTime:              formState.shift.startTime,
            endTime:                formState.shift.endTime,
            earlyEntryGraceMinutes: formState.shift.earlyEntryGraceMinutes !== '' && formState.shift.earlyEntryGraceMinutes !== undefined
                ? Number(formState.shift.earlyEntryGraceMinutes)
                : 10,
            allowLateEntry:         !!formState.shift.allowLateEntry
        }
        : null;

    const dailyQuota = formState.accessMode === 'DAILY_QUOTA' && formState.dailyQuotaMinutes
        ? Number(formState.dailyQuotaMinutes)
        : null;

    return {
        accessMode: formState.accessMode,
        shift: shiftPayload,
        dailyQuotaMinutes: dailyQuota
    };
};

// ── Shared Access Mode & Timing Fields ─────────────────────────────────────────
const AccessModeFields = ({
    formState,
    onAccessModeChange,
    onFieldChange,
    onShiftChange,
    onPresetSelect,
    quotaHint = "Leave blank to use plan's hoursPerDay setting."
}) => {
    const uid = useId();
    const quotaId = `${uid}-quota`;
    const quotaHintId = `${uid}-quota-hint`;
    const presetId = `${uid}-preset`;
    const codeId = `${uid}-code`;
    const nameId = `${uid}-name`;
    const startId = `${uid}-start`;
    const endId = `${uid}-end`;
    const graceId = `${uid}-grace`;
    const lateId = `${uid}-late`;

    const matchedPreset = SHIFT_PRESETS.find(
        p => p.code !== 'CUSTOM' &&
            p.code === formState.shift.code?.toUpperCase() &&
            p.startTime === formState.shift.startTime &&
            p.endTime === formState.shift.endTime
    );
    const hasAnyShiftInput = !!(formState.shift.code || formState.shift.name || formState.shift.startTime || formState.shift.endTime);
    const presetValue = matchedPreset ? matchedPreset.code : (hasAnyShiftInput ? 'CUSTOM' : '');

    return (
        <>
            {/* Access Mode */}
            <fieldset>
                <legend className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">
                    Access Mode *
                </legend>
                <div className="grid grid-cols-2 gap-3">
                    {[
                        { value: 'DAILY_QUOTA', label: 'Daily Quota', desc: 'Time budget per day', icon: <Timer size={16} aria-hidden="true" /> },
                        { value: 'FIXED_SHIFT', label: 'Fixed Shift', desc: 'Specific time window', icon: <Clock size={16} aria-hidden="true" /> }
                    ].map(opt => {
                        const radioId = `${uid}-mode-${opt.value}`;
                        const isSelected = formState.accessMode === opt.value;
                        return (
                            <label
                                key={opt.value}
                                htmlFor={radioId}
                                className={`flex items-center gap-2 px-4 py-3 rounded-xl border-2 text-sm font-semibold transition-all text-left cursor-pointer focus-within:ring-2 focus-within:ring-blue-500 ${isSelected
                                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                    : 'border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-400 hover:border-gray-300 dark:hover:border-white/20'
                                }`}
                            >
                                <input
                                    id={radioId}
                                    type="radio"
                                    name={`${uid}-accessMode`}
                                    value={opt.value}
                                    checked={isSelected}
                                    onChange={() => onAccessModeChange(opt.value)}
                                    className="sr-only"
                                />
                                {opt.icon}
                                <div>
                                    <div>{opt.label}</div>
                                    <div className="text-[10px] font-normal opacity-70">{opt.desc}</div>
                                </div>
                            </label>
                        );
                    })}
                </div>
            </fieldset>

            {/* Daily Quota (shown for DAILY_QUOTA) */}
            {formState.accessMode === 'DAILY_QUOTA' && (
                <div>
                    <label htmlFor={quotaId} className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">
                        Daily Quota (minutes)
                    </label>
                    <div className="relative">
                        <Timer className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} aria-hidden="true" />
                        <input
                            id={quotaId}
                            type="number"
                            name="dailyQuotaMinutes"
                            value={formState.dailyQuotaMinutes}
                            onChange={onFieldChange}
                            placeholder="e.g. 300 (= 5 hours)"
                            min="1"
                            aria-describedby={quotaHintId}
                            className="w-full pl-9 pr-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white"
                        />
                    </div>
                    <p id={quotaHintId} className="text-[11px] text-gray-400 mt-1">
                        {quotaHint}
                        {formState.dailyQuotaMinutes && Number(formState.dailyQuotaMinutes) > 0 && (
                            <span className="ml-1 font-semibold text-blue-600 dark:text-blue-400">
                                ({formatQuotaMinutes(formState.dailyQuotaMinutes)}/day)
                            </span>
                        )}
                    </p>
                </div>
            )}

            {/* Fixed Shift Configuration */}
            {formState.accessMode === 'FIXED_SHIFT' && (
                <div className="space-y-4 p-4 bg-indigo-50 dark:bg-indigo-500/10 rounded-2xl border border-indigo-100 dark:border-indigo-500/20">
                    <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-300 font-bold text-sm">
                        <Clock size={16} aria-hidden="true" /> Shift Configuration
                    </div>

                    {/* Preset Picker */}
                    <div>
                        <label htmlFor={presetId} className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">
                            Quick Preset
                        </label>
                        <select
                            id={presetId}
                            value={presetValue}
                            onChange={onPresetSelect}
                            className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm text-gray-900 dark:text-white appearance-none"
                        >
                            <option value="">-- Choose a preset or fill manually --</option>
                            {SHIFT_PRESETS.map(p => (
                                <option key={p.code} value={p.code}>{p.label}</option>
                            ))}
                        </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={codeId} className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Shift Code *</label>
                            <input
                                id={codeId}
                                type="text"
                                name="code"
                                value={formState.shift.code}
                                onChange={onShiftChange}
                                placeholder="EVE"
                                maxLength={10}
                                className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm uppercase text-gray-900 dark:text-white"
                                required
                            />
                        </div>
                        <div>
                            <label htmlFor={nameId} className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Shift Name *</label>
                            <input
                                id={nameId}
                                type="text"
                                name="name"
                                value={formState.shift.name}
                                onChange={onShiftChange}
                                placeholder="Evening Shift"
                                className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm text-gray-900 dark:text-white"
                                required
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={startId} className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                Start Time * {formState.shift.startTime && (
                                    <span className="text-purple-600 dark:text-purple-400 font-bold ml-1">
                                        ({formatTime12h(formState.shift.startTime)})
                                    </span>
                                )}
                            </label>
                            <input
                                id={startId}
                                type="time"
                                name="startTime"
                                value={formState.shift.startTime}
                                onChange={onShiftChange}
                                className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm text-gray-900 dark:text-white"
                                required
                            />
                        </div>
                        <div>
                            <label htmlFor={endId} className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">
                                End Time * {formState.shift.endTime && (
                                    <span className="text-purple-600 dark:text-purple-400 font-bold ml-1">
                                        ({formatTime12h(formState.shift.endTime)})
                                    </span>
                                )}
                            </label>
                            <input
                                id={endId}
                                type="time"
                                name="endTime"
                                value={formState.shift.endTime}
                                onChange={onShiftChange}
                                className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm text-gray-900 dark:text-white"
                                required
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={graceId} className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1">Early Entry Grace (min)</label>
                            <input
                                id={graceId}
                                type="number"
                                name="earlyEntryGraceMinutes"
                                value={formState.shift.earlyEntryGraceMinutes}
                                onChange={onShiftChange}
                                min="0"
                                className="w-full px-3 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl text-sm text-gray-900 dark:text-white"
                            />
                        </div>
                        <div className="flex flex-col justify-end pb-1">
                            <label htmlFor={lateId} className="flex items-center gap-2 cursor-pointer">
                                <input
                                    id={lateId}
                                    type="checkbox"
                                    name="allowLateEntry"
                                    checked={!!formState.shift.allowLateEntry}
                                    onChange={onShiftChange}
                                    className="w-4 h-4 rounded accent-indigo-600"
                                />
                                <span className="text-xs font-semibold text-gray-600 dark:text-gray-400">Allow Late Entry</span>
                            </label>
                            <p className="text-[10px] text-gray-400 mt-1">Student may enter after shift starts</p>
                        </div>
                    </div>

                    <p className="text-[11px] text-indigo-600 dark:text-indigo-400">
                        Student will be admitted from <strong>{formState.shift.startTime ? `${formatTime12h(formState.shift.startTime)} (minus ${formState.shift.earlyEntryGraceMinutes || 0}m grace)` : '—'}</strong> until <strong>{formState.shift.endTime ? formatTime12h(formState.shift.endTime) : '—'}</strong>. Scheduled exit = shift end time.
                    </p>
                </div>
            )}
        </>
    );
};

// ── Helper: display shift badge ────────────────────────────────────────────────
const ShiftBadge = ({ shift }) => {
    if (!shift) return null;
    return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold uppercase tracking-wider border border-indigo-200 dark:border-indigo-500/30">
            <Clock size={10} />
            {shift.name} · {formatTimeRange12h(shift.startTime, shift.endTime)}
        </span>
    );
};

const UserSubscriptionManagement = ({ libraryId }) => {
    const { user: currentUser } = useAuth();

    const [users, setUsers] = useState([]);
    const [plans, setPlans] = useState([]);
    const [loading, setLoading] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');

    // Modal & Form State
    const [showModal, setShowModal] = useState(false);
    const [selectedUser, setSelectedUser] = useState(null);
    const [activatingId, setActivatingId] = useState(null);
    const [deletingId, setDeletingId] = useState(null);
    const [subscriptionForm, setSubscriptionForm] = useState({ ...EMPTY_FORM });

    // Grace Period Modal State
    const [showGraceModal, setShowGraceModal] = useState(false);
    const [graceDays, setGraceDays] = useState(3);
    const [grantingGraceId, setGrantingGraceId] = useState(null);

    // Edit Access Mode & Timing Dialog State
    const editDialogRef = useRef(null);
    const editDialogTitleId = useId();
    const [editingUser, setEditingUser] = useState(null);
    const [savingAccessId, setSavingAccessId] = useState(null);
    const [editAccessForm, setEditAccessForm] = useState({
        accessMode: 'DAILY_QUOTA',
        dailyQuotaMinutes: '',
        shift: { ...EMPTY_SHIFT }
    });

    const canManageSubscriptions = currentUser?.role === 'admin' || currentUser?.role === 'co-admin' || currentUser?.role === 'library_owner';

    useEffect(() => {
        if (editingUser && editDialogRef.current && !editDialogRef.current.open) {
            editDialogRef.current.showModal();
        }
    }, [editingUser]);

    useEffect(() => {
        if (libraryId && canManageSubscriptions) {
            fetchLibraryUsers();
            fetchPlans();
        }
    }, [libraryId, canManageSubscriptions]);

    // Auto-fill price and end date when a plan is selected
    useEffect(() => {
        if (subscriptionForm.planId && plans.length > 0) {
            const selectedPlan = plans.find(p => p._id === subscriptionForm.planId);
            if (selectedPlan) {
                const start = subscriptionForm.startDate ? new Date(subscriptionForm.startDate) : new Date();
                const end = new Date(start);
                end.setDate(end.getDate() + (selectedPlan.durationInDays || 0));

                setSubscriptionForm(prev => ({
                    ...prev,
                    pricePaid: selectedPlan.price,
                    endDate: end.toLocaleDateString('en-CA'),
                    dailyQuotaMinutes: selectedPlan.hoursPerDay ? selectedPlan.hoursPerDay * 60 : prev.dailyQuotaMinutes
                }));
            }
        }
    }, [subscriptionForm.planId, plans, subscriptionForm.startDate]);

    const fetchLibraryUsers = async () => {
        try {
            setLoading(true);
            const response = await axiosClient.get(`/library/${libraryId}/users`);
            const rawUsers = response.data?.users || (Array.isArray(response.data) ? response.data : []);

            const mappedUsers = rawUsers.map(u => {
                if (u._id && u.name) return u;
                return {
                    _id: u.userId,
                    name: u.userName,
                    email: u.email,
                    phone: u.phone,
                    studentDetails: { currentSubscription: u.subscription },
                    ...u
                };
            });
            setUsers(mappedUsers);
        } catch (error) {
            try {
                const allUsersResponse = await axiosClient.get('/auth/users').catch(() => null);
                if (allUsersResponse) {
                    const fallbackList = allUsersResponse.data?.users || (Array.isArray(allUsersResponse.data) ? allUsersResponse.data : []);
                    setUsers(fallbackList);
                } else {
                    setUsers([]);
                }
            } catch {
                toast.error("Failed to load users");
                setUsers([]);
            }
        } finally {
            setLoading(false);
        }
    };

    const fetchPlans = async () => {
        try {
            const response = await getLibraryPlans(libraryId);
            setPlans(response);
        } catch {
            toast.error("Failed to load plans");
        }
    };

    const openActivationModal = (user) => {
        const currentSub = user?.studentDetails?.currentSubscription;
        setSelectedUser(user);
        setSubscriptionForm({
            ...EMPTY_FORM,
            accessMode: currentSub?.accessMode || EMPTY_FORM.accessMode,
            dailyQuotaMinutes: currentSub?.dailyQuotaMinutes ? String(currentSub.dailyQuotaMinutes) : '',
            shift: currentSub?.shift ? {
                code:                   currentSub.shift.code || '',
                name:                   currentSub.shift.name || '',
                startTime:              currentSub.shift.startTime || '',
                endTime:                currentSub.shift.endTime || '',
                earlyEntryGraceMinutes: currentSub.shift.earlyEntryGraceMinutes ?? 10,
                allowLateEntry:         !!currentSub.shift.allowLateEntry
            } : { ...EMPTY_SHIFT }
        });
        setShowModal(true);
    };

    // ── Form field helpers ──────────────────────────────────────────────────────
    const createFormHandlers = (setter) => ({
        handleFieldChange: (e) => {
            const { name, value, type, checked } = e.target;
            setter(prev => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
        },
        handleShiftChange: (e) => {
            const { name, value, type, checked } = e.target;
            setter(prev => ({
                ...prev,
                shift: { ...prev.shift, [name]: type === 'checkbox' ? checked : value }
            }));
        },
        handlePresetSelect: (e) => {
            const preset = SHIFT_PRESETS.find(p => p.code === e.target.value) || SHIFT_PRESETS[SHIFT_PRESETS.length - 1];
            setter(prev => ({
                ...prev,
                shift: {
                    code:                   preset.code === 'CUSTOM' ? '' : preset.code,
                    name:                   preset.name,
                    startTime:              preset.startTime,
                    endTime:                preset.endTime,
                    earlyEntryGraceMinutes: preset.earlyEntryGraceMinutes,
                    allowLateEntry:         preset.allowLateEntry
                }
            }));
        },
        handleAccessModeChange: (mode) => {
            setter(prev => ({ ...prev, accessMode: mode }));
        }
    });

    const activationHandlers = createFormHandlers(setSubscriptionForm);
    const editAccessHandlers = createFormHandlers(setEditAccessForm);

    const openEditAccessModal = (user) => {
        const currentSub = user.studentDetails?.currentSubscription;
        if (!currentSub?.subscriptionId) {
            return toast.error("User does not have a subscription to update.");
        }
        setEditAccessForm({
            accessMode: currentSub.accessMode || 'DAILY_QUOTA',
            dailyQuotaMinutes: currentSub.dailyQuotaMinutes ? String(currentSub.dailyQuotaMinutes) : '',
            shift: currentSub.shift ? {
                code:                   currentSub.shift.code || '',
                name:                   currentSub.shift.name || '',
                startTime:              currentSub.shift.startTime || '',
                endTime:                currentSub.shift.endTime || '',
                earlyEntryGraceMinutes: currentSub.shift.earlyEntryGraceMinutes ?? 10,
                allowLateEntry:         !!currentSub.shift.allowLateEntry
            } : { ...EMPTY_SHIFT }
        });
        setEditingUser(user);
    };

    const closeEditAccessModal = () => {
        if (editDialogRef.current?.open) {
            editDialogRef.current.close();
        }
        setEditingUser(null);
    };

    const handleDialogClose = () => {
        if (editDialogRef.current) {
            editDialogRef.current.returnValue = '';
        }
        setEditingUser(null);
    };

    // ── Validation ──────────────────────────────────────────────────────────────
    const validateForm = () => {
        if (!subscriptionForm.planId) { toast.error("Please select a plan"); return false; }
        if (subscriptionForm.pricePaid === '' && subscriptionForm.pricePaid !== 0) { toast.error("Please enter price paid"); return false; }
        return validateAccessConfig(subscriptionForm);
    };

    const handleActivateSubscription = async (e) => {
        e.preventDefault();
        if (!validateForm()) return;

        try {
            setActivatingId(selectedUser._id);
            const { accessMode, shift: shiftPayload, dailyQuotaMinutes: dailyQuota } = buildAccessPayload(subscriptionForm);

            const response = await activateSubscriptionOffline(
                selectedUser._id,
                libraryId,
                subscriptionForm.planId,
                parseFloat(subscriptionForm.pricePaid),
                subscriptionForm.startDate,
                subscriptionForm.endDate,
                accessMode,
                shiftPayload,
                dailyQuota
            );

            if (response.success) {
                toast.success(`Subscription activated for ${selectedUser.name}`);
                setShowModal(false);
                fetchLibraryUsers();
            } else {
                toast.error(response.msg || "Failed to activate subscription");
            }
        } catch (error) {
            toast.error(error.response?.data?.msg || "Failed to activate subscription");
        } finally {
            setActivatingId(null);
        }
    };

    const handleUpdateSubscriptionAccess = async (e) => {
        e.preventDefault();
        if (!editingUser) return;
        if (!validateAccessConfig(editAccessForm)) return;

        const subId = editingUser.studentDetails?.currentSubscription?.subscriptionId;
        if (!subId) {
            toast.error("Subscription ID is missing.");
            return;
        }

        try {
            setSavingAccessId(editingUser._id);
            const payload = buildAccessPayload(editAccessForm);
            const response = await updateSubscriptionAccess(libraryId, subId, payload);

            if (response.success) {
                toast.success(`Updated timing & access mode for ${editingUser.name}`);
                closeEditAccessModal();
                fetchLibraryUsers();
            } else {
                toast.error(response.msg || "Failed to update subscription timing");
            }
        } catch (error) {
            toast.error(error.response?.data?.msg || "Failed to update subscription timing");
        } finally {
            setSavingAccessId(null);
        }
    };

    const openGraceModal = (user) => {
        if (!user.studentDetails?.currentSubscription?.subscriptionId) {
            return toast.error("User does not have a previous subscription to extend.");
        }
        setSelectedUser(user);
        const currentSub = user.studentDetails?.currentSubscription;
        setGraceDays(currentSub?.gracePeriodAllowed ? currentSub.graceDaysAllowed : 3);
        setShowGraceModal(true);
    };

    const handleGrantGracePeriod = async (e) => {
        e.preventDefault();
        if (!graceDays || graceDays <= 0) return toast.error("Please enter a valid number of days");

        try {
            setGrantingGraceId(selectedUser._id);
            const subId = selectedUser.studentDetails.currentSubscription.subscriptionId;
            const response = await grantGracePeriod(libraryId, subId, graceDays);

            if (response.success) {
                toast.success(`Granted ${graceDays} grace days to ${selectedUser.name}`);
                setShowGraceModal(false);
                fetchLibraryUsers();
            } else {
                toast.error(response.msg || "Failed to grant grace period");
            }
        } catch (error) {
            toast.error(error.response?.data?.msg || "Failed to grant grace period");
        } finally {
            setGrantingGraceId(null);
        }
    };

    const handleDeleteSubscription = async (userId, subscriptionId, userName) => {
        if (!window.confirm(`Are you sure you want to cancel ${userName}'s active subscription? This action cannot be undone.`)) return;

        try {
            setDeletingId(userId);
            const response = await deleteSubscription(libraryId, subscriptionId);
            if (response.success) {
                toast.success(response.msg || "Subscription canceled successfully");
                fetchLibraryUsers();
            } else {
                toast.error(response.msg || "Failed to cancel subscription");
            }
        } catch (error) {
            toast.error(error.response?.data?.msg || "Failed to cancel subscription");
        } finally {
            setDeletingId(null);
        }
    };

    const filteredUsers = users.filter(user =>
        user.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        user.email?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        user.phone?.includes(searchTerm)
    );

    const handleExportCSV = () => {
        if (filteredUsers.length === 0) return toast.error("No data to export");

        const headers = ["Name", "Email", "Phone", "Plan", "Access Mode", "Shift", "Status", "Expiry Date", "Price Paid"];
        const rows = filteredUsers.map(user => {
            const sub = user.studentDetails?.currentSubscription;
            return [
                user.name,
                user.email,
                user.phone || 'N/A',
                sub?.planName || 'N/A',
                sub?.accessMode || 'N/A',
                sub?.shift ? `${sub.shift.name} (${formatTimeRange12h(sub.shift.startTime, sub.shift.endTime)})` : 'N/A',
                sub?.status || 'No Plan',
                sub?.expiryDate ? new Date(sub.expiryDate).toLocaleDateString() : 'N/A',
                sub?.pricePaid || 0
            ];
        });

        const csvContent = [
            headers.join(","),
            ...rows.map(row => row.map(cell => `"${cell}"`).join(","))
        ].join("\n");

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", `library_members_${libraryId}_${new Date().toLocaleDateString('en-CA')}.csv`);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        toast.success("Members list exported to CSV");
    };

    if (!canManageSubscriptions) {
        return (
            <div className="p-6 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 rounded-2xl text-center">
                <p className="text-red-700 dark:text-red-400 font-medium">You don't have permission to manage subscriptions.</p>
            </div>
        );
    }

    // ── Render ──────────────────────────────────────────────────────────────────
    return (
        <div className="w-full">
            {/* Header */}
            <div className="mb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
                <div>
                    <h2 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2 tracking-tight">
                        <User size={24} className="text-blue-600 dark:text-blue-400" />
                        Manual Subscription Setup
                    </h2>
                    <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Activate plans for members paying offline or in cash.</p>
                </div>

                <div className="flex items-center gap-3 w-full md:w-fit">
                    <button
                        onClick={handleExportCSV}
                        className="flex items-center gap-2 px-4 py-2.5 bg-gray-100 dark:bg-white/10 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-200 dark:hover:bg-white/20 transition-all text-sm font-bold shadow-sm"
                        title="Export filtered list to CSV"
                    >
                        <Download size={18} />
                        <span className="hidden sm:inline">Export CSV</span>
                    </button>
                    <div className="relative w-full md:w-80">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
                        <input
                            type="text"
                            placeholder="Search members..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm transition-all"
                        />
                    </div>
                </div>
            </div>

            {/* Table */}
            <div className="bg-white dark:bg-[#0F0F12] rounded-2xl shadow-sm border border-gray-200 dark:border-white/10 overflow-hidden">
                {loading ? (
                    <div className="p-12 flex flex-col items-center justify-center text-gray-500">
                        <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4"></div>
                        <p className="font-medium">Loading members...</p>
                    </div>
                ) : filteredUsers.length === 0 ? (
                    <div className="p-12 text-center">
                        <User className="mx-auto h-12 w-12 text-gray-300 dark:text-gray-600 mb-3" />
                        <p className="text-gray-500 dark:text-gray-400 font-medium">No members found matching your search.</p>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
                            <thead className="bg-gray-50 dark:bg-white/5">
                                <tr>
                                    <th className="px-6 py-4 text-left text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Member</th>
                                    <th className="px-6 py-4 text-left text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Contact</th>
                                    <th className="px-6 py-4 text-left text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Status / Shift</th>
                                    <th className="px-6 py-4 text-right text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wider">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
                                {filteredUsers.map((user) => {
                                    const subscription = user.studentDetails?.currentSubscription;
                                    const isActive = subscription?.status === 'active' && new Date(subscription.expiryDate) > new Date();

                                    let isInGracePeriod = false;
                                    let graceEndDate = null;
                                    let isGracePeriodExpired = false;

                                    if (!isActive && subscription?.gracePeriodAllowed) {
                                        const graceStart = new Date(subscription.graceStartDate || new Date());
                                        graceEndDate = new Date(graceStart.getTime() + (subscription.graceDaysAllowed || 0) * 24 * 60 * 60 * 1000);
                                        if (new Date() <= graceEndDate) isInGracePeriod = true;
                                        else isGracePeriodExpired = true;
                                    }

                                    const daysUntilExpiry = isActive ? Math.ceil((new Date(subscription.expiryDate) - new Date()) / (1000 * 60 * 60 * 24)) : null;
                                    const isExpiringSoon = isActive && daysUntilExpiry !== null && daysUntilExpiry <= 3;

                                    return (
                                        <tr key={user._id} className={`hover:bg-gray-50 dark:hover:bg-white/5 transition-colors ${isExpiringSoon ? 'bg-orange-50/30 dark:bg-orange-500/5' : ''}`}>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <div className="text-sm font-bold text-gray-900 dark:text-white">{user.name}</div>
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                <div className="flex flex-col gap-1">
                                                    <span className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400"><Mail size={14} />{user.email}</span>
                                                    {user.phone && <span className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400"><Phone size={14} />{user.phone}</span>}
                                                </div>
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap">
                                                {isActive ? (
                                                    <div className="flex flex-col gap-1.5">
                                                        <span className={`px-2.5 py-1 ${isExpiringSoon ? 'bg-orange-100 dark:bg-orange-500/20 text-orange-700 dark:text-orange-400 border-orange-200 dark:border-orange-500/30' : 'bg-green-100 dark:bg-green-500/10 text-green-700 dark:text-green-400 border-green-200 dark:border-green-500/20'} text-[10px] font-bold uppercase tracking-wider rounded-md flex items-center gap-1.5 w-fit border`}>
                                                            {isExpiringSoon ? <AlertCircle size={12} /> : <Clock size={12} />}
                                                            {isExpiringSoon ? 'Expiring Soon' : 'Active'}
                                                        </span>
                                                        <span className={`text-[11px] ${isExpiringSoon ? 'text-orange-600 dark:text-orange-400 font-bold' : 'text-gray-500'}`}>Exp: {new Date(subscription.expiryDate).toLocaleDateString()}</span>
                                                        {subscription?.shift && <ShiftBadge shift={subscription.shift} />}
                                                        {subscription?.accessMode === 'DAILY_QUOTA' && subscription?.dailyQuotaMinutes && (
                                                            <span className="text-[10px] text-blue-600 dark:text-blue-400 flex items-center gap-1 font-medium">
                                                                <Timer size={10} /> {formatQuotaMinutes(subscription.dailyQuotaMinutes)} quota/day
                                                            </span>
                                                        )}
                                                        {subscription?.graceDaysUsed > 0 && (
                                                            <span className="text-[10px] font-medium text-purple-600 dark:text-purple-400 flex items-center gap-1">
                                                                <Gift size={10} /> Used {subscription.graceDaysUsed} Grace Days
                                                            </span>
                                                        )}
                                                    </div>
                                                ) : isInGracePeriod ? (
                                                    <div className="flex flex-col gap-1">
                                                        <span className="px-2.5 py-1 bg-purple-100 dark:bg-purple-500/10 text-purple-700 dark:text-purple-400 text-[10px] font-bold uppercase tracking-wider rounded-md flex items-center gap-1.5 w-fit border border-purple-200 dark:border-purple-500/20">
                                                            <Gift size={12} /> Grace Period
                                                        </span>
                                                        <span className="text-[11px] text-gray-500">Ends: {graceEndDate.toLocaleDateString()}</span>
                                                        <span className="text-[10px] text-purple-500 font-medium">{subscription.graceDaysAllowed} Extended Days</span>
                                                        {subscription?.shift && <ShiftBadge shift={subscription.shift} />}
                                                        {subscription?.accessMode === 'DAILY_QUOTA' && subscription?.dailyQuotaMinutes && (
                                                            <span className="text-[10px] text-blue-600 dark:text-blue-400 flex items-center gap-1 font-medium">
                                                                <Timer size={10} /> {formatQuotaMinutes(subscription.dailyQuotaMinutes)} quota/day
                                                            </span>
                                                        )}
                                                    </div>
                                                ) : isGracePeriodExpired ? (
                                                    <div className="flex flex-col gap-1">
                                                        <span className="px-2.5 py-1 bg-red-100 dark:bg-red-500/10 text-red-700 dark:text-red-400 text-[10px] font-bold uppercase tracking-wider rounded-md flex items-center gap-1.5 w-fit border border-red-200 dark:border-red-500/20">
                                                            Grace Expired
                                                        </span>
                                                        <span className="text-[11px] text-gray-500">Ended: {graceEndDate.toLocaleDateString()}</span>
                                                    </div>
                                                ) : (
                                                    <span className="px-2.5 py-1 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 text-[10px] font-bold uppercase tracking-wider rounded-md border border-gray-200 dark:border-gray-700">
                                                        No Active Plan
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-6 py-4 whitespace-nowrap text-right">
                                                {!isActive ? (
                                                    <div className="flex items-center justify-end gap-2">
                                                        {subscription?.subscriptionId && subscription?.status !== 'cancelled' && (
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditAccessModal(user)}
                                                                disabled={savingAccessId === user._id || grantingGraceId === user._id || activatingId === user._id || deletingId === user._id}
                                                                title="Edit Access Mode & Timing"
                                                                aria-label={`Edit Access Mode and Timing for ${user.name}`}
                                                                className="inline-flex items-center justify-center p-2 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 rounded-xl hover:bg-indigo-100 dark:hover:bg-indigo-500/20 disabled:opacity-50 transition-colors shadow-sm"
                                                            >
                                                                <Edit2 size={16} />
                                                            </button>
                                                        )}
                                                        {subscription?.subscriptionId && (
                                                            <button
                                                                type="button"
                                                                onClick={() => openGraceModal(user)}
                                                                disabled={grantingGraceId === user._id || activatingId === user._id || deletingId === user._id}
                                                                title={subscription?.gracePeriodAllowed ? "Update Grace Period" : "Grant Grace Period"}
                                                                aria-label={subscription?.gracePeriodAllowed ? `Update Grace Period for ${user.name}` : `Grant Grace Period for ${user.name}`}
                                                                className="inline-flex items-center justify-center p-2 bg-purple-100 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 rounded-xl hover:bg-purple-200 dark:hover:bg-purple-800/50 disabled:opacity-50 transition-colors shadow-sm"
                                                            >
                                                                <Gift size={16} />
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => openActivationModal(user)}
                                                            disabled={activatingId === user._id || grantingGraceId === user._id || deletingId === user._id}
                                                            className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors shadow-sm"
                                                        >
                                                            <Plus size={14} /> {activatingId === user._id ? 'Processing...' : 'Assign Plan'}
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="flex items-center justify-end gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => openEditAccessModal(user)}
                                                            disabled={savingAccessId === user._id || deletingId === user._id || activatingId === user._id}
                                                            className="inline-flex items-center gap-1.5 px-3 py-2 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-xs font-bold rounded-xl hover:bg-indigo-100 dark:hover:bg-indigo-500/20 border border-indigo-200/80 dark:border-indigo-500/20 disabled:opacity-50 transition-colors shadow-sm"
                                                        >
                                                            <Edit2 size={14} aria-hidden="true" /> Edit Timing
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => openActivationModal(user)}
                                                            disabled={activatingId === user._id || savingAccessId === user._id || deletingId === user._id}
                                                            className="inline-flex items-center gap-1.5 px-3 py-2 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors shadow-sm"
                                                            title="Replace active or demo plan with a ledger plan"
                                                        >
                                                            <Plus size={14} aria-hidden="true" /> {activatingId === user._id ? 'Processing...' : 'Update Plan'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteSubscription(user._id, subscription.subscriptionId, user.name)}
                                                            disabled={deletingId === user._id || savingAccessId === user._id || activatingId === user._id}
                                                            title="Cancel Subscription"
                                                            aria-label={`Cancel Subscription for ${user.name}`}
                                                            className="inline-flex items-center justify-center p-2 bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 rounded-xl hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-50 transition-colors shadow-sm"
                                                        >
                                                            <Trash2 size={16} />
                                                        </button>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* ── Activation Modal ─────────────────────────────────────────────── */}
            <AnimatePresence>
                {showModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto">
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="bg-white dark:bg-[#18181b] rounded-3xl shadow-2xl max-w-lg w-full border border-gray-200 dark:border-white/10 overflow-hidden my-4"
                        >
                            <div className="bg-gray-50 dark:bg-white/5 p-6 border-b border-gray-100 dark:border-white/5 relative">
                                <button type="button" onClick={() => setShowModal(false)} className="absolute top-6 right-6 text-gray-400 hover:text-gray-600 dark:hover:text-white transition-colors">
                                    <X size={20} />
                                </button>
                                {(() => {
                                    const activeSub = selectedUser?.studentDetails?.currentSubscription;
                                    const hasActiveSub = activeSub?.status === 'active' && new Date(activeSub.expiryDate) > new Date();
                                    return (
                                        <>
                                            <h3 className="text-xl font-bold text-gray-900 dark:text-white">
                                                {hasActiveSub ? 'Update / Replace Plan' : 'Activate Plan'}
                                            </h3>
                                            <p className="text-sm text-gray-500 mt-1">
                                                {hasActiveSub ? 'Updating subscription for ' : 'Assigning subscription to '}
                                                <strong className="text-gray-800 dark:text-gray-200">{selectedUser?.name}</strong>
                                            </p>
                                            {hasActiveSub && (
                                                <div className="mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
                                                    <AlertCircle size={15} className="shrink-0 mt-0.5" />
                                                    <span>
                                                        Current active plan (<strong>{activeSub.planName || 'Active Plan'}</strong>, expires {new Date(activeSub.expiryDate).toLocaleDateString()}) will be replaced with the new plan &amp; ledger dates.
                                                    </span>
                                                </div>
                                            )}
                                        </>
                                    );
                                })()}
                            </div>

                            <form onSubmit={handleActivateSubscription} className="p-6 space-y-5">
                                {/* Plan Selection */}
                                <div>
                                    <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">Select Plan *</label>
                                    <select
                                        name="planId"
                                        value={subscriptionForm.planId}
                                        onChange={activationHandlers.handleFieldChange}
                                        className="w-full px-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white appearance-none cursor-pointer"
                                        required
                                    >
                                        <option value="">-- Choose a package --</option>
                                        {plans.map(plan => (
                                            <option key={plan._id} value={plan._id}>
                                                {plan.name} - ₹{plan.price} ({plan.durationInDays} days)
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <AccessModeFields
                                    formState={subscriptionForm}
                                    onAccessModeChange={activationHandlers.handleAccessModeChange}
                                    onFieldChange={activationHandlers.handleFieldChange}
                                    onShiftChange={activationHandlers.handleShiftChange}
                                    onPresetSelect={activationHandlers.handlePresetSelect}
                                />

                                {/* Price & Dates */}
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">Price Paid *</label>
                                        <div className="relative">
                                            <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                                            <input
                                                type="number"
                                                name="pricePaid"
                                                value={subscriptionForm.pricePaid}
                                                onChange={activationHandlers.handleFieldChange}
                                                placeholder="0.00"
                                                step="0.01"
                                                min="0"
                                                className="w-full pl-9 pr-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white"
                                                required
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">Start Date</label>
                                        <div className="relative">
                                            <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                                            <input
                                                type="date"
                                                name="startDate"
                                                value={subscriptionForm.startDate}
                                                onChange={activationHandlers.handleFieldChange}
                                                className="w-full pl-9 pr-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white"
                                            />
                                        </div>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">End Date *</label>
                                        <div className="relative">
                                            <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                                            <input
                                                type="date"
                                                name="endDate"
                                                value={subscriptionForm.endDate || ''}
                                                onChange={activationHandlers.handleFieldChange}
                                                className="w-full pl-9 pr-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white"
                                                required
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">Payment Method</label>
                                        <select
                                            name="paymentMethod"
                                            value={subscriptionForm.paymentMethod}
                                            onChange={activationHandlers.handleFieldChange}
                                            className="w-full px-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/50 text-sm text-gray-900 dark:text-white appearance-none"
                                        >
                                            <option value="cash">Cash</option>
                                            <option value="upi">UPI/QR Code</option>
                                            <option value="bank_transfer">Bank Transfer</option>
                                            <option value="other">Other</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="flex gap-3 pt-4">
                                    <button
                                        type="button"
                                        onClick={() => setShowModal(false)}
                                        className="flex-1 py-3 bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-200 dark:hover:bg-white/10 transition-colors font-medium text-sm"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={activatingId === selectedUser?._id}
                                        className="flex-[2] py-3 bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors font-bold text-sm shadow-md"
                                    >
                                        {activatingId === selectedUser?._id
                                            ? 'Processing...'
                                            : (selectedUser?.studentDetails?.currentSubscription?.status === 'active' &&
                                               new Date(selectedUser.studentDetails.currentSubscription.expiryDate) > new Date()
                                                ? 'Update Plan'
                                                : 'Confirm Activation')}
                                    </button>
                                </div>
                            </form>
                        </motion.div>
                    </div>
                )}

                {/* Grace Period Modal */}
                {showGraceModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="bg-white dark:bg-[#18181b] rounded-3xl shadow-2xl max-w-sm w-full border border-gray-200 dark:border-white/10 overflow-hidden"
                        >
                            <div className="bg-purple-50 dark:bg-purple-500/10 p-6 border-b border-purple-100 dark:border-purple-500/20 relative">
                                <button onClick={() => setShowGraceModal(false)} className="absolute top-6 right-6 text-gray-400 hover:text-gray-600 dark:hover:text-white transition-colors">
                                    <X size={20} />
                                </button>
                                <div className="flex items-center gap-2 text-purple-600 dark:text-purple-400 mb-1">
                                    <Gift size={20} />
                                    <h3 className="text-xl font-bold">Grace Period</h3>
                                </div>
                                <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                                    Extend access temporarily for <strong className="text-gray-900 dark:text-white">{selectedUser?.name}</strong>
                                </p>
                            </div>

                            <form onSubmit={handleGrantGracePeriod} className="p-6 space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-gray-600 dark:text-gray-400 uppercase tracking-wider mb-2">
                                        {selectedUser?.studentDetails?.currentSubscription?.gracePeriodAllowed ? 'Total Number of Days *' : 'Number of Days *'}
                                    </label>
                                    <div className="relative">
                                        <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
                                        <input
                                            type="number"
                                            value={graceDays}
                                            onChange={(e) => setGraceDays(e.target.value)}
                                            min="1"
                                            max="30"
                                            className="w-full pl-9 pr-4 py-3 bg-white dark:bg-[#0F0F12] border border-gray-200 dark:border-white/10 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500/50 text-sm text-gray-900 dark:text-white"
                                            required
                                        />
                                    </div>
                                    <p className="text-xs text-gray-500 mt-2">
                                        {selectedUser?.studentDetails?.currentSubscription?.gracePeriodAllowed
                                            ? `Currently set to ${selectedUser.studentDetails.currentSubscription.graceDaysAllowed} total days from initial grant.`
                                            : 'These days will be deducted from their next subscription plan automatically upon payment.'}
                                    </p>
                                </div>

                                <div className="flex gap-3 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowGraceModal(false)}
                                        className="flex-1 py-3 bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-200 dark:hover:bg-white/10 transition-colors font-medium text-sm"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={grantingGraceId === selectedUser?._id}
                                        className="flex-[2] py-3 bg-purple-600 text-white rounded-xl hover:bg-purple-700 disabled:opacity-50 transition-colors font-bold text-sm shadow-md"
                                    >
                                        {grantingGraceId === selectedUser?._id ? 'Granting...' : 'Confirm'}
                                    </button>
                                </div>
                            </form>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>

            {/* ── Edit Access Mode & Timing Native Dialog ──────────────────────── */}
            <dialog
                ref={editDialogRef}
                closedby="closerequest"
                aria-labelledby={editDialogTitleId}
                onClose={handleDialogClose}
                className="p-0 m-auto bg-transparent max-w-lg w-[calc(100%-2rem)] rounded-3xl shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm overflow-visible"
            >
                {editingUser && (
                    <div className="bg-white dark:bg-[#18181b] rounded-3xl border border-gray-200 dark:border-white/10 overflow-hidden max-h-[90vh] flex flex-col">
                        <div className="bg-indigo-50/70 dark:bg-indigo-500/10 p-6 border-b border-indigo-100 dark:border-white/10 relative">
                            <button
                                type="button"
                                onClick={closeEditAccessModal}
                                aria-label="Close dialog"
                                className="absolute top-6 right-6 p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-white transition-colors focus-visible:outline-2 focus-visible:outline-blue-500"
                            >
                                <X size={20} aria-hidden="true" />
                            </button>
                            <h1 id={editDialogTitleId} className="text-xl font-bold text-gray-900 dark:text-white pr-8">
                                Update Access Mode & Timing
                            </h1>
                            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                                Editing <strong className="text-gray-900 dark:text-white">{editingUser.name}</strong>
                                {editingUser.studentDetails?.currentSubscription?.planName && (
                                    <span className="ml-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                                        ({editingUser.studentDetails.currentSubscription.planName})
                                    </span>
                                )}
                            </p>
                        </div>

                        <form onSubmit={handleUpdateSubscriptionAccess} className="p-6 space-y-5 overflow-y-auto">
                            <AccessModeFields
                                formState={editAccessForm}
                                onAccessModeChange={editAccessHandlers.handleAccessModeChange}
                                onFieldChange={editAccessHandlers.handleFieldChange}
                                onShiftChange={editAccessHandlers.handleShiftChange}
                                onPresetSelect={editAccessHandlers.handlePresetSelect}
                                quotaHint="Leave blank to fall back to the plan's default hoursPerDay."
                            />

                            <div className="flex gap-3 pt-2">
                                <button
                                    type="button"
                                    onClick={closeEditAccessModal}
                                    className="flex-1 py-3 bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-200 dark:hover:bg-white/10 transition-colors font-medium text-sm"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={savingAccessId === editingUser._id}
                                    className="flex-[2] py-3 bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-50 transition-colors font-bold text-sm shadow-md"
                                >
                                    {savingAccessId === editingUser._id ? 'Saving...' : 'Save Changes'}
                                </button>
                            </div>
                        </form>
                    </div>
                )}
            </dialog>
        </div>
    );
};

export default UserSubscriptionManagement;