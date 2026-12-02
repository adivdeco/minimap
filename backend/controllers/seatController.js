const Seat = require('../models/Seat');
const Library = require('../models/LibrarySchema');
const Subscription = require('../models/Subscription');
const User = require('../models/User');
const Attendance = require('../models/Attendance');

// --- HELPER: Check if two time ranges overlap ---
// Back-to-back is allowed: 10:00-12:00 and 12:00-14:00 do NOT overlap
function timeSlotsOverlap(startA, endA, startB, endB) {
    return startA < endB && endA > startB;
}

// --- HELPER: Validate time string format "HH:MM" ---
function isValidTimeString(t) {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
}

// --- HELPER: Recompute seat status based on state ---
function computeSeatStatus(seat) {
    if (seat.status === 'Maintenance') return 'Maintenance';
    if (seat.currentOccupant) return 'Occupied';
    if (seat.reservations && seat.reservations.length > 0) return 'Reserved';
    return 'Available';
}

// --- HELPER: Authorize admin, co-admin, or owning library_owner ---
function isAuthorizedForLibrary(req, library) {
    const role = req.user.role;
    if (role === 'admin' || role === 'co-admin') return true;
    return role === 'library_owner' && library.ownerId.toString() === req.user._id.toString();
}

// --- HELPER: Validate reservation fields, library hours, and slot overlaps ---
async function validateReservationSlot({ seat, library, userId, startTime, endTime, excludeIndex = -1 }) {
    if (!userId || !startTime || !endTime) {
        return { status: 400, message: "Missing required fields: userId, startTime, endTime" };
    }
    if (!isValidTimeString(startTime) || !isValidTimeString(endTime)) {
        return { status: 400, message: "Invalid time format. Use HH:MM (e.g., 10:00)" };
    }
    if (startTime >= endTime) {
        return { status: 400, message: "Start time must be before end time" };
    }
    if (!library.isActive) {
        return { status: 400, message: "Cannot reserve seats while the library is offline." };
    }
    if (seat.status === 'Maintenance') {
        return { status: 400, message: "Cannot reserve a seat that is under maintenance." };
    }
    if (!library.businessHours?.is24x7) {
        const libOpen = library.businessHours?.open || '06:00';
        const libClose = library.businessHours?.close || '22:00';
        if (startTime < libOpen || endTime > libClose) {
            return {
                status: 400,
                message: `Reservation must be within library hours (${libOpen} – ${libClose})`
            };
        }
    }

    const reservations = seat.reservations || [];
    for (let i = 0; i < reservations.length; i++) {
        if (i === excludeIndex) continue;
        const existing = reservations[i];
        if (timeSlotsOverlap(startTime, endTime, existing.startTime, existing.endTime)) {
            const existingUser = await User.findById(existing.userId, 'name');
            const existingName = existingUser?.name || 'another user';
            return {
                status: 400,
                message: `Time slot overlaps with existing reservation (${existing.startTime} – ${existing.endTime}) by ${existingName}`
            };
        }
    }

    return null;
}

// @desc    Get all seats for a specific library
// @route   GET /api/seats/library/:libraryId
const getLibrarySeats = async (req, res) => {
    try {
        const { libraryId } = req.params;

        // Ensure library exists
        const library = await Library.findById(libraryId);
        if (!library) return res.status(404).json({ message: "Library not found" });

        const seats = await Seat.find({ libraryId })
            .populate('currentOccupant', 'name email avatar phone')
            .populate('reservations.userId', 'name email avatar phone')
            // Deprecated field — populate for backward compat during migration
            .populate('reservedBy', 'name email avatar phone')
            .collation({ locale: "en_US", numericOrdering: true })
            .sort({ category: 1, seatNumber: 1 });

        res.json(seats);
    } catch (err) {
        console.error('Error fetching seats:', err);
        res.status(500).json({ message: 'Server Error' });
    }
};

