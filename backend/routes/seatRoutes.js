const express = require('express');
const router = express.Router();
const {
    getLibrarySeats,
    updateSeat,
    updateSeatPositions,
    reserveSeat,
    updateReservation,
    cancelReservation,
    getSeatHistoryCalendar,
    getSeatHistoryByDate
} = require('../controllers/seatController');
const authMiddleware = require('../middleware/authMiddleware');

// Get all seats for a library
router.get('/library/:libraryId', authMiddleware, getLibrarySeats);

// Get monthly seat occupancy summary (for calendar)
router.get('/library/:libraryId/history-calendar', authMiddleware, getSeatHistoryCalendar);

// Get detailed seat occupancy for a specific date (YYYY-MM-DD)
router.get('/library/:libraryId/history', authMiddleware, getSeatHistoryByDate);

// Update seat positions (Visual Layout)
router.put('/positions', authMiddleware, updateSeatPositions);

// Update a seat
router.patch('/:id', authMiddleware, updateSeat);

// Reserve a seat
router.post('/:id/reserve', authMiddleware, reserveSeat);

// Update an existing reservation on a seat
router.patch('/:id/reservation', authMiddleware, updateReservation);

// Cancel a reservation
router.post('/:id/cancel-reservation', authMiddleware, cancelReservation);

module.exports = router;