// @desc    Update a specific seat (admin/owner manual override)
// @route   PATCH /api/seats/:id
const updateSeat = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, category, seatNumber } = req.body; // Allow updating status or category manually
        const userId = req.user._id;
        const role = req.user.role;

        const seat = await Seat.findById(id);
        if (!seat) return res.status(404).json({ message: "Seat not found" });

        // Check Permissions
        if (role !== 'admin' && role !== 'co-admin') {
            const library = await Library.findById(seat.libraryId);
            if (!library) return res.status(404).json({ message: "Library associated with seat not found" });

            if (role !== 'library_owner' || library.ownerId.toString() !== userId.toString()) {
                return res.status(403).json({ message: "Access denied" });
            }
        }

        // --- RESTRICTION: Only Admin/Co-Admin can change Seat Number ---
        if (seatNumber) {
            if (role === 'library_owner') {
                return res.status(403).json({ message: "Library Owners cannot change seat numbers. Contact Admin." });
            }
            // Optional: Check for duplicate seat number in same library
            const exists = await Seat.findOne({ libraryId: seat.libraryId, seatNumber, _id: { $ne: id } });
            if (exists) {
                return res.status(400).json({ message: "Seat number already exists in this library" });
            }
            seat.seatNumber = seatNumber;
        }

        // Track if we need to evict a user
        const previousOccupantId = seat.currentOccupant;
        let wasEvicted = false;

        // Owners & Admins can change Status
        if (status) seat.status = status;
        
        // If status changes to Available, clear occupant
        if (status === 'Available') {
            if (seat.currentOccupant) wasEvicted = true;
            seat.currentOccupant = null;
            seat.occupiedSince = null;

            // If the seat has active reservations, keep it as Reserved
            if (seat.reservations && seat.reservations.length > 0) {
                seat.status = 'Reserved';
            }
        }

        if (status === 'Maintenance') {
            if (seat.currentOccupant) wasEvicted = true;
            seat.currentOccupant = null;
            seat.occupiedSince = null;
        }

        // --- ENFORCE USER & ATTENDANCE CLEANUP IF EVICTED ---
        if (wasEvicted && previousOccupantId) {
            try {
                // 1. Clear User.assignedSeat
                const user = await User.findById(previousOccupantId);
                if (user && user.studentDetails && user.studentDetails.assignedSeat && user.studentDetails.assignedSeat.seatId.toString() === id.toString()) {
                    user.studentDetails.assignedSeat = null;
                    await user.save();
                }

                // 2. Clear Active Attendance Session
                const attendance = await Attendance.findOne({ 
                    userId: previousOccupantId, 
                    libraryId: seat.libraryId 
                }).sort({ createdAt: -1 });

                if (attendance && attendance.sessions && attendance.sessions.length > 0) {
                    const lastSession = attendance.sessions[attendance.sessions.length - 1];
                    if (lastSession.seatNumber === seat.seatNumber && !lastSession.checkOutTime) {
                        const now = new Date();
                        lastSession.checkOutTime = now;
                        
                        const diffInMs = now.getTime() - new Date(lastSession.checkInTime).getTime();
                        lastSession.durationMinutes = Math.floor(diffInMs / 60000);

                        attendance.totalDurationToday = (attendance.totalDurationToday || 0) + lastSession.durationMinutes;
                        await attendance.save();
                    }
                }
            } catch (err) {
                console.error("Error syncing User and Attendance during force vacate:", err);
            }
        }

        // If they want to re-categorize a seat manually
        if (category) seat.category = category;

        await seat.save();

        // Return populated to keep frontend in sync
        await seat.populate('currentOccupant', 'name email avatar phone');
        await seat.populate('reservations.userId', 'name email avatar phone');

        res.json(seat);
    } catch (err) {
        console.error('Error updating seat:', err);
        res.status(500).json({ message: 'Server Error' });
    }
};

// @desc    Update positions for multiple seats (Visual Layout Save)
// @route   PUT /api/seats/positions
const updateSeatPositions = async (req, res) => {
    try {
        const { positions } = req.body; // Array of { id, x, y }
        const userId = req.user._id;
        const role = req.user.role;

        if (!Array.isArray(positions) || positions.length === 0) {
            return res.status(400).json({ message: "No positions data provided" });
        }

        // Verify permission (light check on first item)
        const firstSeat = await Seat.findById(positions[0].id);
        if (!firstSeat) return res.status(404).json({ message: "Seat reference not found" });

        if (role !== 'admin' && role !== 'co-admin') {
            const library = await Library.findById(firstSeat.libraryId);
            if (!library || (role === 'library_owner' && library.ownerId.toString() !== userId.toString())) {
                return res.status(403).json({ message: "Access denied" });
            }
        }

        // Bulk Write
        const bulkOps = positions.map(pos => ({
            updateOne: {
                filter: { _id: pos.id },
                update: { $set: { x: pos.x, y: pos.y } }
            }
        }));

        await Seat.bulkWrite(bulkOps);

        res.json({ success: true, message: "Layout saved successfully" });

    } catch (err) {
        console.error("Error updating positions:", err);
        res.status(500).json({ message: "Failed to save layout" });
    }
};

// @desc    Reserve a time slot on a seat for a user (Admin/Owner only)
// @route   POST /api/seats/:id/reserve
const reserveSeat = async (req, res) => {
    try {
        const { id } = req.params;
        const { userId, startTime, endTime } = req.body;

        const seat = await Seat.findById(id);
        if (!seat) return res.status(404).json({ message: "Seat not found" });

        const library = await Library.findById(seat.libraryId);
        if (!library) return res.status(404).json({ message: "Library not found" });

        if (!isAuthorizedForLibrary(req, library)) {
            return res.status(403).json({ message: "Access denied" });
        }

        const validationError = await validateReservationSlot({ seat, library, userId, startTime, endTime });
        if (validationError) {
            return res.status(validationError.status).json({ message: validationError.message });
        }

        // --- Push the new reservation ---
        seat.reservations.push({
            userId,
            startTime,
            endTime
        });

        // Sort reservations by startTime for cleanliness
        seat.reservations.sort((a, b) => a.startTime.localeCompare(b.startTime));

        // Update status
        seat.status = computeSeatStatus(seat);

        await seat.save();
        await seat.populate('currentOccupant', 'name email avatar phone');
        await seat.populate('reservations.userId', 'name email phone avatar');

        res.json({ success: true, message: "Seat reserved successfully", seat });
    } catch (err) {
        console.error("Reservation Error:", err);
        res.status(500).json({ message: "Failed to reserve seat" });
    }
};

// @desc    Update an existing reservation on a seat (Admin/Owner only)
// @route   PATCH /api/seats/:id/reservation
const updateReservation = async (req, res) => {
    try {
        const { id } = req.params;
        const { reservationIndex, userId, startTime, endTime } = req.body;

        const seat = await Seat.findById(id);
        if (!seat) return res.status(404).json({ message: "Seat not found" });

        const library = await Library.findById(seat.libraryId);
        if (!library) return res.status(404).json({ message: "Library not found" });

        if (!isAuthorizedForLibrary(req, library)) {
            return res.status(403).json({ message: "Access denied" });
        }

        const idx = Number(reservationIndex);
        if (!Number.isInteger(idx) || idx < 0 || idx >= (seat.reservations?.length || 0)) {
            return res.status(400).json({ message: "Invalid reservation index" });
        }

        const validationError = await validateReservationSlot({
            seat,
            library,
            userId,
            startTime,
            endTime,
            excludeIndex: idx
        });
        if (validationError) {
            return res.status(validationError.status).json({ message: validationError.message });
        }

        seat.reservations[idx].userId = userId;
        seat.reservations[idx].startTime = startTime;
        seat.reservations[idx].endTime = endTime;

        seat.reservations.sort((a, b) => a.startTime.localeCompare(b.startTime));
        seat.status = computeSeatStatus(seat);

        await seat.save();
        await seat.populate('currentOccupant', 'name email avatar phone');
        await seat.populate('reservations.userId', 'name email phone avatar');

        res.json({ success: true, message: "Reservation updated successfully", seat });
    } catch (err) {
        console.error("Update Reservation Error:", err);
        res.status(500).json({ message: "Failed to update reservation" });
    }
};

// @desc    Cancel a specific reservation on a seat
// @route   POST /api/seats/:id/cancel-reservation
const cancelReservation = async (req, res) => {
    try {
        const { id } = req.params;
        const { reservationIndex } = req.body; // Index of the reservation to cancel
        const adminId = req.user._id;
        const role = req.user.role;

        const seat = await Seat.findById(id);
        if (!seat) return res.status(404).json({ message: "Seat not found" });

        // Permission check
        if (role !== 'admin' && role !== 'co-admin') {
            const library = await Library.findById(seat.libraryId);
            if (!library || (role === 'library_owner' && library.ownerId.toString() !== adminId.toString())) {
                return res.status(403).json({ message: "Access denied" });
            }
        }

        // --- Handle legacy: cancel ALL (when no index given and old-style reservedBy exists) ---
        if (reservationIndex === undefined || reservationIndex === null) {
            // Legacy behavior: clear all reservations
            seat.reservations = [];
            // Also clear deprecated fields
            seat.reservedBy = null;
            seat.reservationType = null;
            seat.reservedTimeSlots = [];
            seat.reservationDate = null;
        } else {
            // Targeted cancellation
            if (reservationIndex < 0 || reservationIndex >= (seat.reservations?.length || 0)) {
                return res.status(400).json({ message: "Invalid reservation index" });
            }
            seat.reservations.splice(reservationIndex, 1);
        }

        // Recompute status
        seat.status = computeSeatStatus(seat);

        await seat.save();
        await seat.populate('currentOccupant', 'name email avatar phone');
        await seat.populate('reservations.userId', 'name email avatar phone');

        res.json({ success: true, message: "Reservation cancelled", seat });

    } catch (err) {
        console.error("Cancel Reservation Error:", err);
        res.status(500).json({ message: "Failed to cancel reservation" });
    }
};

// @desc    Get monthly seat occupancy summary for calendar heatmap
// @route   GET /api/seats/library/:libraryId/history-calendar?month=MM&year=YYYY
const getSeatHistoryCalendar = async (req, res) => {
    try {
        const { libraryId } = req.params;
        const monthNum = parseInt(req.query.month, 10);
        const yearNum = parseInt(req.query.year, 10);

        if (!monthNum || !yearNum || monthNum < 1 || monthNum > 12) {
            return res.status(400).json({ message: "Valid month (1-12) and year are required" });
        }

        const library = await Library.findById(libraryId).select('ownerId timezone totalSeats');
        if (!library) return res.status(404).json({ message: "Library not found" });

        if (!isAuthorizedForLibrary(req, library)) {
            return res.status(403).json({ message: "Access denied" });
        }

        const totalSeatsCount = await Seat.countDocuments({ libraryId }) || library.totalSeats || 0;

        // Service dates are stored as UTC midnight for YYYY-MM-DD in library timezone
        const startUTC = new Date(Date.UTC(yearNum, monthNum - 1, 1, 0, 0, 0, 0));
        const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
        const endUTC = new Date(Date.UTC(yearNum, monthNum - 1, daysInMonth, 23, 59, 59, 999));

        const records = await Attendance.find({
            libraryId,
            date: { $gte: startUTC, $lte: endUTC }
        }).select('date userId sessions totalDurationToday').lean();

        const now = new Date();
        const dayMap = new Map();

        for (let d = 1; d <= daysInMonth; d++) {
            const key = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            dayMap.set(key, {
                date: key,
                seatsSet: new Set(),
                usersSet: new Set(),
                totalSessions: 0,
                totalMinutes: 0
            });
        }

        for (const rec of records) {
            const key = new Date(rec.date).toISOString().slice(0, 10);
            const bucket = dayMap.get(key);
            if (!bucket) continue;

            const userStr = rec.userId ? rec.userId.toString() : null;
            let recDuration = 0;

            for (const sess of (rec.sessions || [])) {
                bucket.totalSessions += 1;
                if (sess.seatNumber) bucket.seatsSet.add(sess.seatNumber);
                if (userStr) bucket.usersSet.add(userStr);

                let dur = sess.durationMinutes || 0;
                if (!sess.checkOutTime && sess.checkInTime) {
                    const inTime = new Date(sess.checkInTime);
                    const schedEnd = sess.scheduledEnd ? new Date(sess.scheduledEnd) : null;
                    const effEnd = (schedEnd && schedEnd <= now) ? schedEnd : now;
                    dur = Math.max(0, Math.round((effEnd - inTime) / 60000));
                }
                recDuration += dur;
            }

            bucket.totalMinutes += Math.max(rec.totalDurationToday || 0, recDuration);
        }

        const days = Array.from(dayMap.values()).map(b => {
            const seatsUsed = b.seatsSet.size;
            return {
                date: b.date,
                seatsUsed,
                totalSeats: totalSeatsCount,
                occupancyRate: totalSeatsCount > 0 ? Math.round((seatsUsed / totalSeatsCount) * 100) : 0,
                totalSessions: b.totalSessions,
                uniqueVisitors: b.usersSet.size,
                totalMinutes: b.totalMinutes
            };
        });

        res.json({
            success: true,
            month: monthNum,
            year: yearNum,
            totalSeats: totalSeatsCount,
            timezone: library.timezone || 'Asia/Kolkata',
            days
        });
    } catch (err) {
        console.error('Error fetching seat history calendar:', err);
        res.status(500).json({ message: 'Failed to load seat history calendar' });
    }
};

// @desc    Get detailed per-seat occupancy for a specific date (YYYY-MM-DD)
// @route   GET /api/seats/library/:libraryId/history?date=YYYY-MM-DD
const getSeatHistoryByDate = async (req, res) => {
    try {
        const { libraryId } = req.params;
        const { date } = req.query;

        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return res.status(400).json({ message: "Valid date query parameter (YYYY-MM-DD) is required" });
        }

        const library = await Library.findById(libraryId).select('ownerId timezone libraryName totalSeats');
        if (!library) return res.status(404).json({ message: "Library not found" });

        if (!isAuthorizedForLibrary(req, library)) {
            return res.status(403).json({ message: "Access denied" });
        }

        const [y, m, d] = date.split('-').map(Number);
        const startUTC = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
        const endUTC = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));

        const [seats, attendanceRecords] = await Promise.all([
            Seat.find({ libraryId })
                .select('seatNumber category status currentOccupant occupiedSince expectedEndTime')
                .collation({ locale: "en_US", numericOrdering: true })
                .sort({ category: 1, seatNumber: 1 })
                .lean(),
            Attendance.find({
                libraryId,
                date: { $gte: startUTC, $lte: endUTC }
            })
                .populate('userId', 'name email phone avatar')
                .lean()
        ]);

        // Fetch subscriptions referenced in these sessions for plan names
        const subIds = [];
        for (const rec of attendanceRecords) {
            for (const sess of (rec.sessions || [])) {
                if (sess.subscriptionId) subIds.push(sess.subscriptionId);
            }
        }
        const subMap = new Map();
        if (subIds.length > 0) {
            const subs = await Subscription.find({ _id: { $in: subIds } })
                .select('planName accessMode shift dailyQuotaMinutes')
                .lean();
            for (const s of subs) {
                subMap.set(s._id.toString(), s);
            }
        }

        const now = new Date();
        const tz = library.timezone || 'Asia/Kolkata';
        const todayInLibTz = now.toLocaleDateString('en-CA', { timeZone: tz });
        const isToday = date === todayInLibTz;

        // Map seatNumber -> seat info & sessions
        const seatBucketMap = new Map();
        for (const s of seats) {
            seatBucketMap.set(s.seatNumber, {
                _id: s._id,
                seatNumber: s.seatNumber,
                category: s.category || 'General',
                currentStatus: s.status,
                isArchivedSeat: false,
                sessions: []
            });
        }

        const uniqueVisitorsSet = new Set();
        const timelineIntervals = [];
        let totalMinutes = 0;
        let totalSessions = 0;

        for (const rec of attendanceRecords) {
            const member = rec.userId
                ? {
                    _id: rec.userId._id,
                    name: rec.userId.name,
                    email: rec.userId.email,
                    phone: rec.userId.phone || '',
                    avatar: rec.userId.avatar || ''
                }
                : { _id: null, name: 'Deleted Member', email: '', phone: '', avatar: '' };

            if (member._id) uniqueVisitorsSet.add(member._id.toString());

            for (const sess of (rec.sessions || [])) {
                const seatNum = sess.seatNumber || 'Unassigned';
                if (!seatBucketMap.has(seatNum)) {
                    seatBucketMap.set(seatNum, {
                        _id: null,
                        seatNumber: seatNum,
                        category: 'Archived',
                        currentStatus: 'Unavailable',
                        isArchivedSeat: true,
                        sessions: []
                    });
                }

                const inTime = sess.checkInTime ? new Date(sess.checkInTime) : null;
                let outTime = sess.checkOutTime ? new Date(sess.checkOutTime) : null;
                let durationMinutes = sess.durationMinutes || 0;
                let sessionStatus = sess.sessionStatus || (outTime ? 'checked_out' : 'open');
                let checkoutReason = sess.checkoutReason || null;
                let isOngoing = false;

                if (!outTime && inTime) {
                    const schedEnd = sess.scheduledEnd ? new Date(sess.scheduledEnd) : null;
                    if (schedEnd && now >= schedEnd) {
                        outTime = schedEnd;
                        durationMinutes = Math.max(0, Math.round((schedEnd - inTime) / 60000));
                        sessionStatus = 'auto_released';
                        checkoutReason = sess.accessMode === 'FIXED_SHIFT' ? 'shift_ended' : 'auto_expiry';
                    } else if (!isToday) {
                        outTime = schedEnd || new Date(inTime.getTime() + 5 * 60 * 60 * 1000);
                        durationMinutes = Math.max(0, Math.round((outTime - inTime) / 60000));
                        sessionStatus = 'auto_released';
                        checkoutReason = checkoutReason || 'auto_expiry';
                    } else {
                        isOngoing = true;
                        durationMinutes = Math.max(0, Math.round((now - inTime) / 60000));
                    }
                } else if (outTime && inTime && (!durationMinutes || durationMinutes === 0)) {
                    durationMinutes = Math.max(0, Math.round((outTime - inTime) / 60000));
                }

                const subDoc = sess.subscriptionId ? subMap.get(sess.subscriptionId.toString()) : null;

                seatBucketMap.get(seatNum).sessions.push({
                    sessionId: sess._id || null,
                    user: member,
                    checkInTime: inTime ? inTime.toISOString() : null,
                    checkOutTime: outTime ? outTime.toISOString() : null,
                    durationMinutes,
                    isOngoing,
                    sessionStatus,
                    checkoutReason,
                    accessMode: sess.accessMode || subDoc?.accessMode || 'DAILY_QUOTA',
                    shiftCode: sess.shiftCode || null,
                    shiftName: sess.shiftName || null,
                    scheduledStart: sess.scheduledStart ? new Date(sess.scheduledStart).toISOString() : null,
                    scheduledEnd: sess.scheduledEnd ? new Date(sess.scheduledEnd).toISOString() : null,
                    planName: subDoc?.planName || null
                });

                totalSessions += 1;
                totalMinutes += durationMinutes;

                if (inTime) {
                    const intervalEnd = outTime || now;
                    timelineIntervals.push({ t: inTime.getTime(), delta: 1 });
                    timelineIntervals.push({ t: intervalEnd.getTime(), delta: -1 });
                }
            }
        }

        // Sweep-line peak concurrent occupancy
        timelineIntervals.sort((a, b) => a.t - b.t || a.delta - b.delta);
        let activeNow = 0;
        let peakConcurrent = 0;
        for (const ev of timelineIntervals) {
            activeNow += ev.delta;
            if (activeNow > peakConcurrent) peakConcurrent = activeNow;
        }

        const seatList = Array.from(seatBucketMap.values()).map(entry => {
            entry.sessions.sort((a, b) => new Date(a.checkInTime || 0) - new Date(b.checkInTime || 0));
            const seatMinutes = entry.sessions.reduce((acc, s) => acc + (s.durationMinutes || 0), 0);
            const uniqueUsers = new Set(entry.sessions.map(s => s.user?._id?.toString()).filter(Boolean));
            const hasOngoing = entry.sessions.some(s => s.isOngoing);
            return {
                ...entry,
                sessionCount: entry.sessions.length,
                totalMinutes: seatMinutes,
                uniqueMembersCount: uniqueUsers.size,
                isCurrentlyOccupiedToday: hasOngoing
            };
        });

        const totalSeatsCount = seats.length;
        const occupiedSeatsCount = seatList.filter(s => !s.isArchivedSeat && s.sessionCount > 0).length;

        res.json({
            success: true,
            overview: {
                date,
                timezone: tz,
                isToday,
                totalSeats: totalSeatsCount,
                occupiedSeatsCount,
                unusedSeatsCount: Math.max(0, totalSeatsCount - occupiedSeatsCount),
                occupancyPercentage: totalSeatsCount > 0 ? Math.round((occupiedSeatsCount / totalSeatsCount) * 100) : 0,
                totalSessions,
                uniqueVisitors: uniqueVisitorsSet.size,
                totalMinutes,
                peakConcurrent
            },
            seats: seatList
        });
    } catch (err) {
        console.error('Error fetching seat history by date:', err);
        res.status(500).json({ message: 'Failed to load seat occupancy history' });
    }
};

module.exports = {
    getLibrarySeats,
    updateSeat,
    updateSeatPositions,
    reserveSeat,
    updateReservation,
    cancelReservation,
    getSeatHistoryCalendar,
    getSeatHistoryByDate
};
