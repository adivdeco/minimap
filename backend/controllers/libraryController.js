const mongoose = require('mongoose');
const Library = require('../models/LibrarySchema');
const Seat = require('../models/Seat');
const User = require('../models/User');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const Subscription = require('../models/Subscription');
const Attendance = require('../models/Attendance');
const authMiddleware = require('../middleware/authMiddleware');

// @desc    Add a new library (Admin/Co-Admin only)
// @route   POST /api/library/add
const addLibrary = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;

        // Only admin or co-admin can add libraries
        if (role !== 'co-admin' && role !== 'admin') {
            return res.status(403).json({
                message: "Forbidden: You do not have access to add library"
            });
        }

        const randomString = crypto.randomBytes(8).toString('hex');
        const qrData = `${process.env.APP_URL}/scan/lib_${randomString}`;

        const {
            libraryName,
            description,
            location,
            contact,
            amenities,
            seatCategories,
            totalSeats,
            plans,
            businessHours,
            image,
            images,
            // Owner details
            ownerName,
            ownerEmail,
            ownerPhone,
            ownerPassword
        } = req.body;

        // Validate required fields
        if (!libraryName || !location?.coordinates || !contact?.phone || !totalSeats) {
            return res.status(400).json({
                message: "Missing required fields: libraryName, location.coordinates, contact.phone, totalSeats are required"
            });
        }

        if (!location?.address?.city || !location?.address?.state || !location?.address?.pincode) {
            return res.status(400).json({
                message: "Missing required address fields: city, state, pincode are required"
            });
        }

        // Check for existing library with same name and contact
        const existingLibrary = await Library.findOne({
            libraryName,
            'contact.phone': contact.phone
        });

        if (existingLibrary) {
            return res.status(409).json({
                message: "A library with this name and phone already exists"
            });
        }

        // Handle owner user - find or create
        let ownerUser = null;
        const searchEmail = ownerEmail || contact.email;
        const searchPhone = ownerPhone || contact.phone;

        ownerUser = await User.findOne({
            $or: [
                { email: searchEmail },
                { phone: searchPhone }
            ]
        });

        if (!ownerUser) {
            // Create new library owner user
            if (!ownerPassword) {
                return res.status(400).json({
                    message: "ownerPassword is required when creating a new library owner"
                });
            }

            const hashedPassword = await bcrypt.hash(ownerPassword, 10);

            const newUserPayload = {
                name: ownerName || libraryName + ' Owner',
                email: searchEmail,
                phone: searchPhone,
                password: hashedPassword,
                role: 'library_owner',
                loginProvider: 'email',
                addresses: [{
                    label: 'library',
                    street: location.address?.street,
                    city: location.address.city,
                    state: location.address.state,
                    pincode: location.address.pincode,
                    coordinates: {
                        latitude: location.coordinates[1],
                        longitude: location.coordinates[0]
                    },
                    isDefault: true
                }],
                libraryOwnerDetails: {
                    isVerified: false,
                    ownedLibraries: []
                }
            };

            ownerUser = await User.create(newUserPayload);
        } else {
            // Update existing user to library_owner if not already
            if (ownerUser.role !== 'library_owner' && ownerUser.role !== 'admin') {
                ownerUser = await User.findByIdAndUpdate(ownerUser._id, {
                    $set: {
                        role: 'library_owner',
                        libraryOwnerDetails: {
                            isVerified: false,
                            ownedLibraries: ownerUser.libraryOwnerDetails?.ownedLibraries || []
                        }
                    }
                }, { new: true, runValidators: true });
            }
        }

        // Create the library
        const newLibraryPayload = {
            libraryName,
            description,
            ownerId: ownerUser._id,
            location: {
                type: 'Point',
                coordinates: location.coordinates,
                address: location.address
            },
            accessConfig: {
                qrCodeData: qrData,
                qrVersion: 1
            },
            contact,
            amenities: amenities || [],
            seatCategories: seatCategories || [{ name: 'General', totalCount: totalSeats, priceMultiplier: 1 }],
            totalSeats,
            plans: plans || [],
            businessHours: businessHours || {},
            image: image || "",
            images: images || [],
            isActive: true,
            isVerified: false
        };

        const newLibrary = await Library.create(newLibraryPayload);

        // Update owner's ownedLibraries array
        await User.findByIdAndUpdate(ownerUser._id, {
            $addToSet: {
                'libraryOwnerDetails.ownedLibraries': newLibrary._id
            }
        }, { new: true });

        // Auto-generate seats
        try {
            await syncLibrarySeats(newLibrary);
        } catch (seatError) {
            console.error("Failed to auto-generate seats:", seatError);
        }

        res.status(201).json({
            message: "Library added successfully",
            library: newLibrary,
            owner: {
                _id: ownerUser._id,
                email: ownerUser.email,
                name: ownerUser.name,
                phone: ownerUser.phone
            }
        });

    } catch (error) {
        console.error('Error in adding library:', error);

        if (error.code === 11000) {
            return res.status(409).json({
                message: 'Library with similar details already exists'
            });
        }

        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Update a library
// @route   PUT /api/library/update/:id
const updateLibrary = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { id } = req.params;

        // Find the library
        const library = await Library.findById(id);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Check permissions: admin, co-admin, or the library owner
        const isOwner = library.ownerId.toString() === userId.toString();
        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to update this library"
            });
        }

        const updateData = req.body;

        // Prevent changing ownerId unless admin
        if (updateData.ownerId && role !== 'admin') {
            delete updateData.ownerId;
        }

        // RESTRICTED FIELDS: Library Owners cannot change totalSeats or seatCategories
        if (role === 'library_owner') {
            delete updateData.totalSeats;
            delete updateData.seatCategories;
        }

        // Handle location update properly
        if (updateData.location) {
            updateData.location = {
                type: 'Point',
                coordinates: updateData.location.coordinates || library.location.coordinates,
                address: { ...library.location.address, ...updateData.location.address }
            };
        }

        // --- AUTO-SYNC LOGIC: If totalSeats changes but categories aren't provided ---
        // We assume simple mode: Update "General" category to match totalSeats
        if (updateData.totalSeats !== undefined && !updateData.seatCategories) {
            updateData.seatCategories = [{
                name: 'General',
                totalCount: updateData.totalSeats
            }];
        }
        // --------------------------------------------------------------------------

        const updatedLibrary = await Library.findByIdAndUpdate(
            id,
            { $set: updateData },
            { new: true, runValidators: true }
        );

        // Auto-sync seats if categories changed
        // Optimization: checking if plans/amenities changed might be overkill, but let's just sync safely
        // The helper wipes seats, which is risky for updates if people are seated. 
        // Ideally we only run this if seatCategories changed.
        // For now, we only run if 'seatCategories' was in the body.
        if (req.body.seatCategories || req.body.plans || req.body.totalSeats !== undefined) {
            // Note: totalSeats change should trigger sync (e.g. 50 -> 60 seats)
            try {
                await syncLibrarySeats(updatedLibrary);
            } catch (seatError) {
                console.error("Failed to auto-sync seats on update:", seatError);
            }
        }

        res.status(200).json({
            message: "Library updated successfully",
            library: updatedLibrary
        });

    } catch (error) {
        console.error('Error updating library:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Get all libraries (with filters)
// @route   GET /api/library/all
const getAllLibraries = async (req, res) => {
    try {
        const {
            page = 1,
            limit: reqLimit = 20,
            city,
            state,
            isActive,
            isVerified,
            minRating,
            search,
            sortBy = 'createdAt',
            sortOrder = 'desc'
        } = req.query;

        // Enforce max limit for security
        const limit = Math.min(parseInt(reqLimit) || 20, 100);
        const skip = (parseInt(page) - 1) * limit;

        // Build filter query
        const filter = {};

        const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (city) filter['location.address.city'] = new RegExp(escapeRegex(city), 'i');
        if (state) filter['location.address.state'] = new RegExp(escapeRegex(state), 'i');
        if (isActive !== undefined) filter.isActive = isActive === 'true';
        if (isVerified !== undefined) filter.isVerified = isVerified === 'true';
        if (minRating) filter['rating.average'] = { $gte: parseFloat(minRating) };
        if (search) {
            // Using MongoDB $text index for optimal searching
            // Note: Make sure the text index is built via LibrarySchema
            filter.$text = { $search: search };

            // Note: If you want substring matches where words are incomplete, regex is needed
            // But for performance on large DBs, $text is better. 
            // If strictly needing substring, keeping regex but with limits is the way. We assume $text here.
        }

        // Sort configuration
        const sortConfig = {};
        sortConfig[sortBy] = sortOrder === 'asc' ? 1 : -1;

        const totalLibraries = await Library.countDocuments(filter);
        const libraries = await Library.find(filter)
            .populate('ownerId', 'name email phone avatar')
            .sort(sortConfig)
            .skip(skip)
            .limit(parseInt(limit));

        res.status(200).json({
            message: "Libraries retrieved successfully",
            libraries,
            pagination: {
                total: totalLibraries,
                totalPages: Math.ceil(totalLibraries / limit),
                currentPage: parseInt(page),
                hasNextPage: parseInt(page) * limit < totalLibraries,
                hasPrevPage: parseInt(page) > 1
            }
        });

    } catch (error) {
        console.error('Error fetching libraries:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Get single library by ID
// @route   GET /api/library/:id
const getLibraryById = async (req, res) => {
    try {
        const { id } = req.params;

        const library = await Library.findById(id)
            .populate('ownerId', 'name email phone avatar')
            .populate({
                path: 'rating.reviews.userId',
                select: 'name avatar'
            });

        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        res.status(200).json({
            message: "Library retrieved successfully",
            library
        });

    } catch (error) {
        console.error('Error fetching library:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Get libraries owned by current user
// @route   GET /api/library/my-libraries
const getMyLibraries = async (req, res) => {
    try {
        const userId = req.user._id;

        const libraries = await Library.find({ ownerId: userId })
            .sort({ createdAt: -1 });

        res.status(200).json({
            message: "Your libraries retrieved successfully",
            libraries,
            count: libraries.length
        });

    } catch (error) {
        console.error('Error fetching my libraries:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Get nearby libraries (Geospatial query)
// @route   GET /api/library/nearby
const getNearbyLibraries = async (req, res) => {
    try {
        const { longitude, latitude, maxDistance = 10000 } = req.query; // maxDistance in meters

        if (!longitude || !latitude) {
            return res.status(400).json({
                message: "longitude and latitude are required"
            });
        }

        const libraries = await Library.aggregate([
            {
                $geoNear: {
                    near: {
                        type: 'Point',
                        coordinates: [parseFloat(longitude), parseFloat(latitude)]
                    },
                    distanceField: "dist.calculated", // Added exact distance
                    maxDistance: parseInt(maxDistance),
                    spherical: true,
                    query: { isActive: true }
                }
            }
        ]);

        // Populate ownerId since aggregate doesn't do it automatically like find()
        await User.populate(libraries, { path: 'ownerId', select: 'name email phone' });

        res.status(200).json({
            message: "Nearby libraries retrieved successfully",
            libraries,
            count: libraries.length
        });

    } catch (error) {
        console.error('Error fetching nearby libraries:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Delete a library
// @route   DELETE /api/library/delete/:id
const deleteLibrary = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { id } = req.params;

        // Find the library
        const library = await Library.findById(id);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Check permissions: only admin or co-admin can delete
        if (role !== 'admin' && role !== 'co-admin') {
            return res.status(403).json({
                message: "Forbidden: Only admin can delete libraries"
            });
        }

        const ownerId = library.ownerId;

        // Delete the library
        await Library.findByIdAndDelete(id);

        // Remove library from owner's ownedLibraries array
        await User.findByIdAndUpdate(ownerId, {
            $pull: {
                'libraryOwnerDetails.ownedLibraries': id
            }
        });

        // Check if owner has no more libraries, downgrade role
        const remainingLibraries = await Library.countDocuments({ ownerId });
        if (remainingLibraries === 0) {
            await User.findByIdAndUpdate(ownerId, {
                $set: { role: 'User' }
            });
        }

        res.status(200).json({
            message: "Library deleted successfully",
            deletedLibrary: {
                _id: library._id,
                libraryName: library.libraryName
            }
        });

    } catch (error) {
        console.error('Error deleting library:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Toggle library active status
// @route   PATCH /api/library/toggle-status/:id
const toggleLibraryStatus = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { id } = req.params;

        const library = await Library.findById(id);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Check permissions: ONLY Super Admin can take a library offline/online
        if (role !== 'admin') {
            return res.status(403).json({
                message: "Forbidden: Only Admin has permission to take libraries offline or activate them."
            });
        }

        library.isActive = !library.isActive;
        await library.save();

        res.status(200).json({
            message: `Library ${library.isActive ? 'activated (Online)' : 'deactivated (Offline)'} successfully`,
            isActive: library.isActive
        });

    } catch (error) {
        console.error('Error toggling library status:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Rate a library
// @route   POST /api/library/rate/:id
const rateLibrary = async (req, res) => {
    try {
        const userId = req.user._id;
        const { id } = req.params;
        const { rating, comment } = req.body;

        if (!rating || rating < 1 || rating > 5) {
            return res.status(400).json({ message: "Please provide a valid rating between 1 and 5" });
        }

        const library = await Library.findById(id);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Check if user already rated
        const existingReviewIndex = library.rating.reviews.findIndex(
            r => r.userId.toString() === userId.toString()
        );

        if (existingReviewIndex !== -1) {
            return res.status(400).json({ message: "You have already reviewed this library" });
        } else {
            // Add new review
            library.rating.reviews.push({
                userId: userId,
                rating: Number(rating),
                comment: comment || '',
                createdAt: Date.now()
            });
        }

        // Recalculate average rating
        const totalRating = library.rating.reviews.reduce((acc, item) => acc + item.rating, 0);
        library.rating.average = totalRating / library.rating.reviews.length;
        library.rating.count = library.rating.reviews.length;

        await library.save();

        // Populate user details for the response
        await library.populate({
            path: 'rating.reviews.userId',
            select: 'name avatar'
        });

        res.status(200).json({
            message: "Library rated successfully",
            rating: library.rating
        });

    } catch (error) {
        console.error('Error rating library:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Delete a review
// @route   DELETE /api/library/review/:libraryId/:reviewId
const deleteReview = async (req, res) => {
    try {
        const userId = req.user._id;
        const userRole = req.user.role;
        const { libraryId, reviewId } = req.params;

        const library = await Library.findById(libraryId);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const review = library.rating.reviews.id(reviewId);
        if (!review) {
            return res.status(404).json({ message: "Review not found" });
        }

        // Permissions: Admin, Co-admin, Library Owner, or Review Author
        const isOwner = library.ownerId.toString() === userId.toString();
        const isAuthor = review.userId.toString() === userId.toString();
        const isAdmin = userRole === 'admin' || userRole === 'co-admin';

        if (!isAdmin && !isOwner && !isAuthor) {
            return res.status(403).json({ message: "Not authorized to delete this review" });
        }

        // Remove review
        review.deleteOne();

        // Recalculate stats
        if (library.rating.reviews.length > 0) {
            const totalRating = library.rating.reviews.reduce((acc, item) => acc + item.rating, 0);
            library.rating.average = totalRating / library.rating.reviews.length;
        } else {
            library.rating.average = 0;
        }
        library.rating.count = library.rating.reviews.length;

        await library.save();

        res.status(200).json({
            message: "Review deleted successfully",
            rating: library.rating
        });

    } catch (error) {
        console.error('Error deleting review:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Regenerate Library QR Code
// @route   PATCH /api/library/regenerate-qr/:id
const regenerateQRCode = async (req, res) => {
    try {
        const userId = req.user._id;
        const userRole = req.user.role;
        const { id } = req.params;

        const library = await Library.findById(id);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Check permissions (Owner or Admin)
        const isOwner = library.ownerId.toString() === userId.toString();
        const isAdmin = userRole === 'admin' || userRole === 'co-admin';

        if (!isOwner && !isAdmin) {
            return res.status(403).json({ message: "Not authorized to regenerate QR code" });
        }

        // Generate new QR data
        const randomString = crypto.randomBytes(8).toString('hex');
        const newQrData = `${process.env.APP_URL}/scan/lib_${randomString}`;

        // Update library
        library.accessConfig.qrCodeData = newQrData;
        library.accessConfig.qrVersion = (library.accessConfig.qrVersion || 0) + 1;

        await library.save();

        res.status(200).json({
            message: "QR Code regenerated successfully",
            accessConfig: library.accessConfig
        });

    } catch (error) {
        console.error('Error regenerating QR:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};



// Helper function to sync seats (Smart Sync)
const syncLibrarySeats = async (library) => {
    // 1. Determine Target Configuration
    let targetConfig = [];
    if (library.seatCategories && library.seatCategories.length > 0) {
        targetConfig = library.seatCategories;
    } else {
        // Fallback: Use totalSeats with default category
        targetConfig = [{ name: 'General', totalCount: library.totalSeats || 0 }];
    }

    // 2. Build Desired Set of Seats
    // We want to know exactly which seats SHOULD exist.
    // Format: "Category:Number" -> { category, seatNumber }
    const desiredSeatsMap = new Map();
    targetConfig.forEach(cat => {
        for (let i = 1; i <= cat.totalCount; i++) {
            const key = `${cat.name}:${i}`;
            desiredSeatsMap.set(key, {
                libraryId: library._id,
                seatNumber: i.toString(), // Ensure string for consistency
                category: cat.name,
                status: 'Available' // Default for NEW seats
            });
        }
    });

    // 3. Fetch Existing Seats
    const existingSeats = await Seat.find({ libraryId: library._id });
    const existingSeatsMap = new Map();
    existingSeats.forEach(seat => {
        const key = `${seat.category}:${seat.seatNumber}`;
        existingSeatsMap.set(key, seat);
    });

    // 4. Calculate Operations
    const toInsert = [];
    const toDeleteIds = [];

    // Identify New Seats (In Desired but not Existing)
    desiredSeatsMap.forEach((val, key) => {
        if (!existingSeatsMap.has(key)) {
            toInsert.push(val);
        }
    });

    // Identify Seats to Remove (In Existing but not Desired)
    existingSeatsMap.forEach((val, key) => {
        if (!desiredSeatsMap.has(key)) {
            toDeleteIds.push(val._id);
        }
    });

    // 5. Execute Updates
    if (toInsert.length > 0) {
        await Seat.insertMany(toInsert);
        // console.log(`[Sync] Created ${toInsert.length} new seats for library ${library._id}`);
    }

    if (toDeleteIds.length > 0) {
        // Optional safety: only delete if status is 'Available' or force delete?
        // User expects capacity reduction -> deletion.
        await Seat.deleteMany({ _id: { $in: toDeleteIds } });
        // console.log(`[Sync] Deleted ${toDeleteIds.length} excess seats for library ${library._id}`);
    }

    // Existing seats remain untouched (preserving Occupied/Maintenance status)
    return desiredSeatsMap.size;
};

const generateSeatsForLibrary = async (req, res) => {
    try {
        const { libraryId } = req.body;

        const library = await Library.findById(libraryId);
        if (!library) return res.status(404).json({ msg: "Library not found" });

        const count = await syncLibrarySeats(library);

        res.json({
            success: true,
            msg: `Successfully generated ${count} seats for ${library.libraryName}`
        });

    } catch (err) {
        console.error(err);
        res.status(500).send("Server Error");
    }
};

// ============================================
// LIBRARY OWNER - USER ANALYTICS ENDPOINTS
// ============================================


const getLibraryUsers = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { libraryId } = req.params;

        // Find the library
        const library = await Library.findById(libraryId)
            .select('ownerId plans libraryName timezone')
            .lean();
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        // Permission check: Only library owner, admin, or co-admin can view users
        const isOwner = library.ownerId.toString() === userId.toString();

        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to view library users"
            });
        }

        // Pagination & Filtering
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        const searchQuery = req.query.search || '';
        const statusFilter = req.query.status; // 'active', 'expired', 'cancelled', 'all'
        const sortBy = req.query.sortBy || 'createdAt'; // 'name', 'createdAt', 'lastSeen'
        const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;

        let subscriptionFilter = { libraryId };

        if (statusFilter && statusFilter !== 'all') {
            subscriptionFilter.status = statusFilter;
        }

        const subscriptions = await Subscription.find(subscriptionFilter)
            .select('userId planId planName startDate expiryDate status pricePaid gracePeriodAllowed graceDaysAllowed graceDaysUsed graceStartDate accessMode shift dailyQuotaMinutes createdAt')
            .populate('userId', 'name email phone avatar createdAt')
            .lean();

        if (!subscriptions || subscriptions.length === 0) {
            return res.status(200).json({
                message: "No users found for this library",
                users: [],
                summary: {
                    totalUsers: 0,
                    activeSubscriptions: 0,
                    expiredSubscriptions: 0,
                    cancelledSubscriptions: 0
                },
                pagination: {
                    total: 0,
                    totalPages: 0,
                    currentPage: page,
                    hasNextPage: false,
                    hasPrevPage: false
                }
            });
        }

        // Filter out orphaned subscriptions (where userId is null due to deleted user)
        const validSubscriptions = subscriptions.filter(sub => sub.userId);

        // Build unique userId map & apply search filter (O(1) Set lookup)
        let matchingSubs = validSubscriptions;
        if (searchQuery) {
            const escapeRgx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const searchFilter = new RegExp(escapeRgx(searchQuery), 'i');
            matchingSubs = validSubscriptions.filter(sub =>
                searchFilter.test(sub.userId.name) ||
                searchFilter.test(sub.userId.email) ||
                (sub.userId.phone && searchFilter.test(sub.userId.phone))
            );
        }

        const uniqueUserIdMap = new Map();
        for (const sub of matchingSubs) {
            const uidStr = sub.userId._id.toString();
            if (!uniqueUserIdMap.has(uidStr)) {
                uniqueUserIdMap.set(uidStr, sub.userId._id);
            }
        }
        const uniqueUserIds = Array.from(uniqueUserIdMap.values());

        // If search filtered everything out
        if (uniqueUserIds.length === 0 && searchQuery) {
            return res.status(200).json({
                message: "No users matching search found",
                users: [],
                summary: {
                    totalUsers: validSubscriptions.length,
                    activeSubscriptions: validSubscriptions.filter(s => s.status === 'active').length,
                    expiredSubscriptions: validSubscriptions.filter(s => s.status === 'expired').length,
                    cancelledSubscriptions: validSubscriptions.filter(s => s.status === 'cancelled').length
                },
                pagination: {
                    total: 0,
                    totalPages: 0,
                    currentPage: page,
                    hasNextPage: false,
                    hasPrevPage: false
                }
            });
        }

        // Compute library-specific join date; reuse already-fetched subs when statusFilter === 'all'
        const joinDateMap = new Map();
        const needsJoinAggregate = Boolean(statusFilter && statusFilter !== 'all');
        if (!needsJoinAggregate) {
            for (const sub of validSubscriptions) {
                const uidStr = sub.userId._id.toString();
                if (!uniqueUserIdMap.has(uidStr)) continue;
                const candidate = sub.createdAt || sub.startDate;
                const prev = joinDateMap.get(uidStr);
                if (candidate && (!prev || new Date(candidate) < new Date(prev))) {
                    joinDateMap.set(uidStr, candidate);
                }
            }
        }

        // Today's service date midnight in UTC (matching entryController.getServiceDateMidnight)
        const tz = library.timezone || 'Asia/Kolkata';
        const now = new Date();
        const localDateStr = now.toLocaleDateString('en-CA', { timeZone: tz });
        const [ly, lm, ld] = localDateStr.split('-').map(Number);
        const startOfToday = new Date(Date.UTC(ly, lm - 1, ld));
        const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);

        const [joinDateAgg, attendanceData, todayRecords] = await Promise.all([
            needsJoinAggregate
                ? Subscription.aggregate([
                    { $match: { libraryId: library._id, userId: { $in: uniqueUserIds } } },
                    {
                        $group: {
                            _id: '$userId',
                            firstJoinedAt: { $min: { $ifNull: ['$startDate', '$createdAt'] } },
                            firstSubCreatedAt: { $min: '$createdAt' }
                        }
                    }
                ])
                : Promise.resolve(null),
            Attendance.aggregate([
                { $match: { userId: { $in: uniqueUserIds }, libraryId: library._id } },
                {
                    $group: {
                        _id: '$userId',
                        totalSessions: { $sum: '$sessionCount' },
                        totalMinutes: { $sum: '$totalDurationToday' },
                        lastVisit: { $max: '$date' },
                        firstVisit: { $min: '$date' }
                    }
                }
            ]),
            Attendance.find({
                libraryId: library._id,
                userId: { $in: uniqueUserIds },
                date: { $gte: startOfToday, $lt: endOfToday }
            })
                .select('userId sessionCount totalDurationToday sessions.checkOutTime sessions.scheduledEnd')
                .lean()
        ]);

        if (joinDateAgg) {
            joinDateAgg.forEach(item => {
                joinDateMap.set(item._id.toString(), item.firstSubCreatedAt || item.firstJoinedAt);
            });
        }

        // Convert to map for easy lookup
        const attendanceMap = new Map();
        attendanceData.forEach(record => {
            attendanceMap.set(record._id.toString(), record);
        });

        const todayAttendanceMap = new Map();
        todayRecords.forEach(record => {
            const hasOngoing = record.sessions && record.sessions.some(s => !s.checkOutTime && (!s.scheduledEnd || new Date(s.scheduledEnd) > now));
            todayAttendanceMap.set(record.userId.toString(), {
                attendedToday: (record.sessionCount > 0 || (record.sessions && record.sessions.length > 0)),
                isCurrentlyInside: hasOngoing,
                totalMinutesToday: record.totalDurationToday || 0,
                sessionCountToday: record.sessionCount || 0
            });
        });

        // Pre-index library plans in O(1) Map
        const planMap = new Map((library.plans || []).map(p => [p._id.toString(), p]));

        // Group subscriptions by user to avoid duplicates
        const userMap = new Map();

        matchingSubs.forEach(sub => {
            const userIdStr = sub.userId._id.toString();
            const existingEntry = userMap.get(userIdStr);

            // Determine if we should use this subscription over the existing one
            // Priority: Active > Expired > Cancelled
            // Tie-breaker: Latest startDate
            let useThisSub = false;

            if (!existingEntry) {
                useThisSub = true;
            } else {
                const currentStatus = sub.status;
                const existingStatus = existingEntry.subscription.status;

                if (currentStatus === 'active' && existingStatus !== 'active') {
                    useThisSub = true;
                } else if (currentStatus === existingStatus) {
                    if (new Date(sub.startDate) > new Date(existingEntry.subscription.startDate)) {
                        useThisSub = true;
                    }
                }
            }

            if (useThisSub) {
                const attendance = attendanceMap.get(userIdStr) || {
                    totalSessions: 0,
                    totalMinutes: 0
                };

                const todayInfo = todayAttendanceMap.get(userIdStr);
                const isPresent = todayInfo ? (todayInfo.isCurrentlyInside || todayInfo.attendedToday) : false;
                const hasEverVisited = !!(attendance.lastVisit || (attendance.totalSessions && attendance.totalSessions > 0));

                const planDetails = sub.planId ? planMap.get(sub.planId.toString()) : null;

                userMap.set(userIdStr, {
                    userId: sub.userId._id,
                    userName: sub.userId.name,
                    email: sub.userId.email,
                    phone: sub.userId.phone || 'N/A',
                    avatar: sub.userId.avatar || '',
                    subscription: {
                        subscriptionId: sub._id,
                        planName: sub.planName || planDetails?.name || 'Unknown Plan',
                        planId: sub.planId,
                        startDate: sub.startDate,
                        expiryDate: sub.expiryDate,
                        status: sub.status,
                        pricePaid: sub.pricePaid,
                        gracePeriodAllowed: sub.gracePeriodAllowed,
                        graceDaysAllowed: sub.graceDaysAllowed,
                        graceDaysUsed: sub.graceDaysUsed,
                        graceStartDate: sub.graceStartDate,
                        // Shift fields
                        accessMode: sub.accessMode || 'DAILY_QUOTA',
                        shift: sub.shift || null,
                        dailyQuotaMinutes: sub.dailyQuotaMinutes || null
                    },
                    attendance: {
                        totalSessions: attendance.totalSessions || 0,
                        totalMinutesUsed: attendance.totalMinutes || 0,
                        totalHoursUsed: Math.round((attendance.totalMinutes || 0) / 60 * 100) / 100,
                        firstVisit: attendance.firstVisit || null,
                        lastVisit: attendance.lastVisit || null,
                        isPresentToday: isPresent,
                        isCurrentlyInside: todayInfo ? todayInfo.isCurrentlyInside : false,
                        presenceStatus: isPresent ? 'Present' : (hasEverVisited ? 'Absent' : 'No recent activity')
                    },
                    libraryJoinedAt: joinDateMap.get(userIdStr) || sub.createdAt || sub.startDate,
                    joinedAt: joinDateMap.get(userIdStr) || sub.createdAt || sub.startDate
                });
            }
        });

        const usersData = Array.from(userMap.values());

        // Apply sorting
        usersData.sort((a, b) => {
            let compareValue = 0;

            if (sortBy === 'name') {
                compareValue = a.userName.localeCompare(b.userName);
            } else if (sortBy === 'createdAt') {
                const dateA = new Date(a.joinedAt || 0);
                const dateB = new Date(b.joinedAt || 0);
                compareValue = dateA - dateB;
            } else if (sortBy === 'lastSeen') {
                const dateA = a.attendance.lastVisit ? new Date(a.attendance.lastVisit) : new Date(0);
                const dateB = b.attendance.lastVisit ? new Date(b.attendance.lastVisit) : new Date(0);
                compareValue = dateA - dateB;
            } else if (sortBy === 'sessionsCount') {
                compareValue = a.attendance.totalSessions - b.attendance.totalSessions;
            }

            return compareValue * sortOrder;
        });

        const total = usersData.length;
        const paginatedUsers = usersData.slice(skip, skip + limit);

        res.status(200).json({
            message: "Users retrieved successfully",
            users: paginatedUsers,
            summary: {
                totalUsers: total,
                activeSubscriptions: validSubscriptions.filter(s => s.status === 'active').length,
                expiredSubscriptions: validSubscriptions.filter(s => s.status === 'expired').length,
                cancelledSubscriptions: validSubscriptions.filter(s => s.status === 'cancelled').length
            },
            pagination: {
                total,
                totalPages: Math.ceil(total / limit),
                currentPage: page,
                hasNextPage: page * limit < total,
                hasPrevPage: page > 1
            }
        });

    } catch (error) {
        console.error('Error fetching library users:', error);
        res.status(500).json({
            message: 'Internal server error',
            error: error.message
        });
    }
};

// @desc    Get detailed analytics for a specific user in library
// @route   GET /api/library/:libraryId/user/:userId/analytics
const getUserAnalytics = async (req, res) => {
    try {
        const ownerId = req.user._id;
        const ownerRole = req.user.role;
        const { libraryId, userId } = req.params;

        // Verify library ownership
        const library = await Library.findById(libraryId)
            .select('ownerId plans')
            .lean();
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === ownerId.toString();
        if (ownerRole !== 'admin' && ownerRole !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to view user analytics"
            });
        }

        const Subscription = require('../models/Subscription');
        const Attendance = require('../models/Attendance');

        // Fetch user, subscriptions, and attendance in parallel (lean for speed)
        const [user, subscriptions, attendanceRecords] = await Promise.all([
            User.findById(userId).select('name email phone avatar createdAt').lean(),
            Subscription.find({ userId, libraryId }).sort({ createdAt: -1 }).lean(),
            Attendance.find({ userId, libraryId })
                .select('date sessionCount totalDurationToday sessions')
                .sort({ date: -1 })
                .lean()
        ]);

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        if (!subscriptions || subscriptions.length === 0) {
            return res.status(404).json({
                message: "This user has no subscription in this library"
            });
        }

        // Determine the "current" subscription (prioritize active, otherwise use the latest)
        let currentSubscription = subscriptions.find(sub => sub.status === 'active');
        if (!currentSubscription) {
            currentSubscription = subscriptions[0]; // fallback to the most recent one
        }

        // Calculate analytics
        const totalSessions = attendanceRecords.reduce((acc, record) => acc + record.sessionCount, 0);
        const totalMinutes = attendanceRecords.reduce((acc, record) => acc + (record.totalDurationToday || 0), 0);
        const totalHours = Math.round((totalMinutes / 60) * 100) / 100;

        // Average session duration
        const avgSessionDuration = totalSessions > 0 ? Math.round((totalMinutes / totalSessions) * 100) / 100 : 0;

        // Get latest 10 sessions
        const detailedSessions = [];
        attendanceRecords.forEach(record => {
            record.sessions.forEach(session => {
                if (session.checkOutTime) {
                    detailedSessions.push({
                        date: record.date,
                        seatNumber: session.seatNumber,
                        checkInTime: session.checkInTime,
                        checkOutTime: session.checkOutTime,
                        durationMinutes: session.durationMinutes,
                        sessionStatus: session.sessionStatus,
                        checkoutReason: session.checkoutReason
                    });
                }
            });
        });

        // Sort by date descending and take latest 10
        const latestSessions = detailedSessions
            .sort((a, b) => new Date(b.date) - new Date(a.date))
            .slice(0, 10);

        // Plan details
        const planDetails = library.plans?.find(p => p._id.toString() === currentSubscription.planId?.toString());

        // Determine today's presence for this user
        const startOfToday = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        startOfToday.setHours(0, 0, 0, 0);
        const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000);

        const todayRecord = attendanceRecords.find(r => {
            const rd = new Date(r.date);
            return rd >= startOfToday && rd < endOfToday;
        });

        const now = new Date();
        const isPresentToday = todayRecord ? (todayRecord.sessionCount > 0 || (todayRecord.sessions && todayRecord.sessions.length > 0)) : false;
        const isCurrentlyInside = todayRecord
            ? (todayRecord.sessions && todayRecord.sessions.some(s => !s.checkOutTime && (!s.scheduledEnd || new Date(s.scheduledEnd) > now)))
            : false;
        const presenceStatus = isPresentToday ? 'Present' : (attendanceRecords.length > 0 ? 'Absent' : 'No recent activity');

        // Format subscription history
        const subscriptionHistory = subscriptions.map(sub => {
            const plan = library.plans.find(p => p._id.toString() === sub.planId.toString());
            return {
                _id: sub._id,
                planName: sub.planName || plan?.name || 'Unknown Plan',
                planId: sub.planId,
                startDate: sub.startDate,
                expiryDate: sub.expiryDate,
                status: sub.status,
                pricePaid: sub.pricePaid,
                gracePeriodAllowed: sub.gracePeriodAllowed,
                graceDaysAllowed: sub.graceDaysAllowed,
                graceDaysUsed: sub.graceDaysUsed,
                graceStartDate: sub.graceStartDate,
                accessMode: sub.accessMode || 'DAILY_QUOTA',
                shift: sub.shift || null,
                dailyQuotaMinutes: sub.dailyQuotaMinutes || null
            };
        });

        const firstLibrarySub = subscriptions[subscriptions.length - 1];
        const libraryJoinedAt = firstLibrarySub?.createdAt || firstLibrarySub?.startDate || user.createdAt;

        res.status(200).json({
            message: "User analytics retrieved successfully",
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone || 'N/A',
                avatar: user.avatar || '',
                joinedAt: libraryJoinedAt,
                libraryJoinedAt
            },
            subscription: {
                subscriptionId: currentSubscription._id,
                planName: currentSubscription.planName || planDetails?.name || 'Unknown',
                planId: currentSubscription.planId,
                startDate: currentSubscription.startDate,
                expiryDate: currentSubscription.expiryDate,
                status: currentSubscription.status,
                pricePaid: currentSubscription.pricePaid,
                gracePeriodAllowed: currentSubscription.gracePeriodAllowed,
                graceDaysAllowed: currentSubscription.graceDaysAllowed,
                graceDaysUsed: currentSubscription.graceDaysUsed,
                graceStartDate: currentSubscription.graceStartDate,
                accessMode: currentSubscription.accessMode || 'DAILY_QUOTA',
                shift: currentSubscription.shift || null,
                dailyQuotaMinutes: currentSubscription.dailyQuotaMinutes || null,
                daysRemaining: currentSubscription.status === 'active'
                    ? Math.ceil((new Date(currentSubscription.expiryDate) - new Date()) / (1000 * 60 * 60 * 24))
                    : 0
            },
            subscriptionHistory,
            planDetails: {
                name: planDetails?.name || 'Unknown',
                hoursPerDay: planDetails?.hoursPerDay || 5,
                totalDays: planDetails?.totalDays || 30,
                price: planDetails?.price || 0
            },
            analytics: {
                totalSessions,
                totalMinutesUsed: totalMinutes,
                totalHoursUsed: totalHours,
                averageSessionDuration: avgSessionDuration,
                totalVisitDays: attendanceRecords.length,
                firstVisit: attendanceRecords.length > 0 ? attendanceRecords[attendanceRecords.length - 1].date : null,
                lastVisit: attendanceRecords.length > 0 ? attendanceRecords[0].date : null,
                isPresentToday,
                isCurrentlyInside,
                presenceStatus
            },
            presence: {
                isPresentToday,
                isCurrentlyInside,
                presenceStatus
            },
            recentSessions: latestSessions,
            allAttendance: attendanceRecords.map(record => ({
                date: record.date,
                sessionCount: record.sessionCount,
                totalDurationMinutes: record.totalDurationToday,
                sessions: record.sessions
            }))
        });

    } catch (error) {
        console.error('Error fetching user analytics:', error);
        res.status(500).json({
            message: 'Internal server error',
            error: error.message
        });
    }
};

// @desc    Get library statistics and insights (supports optional month & year for month-scoped charts)
// @route   GET /api/library/:libraryId/statistics
const getLibraryStatistics = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { libraryId } = req.params;

        const library = await Library.findById(libraryId)
            .select('ownerId libraryName totalSeats rating timezone')
            .lean();
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === userId.toString();
        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to library statistics"
            });
        }

        const Subscription = require('../models/Subscription');
        const Attendance = require('../models/Attendance');
        const Seat = require('../models/Seat');

        const tz = library.timezone || 'Asia/Kolkata';
        const now = new Date();
        const localDateStr = now.toLocaleDateString('en-CA', { timeZone: tz });
        const [curYear, curMonth, curDay] = localDateStr.split('-').map(Number);

        const targetYear = parseInt(req.query.year, 10) || curYear;
        const targetMonth = parseInt(req.query.month, 10) || curMonth;
        if (targetMonth < 1 || targetMonth > 12 || targetYear < 2000 || targetYear > 2100) {
            return res.status(400).json({ message: "Invalid month or year parameter" });
        }

        const monthPrefix = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
        const curMonthPrefix = `${curYear}-${String(curMonth).padStart(2, '0')}`;
        const isCurrentTargetMonth = targetYear === curYear && targetMonth === curMonth;

        const daysInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
        const monthStartUTC = new Date(Date.UTC(targetYear, targetMonth - 1, 1, 0, 0, 0, 0));
        const monthEndUTC = new Date(Date.UTC(targetYear, targetMonth - 1, daysInMonth, 23, 59, 59, 999));
        const todayUTC = new Date(Date.UTC(curYear, curMonth - 1, curDay));

        const [allSubscriptions, occupiedSeats, monthAttendanceRecords, separateTodayAttendance] = await Promise.all([
            Subscription.find({ libraryId })
                .select('status expiryDate pricePaid startDate createdAt')
                .lean(),
            Seat.countDocuments({ libraryId, status: 'Occupied' }),
            Attendance.find({
                libraryId,
                date: { $gte: monthStartUTC, $lte: monthEndUTC }
            })
                .select('date userId sessionCount totalDurationToday sessions.shiftCode sessions.shiftName sessions.accessMode sessions.checkInTime sessions.durationMinutes')
                .lean(),
            isCurrentTargetMonth
                ? Promise.resolve(null)
                : Attendance.find({ libraryId, date: todayUTC })
                    .select('userId sessionCount')
                    .lean()
        ]);

        // 1. Complete (All-Time) Membership Status Distribution — checks expiryDate accurately
        let activeSubscriptions = 0;
        let expiredSubscriptions = 0;
        let cancelledSubscriptions = 0;
        let allTimeRevenue = 0;
        let currentMonthRevenue = 0;
        let selectedMonthRevenue = 0;
        let selectedMonthSubscriptionsCount = 0;

        const monthRevenueMap = new Map();
        for (let d = 1; d <= daysInMonth; d++) {
            const key = `${monthPrefix}-${String(d).padStart(2, '0')}`;
            monthRevenueMap.set(key, 0);
        }

        for (const sub of allSubscriptions) {
            const price = Number(sub.pricePaid) || 0;
            allTimeRevenue += price;

            if (sub.status === 'cancelled') {
                cancelledSubscriptions += 1;
            } else if (sub.status === 'active' && sub.expiryDate && new Date(sub.expiryDate) > now) {
                activeSubscriptions += 1;
            } else {
                expiredSubscriptions += 1;
            }

            const subDateRaw = sub.startDate || sub.createdAt;
            if (subDateRaw) {
                const subDateKey = new Date(subDateRaw).toLocaleDateString('en-CA', { timeZone: tz });
                if (subDateKey.startsWith(curMonthPrefix)) {
                    currentMonthRevenue += price;
                }
                if (subDateKey.startsWith(monthPrefix)) {
                    selectedMonthRevenue += price;
                    selectedMonthSubscriptionsCount += 1;
                    monthRevenueMap.set(subDateKey, (monthRevenueMap.get(subDateKey) || 0) + price);
                }
            }
        }

        const monthlyRevenueSeries = Array.from(monthRevenueMap.entries()).map(([date, revenue]) => ({
            date,
            day: date.slice(8, 10),
            revenue
        }));

        // Preserve revenueByDate object for any consumers expecting it
        const revenueByDate = {};
        for (const [date, revenue] of monthRevenueMap.entries()) {
            if (revenue > 0) revenueByDate[date] = revenue;
        }

        // 2. Selected Month Attendance Chart + Shift Breakdown (single pass over monthAttendanceRecords)
        const dailyAttMap = new Map();
        for (let d = 1; d <= daysInMonth; d++) {
            const key = `${monthPrefix}-${String(d).padStart(2, '0')}`;
            dailyAttMap.set(key, {
                date: key,
                totalSessions: 0, // Unique visitors for that day (kept name for compatibility)
                totalCheckins: 0,
                totalDurationMinutes: 0
            });
        }

        const monthUniqueUsers = new Set();
        let monthTotalCheckins = 0;
        let monthTotalMinutes = 0;
        let monthActiveDays = 0;

        const shiftMap = new Map();
        const getShiftBucket = (key, code, name) => {
            if (!shiftMap.has(key)) {
                shiftMap.set(key, {
                    shiftCode: code,
                    shift: name,
                    usersSet: new Set(),
                    visits: 0,
                    studyMinutes: 0
                });
            }
            return shiftMap.get(key);
        };

        for (const rec of monthAttendanceRecords) {
            const dateKey = new Date(rec.date).toISOString().slice(0, 10);
            const uidStr = rec.userId ? rec.userId.toString() : null;
            const sessList = rec.sessions || [];
            const dayVisits = rec.sessionCount || sessList.length || 0;
            const dayMins = rec.totalDurationToday || 0;

            if (uidStr) monthUniqueUsers.add(uidStr);
            monthTotalCheckins += dayVisits;
            monthTotalMinutes += dayMins;

            const dayBucket = dailyAttMap.get(dateKey);
            if (dayBucket) {
                dayBucket.totalSessions += 1; // 1 Attendance doc = 1 unique visitor on that date
                dayBucket.totalCheckins += dayVisits;
                dayBucket.totalDurationMinutes += dayMins;
            }

            for (const sess of sessList) {
                const key = sess.shiftCode || (sess.accessMode === 'DAILY_QUOTA' ? '__DAILY_QUOTA__' : '__UNASSIGNED__');
                const code = sess.shiftCode || null;
                const name = sess.shiftName || (sess.accessMode === 'DAILY_QUOTA' ? 'Daily Quota' : 'Unassigned');
                const bucket = getShiftBucket(key, code, name);
                if (uidStr) bucket.usersSet.add(uidStr);
                if (sess.checkInTime) bucket.visits += 1;
                if (sess.durationMinutes) bucket.studyMinutes += sess.durationMinutes;
            }
        }

        const monthlyAttendanceChart = Array.from(dailyAttMap.values());
        for (const d of monthlyAttendanceChart) {
            if (d.totalSessions > 0) monthActiveDays += 1;
        }

        const monthlyShifts = Array.from(shiftMap.values())
            .map(s => ({
                shiftCode: s.shiftCode,
                shift: s.shift,
                visitors: s.usersSet.size,
                visits: s.visits,
                studyMinutes: s.studyMinutes
            }))
            .sort((a, b) => b.visitors - a.visitors || b.visits - a.visits);

        // 3. Today's attendance (reused from monthAttendanceRecords when viewing current month)
        const todayRecords = isCurrentTargetMonth
            ? monthAttendanceRecords.filter(r => new Date(r.date).toISOString().slice(0, 10) === localDateStr)
            : (separateTodayAttendance || []);

        const todayVisitors = new Set(todayRecords.map(a => a.userId.toString())).size;
        const todaySessions = todayRecords.reduce((acc, record) => acc + (record.sessionCount || 0), 0);

        const avgRating = library.rating?.averageRating || 0;
        const totalReviews = library.rating?.reviews?.length || 0;

        res.status(200).json({
            message: "Library statistics retrieved successfully",
            period: {
                month: targetMonth,
                year: targetYear,
                timezone: tz
            },
            library: {
                _id: library._id,
                name: library.libraryName,
                totalSeats: library.totalSeats,
                occupiedSeats,
                rating: avgRating,
                totalReviews
            },
            subscriptionMetrics: {
                totalSubscriptions: allSubscriptions.length,
                activeSubscriptions,
                expiredSubscriptions,
                cancelledSubscriptions,
                conversionRate: allSubscriptions.length > 0
                    ? `${Math.round((activeSubscriptions / allSubscriptions.length) * 100)}%`
                    : '0%'
            },
            financialMetrics: {
                totalRevenue: selectedMonthRevenue,
                selectedMonthRevenue,
                selectedMonthSubscriptionsCount,
                currentMonthRevenue,
                allTimeRevenue,
                averageRevenuePerSubscription: selectedMonthSubscriptionsCount > 0
                    ? Math.round((selectedMonthRevenue / selectedMonthSubscriptionsCount) * 100) / 100
                    : 0
            },
            attendanceMetrics: {
                today: {
                    visitors: todayVisitors,
                    sessions: todaySessions
                },
                selectedMonth: {
                    uniqueVisitors: monthUniqueUsers.size,
                    totalSessions: monthTotalCheckins,
                    totalMinutesUsed: monthTotalMinutes,
                    activeDays: monthActiveDays
                }
            },
            monthlyRevenueSeries,
            monthlyAttendanceChart,
            monthlyShifts,
            revenueByDate
        });

    } catch (error) {
        console.error('Error fetching library statistics:', error);
        res.status(500).json({
            message: 'Internal server error',
            error: error.message
        });
    }
};

// @desc    Update user contact info in a library
// @route   PUT /api/library/:libraryId/user/:userId/contact
const updateUserContactInfo = async (req, res) => {
    try {
        const ownerId = req.user._id;
        const ownerRole = req.user.role;
        const { libraryId, userId } = req.params;
        const { phone } = req.body;

        if (!phone) {
            return res.status(400).json({ message: "Phone number is required" });
        }

        // Verify library ownership
        const library = await Library.findById(libraryId);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === ownerId.toString();
        if (ownerRole !== 'admin' && ownerRole !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to update user details in this library"
            });
        }

        // Fetch user data
        const user = await User.findByIdAndUpdate(userId, { phone }, { new: true });
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        res.status(200).json({
            message: "User contact updated successfully",
            phone: user.phone
        });

    } catch (error) {
        console.error('Error updating user contact info:', error);
        res.status(500).json({
            message: 'Internal server error',
            error: error.message
        });
    }
};

// @desc    Remove a user completely from a library (Option 2: hard purge of subscriptions, release seats, clean studentDetails)
// @route   DELETE /api/library/:libraryId/user/:userId
const removeUserFromLibrary = async (req, res) => {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const callerId = req.user._id;
        const callerRole = req.user.role;
        const { libraryId, userId } = req.params;

        const library = await Library.findById(libraryId).session(session);
        if (!library) {
            await session.abortTransaction();
            session.endSession();
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === callerId.toString();
        const isAdmin = callerRole === 'admin' || callerRole === 'co-admin';

        if (!isAdmin && !isOwner) {
            await session.abortTransaction();
            session.endSession();
            return res.status(403).json({
                message: "Forbidden: You do not have permission to remove members from this library"
            });
        }

        // 1. Release any seat currently occupied by this user in this library
        await Seat.updateMany(
            { libraryId, currentOccupant: userId },
            {
                $set: {
                    status: 'Available',
                    currentOccupant: null,
                    occupiedSince: null,
                    expectedEndTime: null
                }
            },
            { session }
        );

        // 2. Remove recurring reservations for this user from seats in this library
        await Seat.updateMany(
            { libraryId, 'reservations.userId': userId },
            {
                $pull: { reservations: { userId } }
            },
            { session }
        );

        // 3. Close any ongoing attendance sessions for this user in this library
        const openAttendanceDocs = await Attendance.find({
            userId,
            libraryId,
            'sessions.checkOutTime': null
        }).session(session);

        const now = new Date();
        for (const doc of openAttendanceDocs) {
            let modified = false;
            for (const sess of doc.sessions) {
                if (!sess.checkOutTime) {
                    sess.checkOutTime = now;
                    sess.sessionStatus = 'checked_out';
                    sess.checkoutReason = 'user_removed';
                    if (sess.checkInTime) {
                        sess.durationMinutes = Math.max(0, Math.round((now - new Date(sess.checkInTime)) / 60000));
                    }
                    modified = true;
                }
            }
            if (modified) {
                doc.totalDurationToday = doc.sessions.reduce((acc, s) => acc + (s.durationMinutes || 0), 0);
                doc.sessionCount = doc.sessions.filter(s => !!s.checkOutTime).length;
                await doc.save({ session });
            }
        }

        // 4. Hard delete all subscriptions for this user in this library
        const deleteResult = await Subscription.deleteMany(
            { userId, libraryId },
            { session }
        );

        // 5. Clear studentDetails currentSubscription and assignedSeat if they belonged to this library
        const user = await User.findById(userId).session(session);
        if (user && user.studentDetails) {
            let shouldSave = false;
            if (
                user.studentDetails.currentSubscription &&
                user.studentDetails.currentSubscription.libraryId &&
                user.studentDetails.currentSubscription.libraryId.toString() === libraryId.toString()
            ) {
                user.studentDetails.currentSubscription = null;
                shouldSave = true;
            }
            if (
                user.studentDetails.assignedSeat &&
                user.studentDetails.assignedSeat.seatId
            ) {
                const seatDoc = await Seat.findById(user.studentDetails.assignedSeat.seatId).session(session);
                if (seatDoc && seatDoc.libraryId.toString() === libraryId.toString()) {
                    user.studentDetails.assignedSeat = null;
                    shouldSave = true;
                }
            }
            if (shouldSave) {
                await user.save({ session });
            }
        }

        if (typeof authMiddleware.invalidateUserCache === 'function') {
            authMiddleware.invalidateUserCache(userId);
        }

        await session.commitTransaction();

        res.status(200).json({
            success: true,
            message: "User successfully removed from library",
            deletedSubscriptions: deleteResult.deletedCount
        });

    } catch (error) {
        await session.abortTransaction();
        console.error('Error removing user from library:', error);
        res.status(500).json({
            success: false,
            message: "Failed to remove user from library",
            error: error.message
        });
    } finally {
        session.endSession();
    }
};
// @desc    Get detailed attendance chart data for a specific month
// @route   GET /api/library/:libraryId/attendance-chart
const getLibraryAttendanceChart = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { libraryId } = req.params;
        const { month, year } = req.query;

        // Basic validation
        if (!month || !year) {
            return res.status(400).json({ message: "Month and year are required query parameters" });
        }

        const monthNum = parseInt(month, 10);
        const yearNum = parseInt(year, 10);
        if (!monthNum || !yearNum || monthNum < 1 || monthNum > 12) {
            return res.status(400).json({ message: "Valid month and year are required query parameters" });
        }

        const library = await Library.findById(libraryId).select('ownerId').lean();
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === userId.toString();
        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({
                message: "Forbidden: You do not have access to library statistics"
            });
        }

        const Attendance = require('../models/Attendance');

        // Attendance.date is stored as UTC midnight representing YYYY-MM-DD in library timezone
        const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
        const startDate = new Date(Date.UTC(yearNum, monthNum - 1, 1, 0, 0, 0, 0));
        const endDate = new Date(Date.UTC(yearNum, monthNum - 1, daysInMonth, 23, 59, 59, 999));

        // Fetch attendance records for this library within the date range
        const attendanceRecords = await Attendance.find({
            libraryId,
            date: { $gte: startDate, $lte: endDate }
        }).select('date totalDurationToday').lean();

        // Initialize a map for all days in the month
        const dailyDataMap = new Map();
        const monthPrefix = `${yearNum}-${String(monthNum).padStart(2, '0')}`;

        for (let i = 1; i <= daysInMonth; i++) {
            const dateStr = `${monthPrefix}-${String(i).padStart(2, '0')}`;
            dailyDataMap.set(dateStr, {
                date: dateStr,
                totalSessions: 0,
                totalDurationMinutes: 0
            });
        }

        // Aggregate data
        attendanceRecords.forEach(record => {
            const dateStr = new Date(record.date).toISOString().split('T')[0];
            if (dailyDataMap.has(dateStr)) {
                const dayData = dailyDataMap.get(dateStr);
                // 1 Record = 1 Unique User per Day (due to compound index on Attendance)
                dayData.totalSessions += 1; 
                dayData.totalDurationMinutes += record.totalDurationToday || 0;
            }
        });

        // Convert map to array and sort by date
        const chartData = Array.from(dailyDataMap.values()).sort((a, b) => new Date(a.date) - new Date(b.date));

        res.status(200).json({
            success: true,
            message: "Attendance chart data retrieved successfully",
            chartData
        });

    } catch (error) {
        console.error('Error fetching attendance chart data:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

// @desc    Get shift attendance analytics for a specific day
// @route   GET /api/library/:libraryId/attendance-shifts
// Computes time-range entry buckets (6-11 AM, 11-4 PM, 4-9 PM, 9 PM-6 AM) in library timezone
// for the 4-way radar chart, while preserving detailed shift-code metrics in `shifts`.
const getLibraryShiftAnalytics = async (req, res) => {
    try {
        const userId = req.user._id;
        const role   = req.user.role;
        const { libraryId } = req.params;
        const { date } = req.query; // YYYY-MM-DD format

        if (!date) {
            return res.status(400).json({ message: 'Date query parameter is required (YYYY-MM-DD)' });
        }

        const library = await Library.findById(libraryId);
        if (!library) return res.status(404).json({ message: 'Library not found' });

        const isOwner = library.ownerId.toString() === userId.toString();
        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({ message: 'Forbidden: You do not have access to library statistics' });
        }

        const tz = library.timezone || 'Asia/Kolkata';

        // Service-date bucket: midnight UTC representing YYYY-MM-DD in library timezone
        const [yStr, mStr, dStr] = date.split('-').map(Number);
        const serviceDate = new Date(Date.UTC(yStr, mStr - 1, dStr));

        // Fetch all attendance records whose service-date bucket matches
        const attendanceRecords = await Attendance.find({
            libraryId,
            date: serviceDate
        }).lean();

        // ── Build shift-keyed metrics (preserved for detailed consumers) ──────
        const shiftMap = new Map();
        const UNASSIGNED_KEY = '__DAILY_QUOTA__';

        const getOrCreate = (key, code, name) => {
            if (!shiftMap.has(key)) {
                shiftMap.set(key, {
                    shiftCode:       code,
                    shiftName:       name,
                    assignedUsers:   new Set(),
                    attendedUsers:   new Set(),
                    currentlyInside: new Set(),
                    pendingCheckout: new Set(),
                    totalVisits:     0,
                    studyMinutes:    0
                });
            }
            return shiftMap.get(key);
        };

        // ── Build 4 time-range entry buckets (in library timezone) ────────────
        const timeSlots = {
            MORNING:   { users: new Set(), entries: 0 }, // 6 AM - 11 AM  (Left)
            AFTERNOON: { users: new Set(), entries: 0 }, // 11 AM - 4 PM  (Top)
            EVENING:   { users: new Set(), entries: 0 }, // 4 PM - 9 PM   (Right)
            NIGHT:     { users: new Set(), entries: 0 }  // 9 PM - 6 AM   (Bottom)
        };
        const dayAttendedUsers = new Set();
        const hourFormatter = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            hour: 'numeric',
            hour12: false
        });

        attendanceRecords.forEach(record => {
            const userIdStr = record.userId.toString();
            (record.sessions || []).forEach(sess => {
                const key  = sess.shiftCode || UNASSIGNED_KEY;
                const code = sess.shiftCode || null;
                const name = sess.shiftName || (sess.accessMode === 'DAILY_QUOTA' ? 'Daily Quota' : 'Unassigned');
                const bucket = getOrCreate(key, code, name);

                bucket.assignedUsers.add(userIdStr);

                if (sess.checkInTime) {
                    bucket.attendedUsers.add(userIdStr);
                    bucket.totalVisits++;
                    dayAttendedUsers.add(userIdStr);

                    const hourPart = hourFormatter.formatToParts(new Date(sess.checkInTime))
                        .find(p => p.type === 'hour')?.value;
                    const checkInHour = Number(hourPart ?? 0) % 24;

                    if (checkInHour >= 6 && checkInHour < 11) {
                        timeSlots.MORNING.users.add(userIdStr);
                        timeSlots.MORNING.entries++;
                    } else if (checkInHour >= 11 && checkInHour < 16) {
                        timeSlots.AFTERNOON.users.add(userIdStr);
                        timeSlots.AFTERNOON.entries++;
                    } else if (checkInHour >= 16 && checkInHour < 21) {
                        timeSlots.EVENING.users.add(userIdStr);
                        timeSlots.EVENING.entries++;
                    } else {
                        timeSlots.NIGHT.users.add(userIdStr);
                        timeSlots.NIGHT.entries++;
                    }
                }

                if (sess.sessionStatus === 'open') {
                    bucket.currentlyInside.add(userIdStr);
                    // Expired window but not yet checked out
                    if (sess.scheduledEnd && new Date(sess.scheduledEnd) < new Date()) {
                        bucket.pendingCheckout.add(userIdStr);
                    }
                }

                if (sess.durationMinutes) {
                    bucket.studyMinutes += sess.durationMinutes;
                }
            });
        });

        // ── Serialise and compute totals ──────────────────────────────────────
        const shifts = [];
        shiftMap.forEach((v) => {
            shifts.push({
                shiftCode:              v.shiftCode,
                shiftName:              v.shiftName,
                assignedCount:          v.assignedUsers.size,
                uniqueAttendedCount:    v.attendedUsers.size,
                totalVisits:            v.totalVisits,
                currentlyInsideCount:   v.currentlyInside.size,
                pendingCheckoutCount:   v.pendingCheckout.size,
                studyMinutes:           v.studyMinutes
            });
        });

        // 4-point time-range radar data ordered: Left (6-11) -> Top (11-4) -> Right (4-9) -> Bottom (9-6)
        const chartData = [
            {
                shift: '6–11 AM',
                label: 'Morning',
                timeRange: '6:00 AM – 11:00 AM',
                direction: 'left',
                visitors: timeSlots.MORNING.users.size,
                entries: timeSlots.MORNING.entries
            },
            {
                shift: '11–4 PM',
                label: 'Afternoon',
                timeRange: '11:00 AM – 4:00 PM',
                direction: 'top',
                visitors: timeSlots.AFTERNOON.users.size,
                entries: timeSlots.AFTERNOON.entries
            },
            {
                shift: '4–9 PM',
                label: 'Evening',
                timeRange: '4:00 PM – 9:00 PM',
                direction: 'right',
                visitors: timeSlots.EVENING.users.size,
                entries: timeSlots.EVENING.entries
            },
            {
                shift: '9–6 AM',
                label: 'Night',
                timeRange: '9:00 PM – 6:00 AM',
                direction: 'bottom',
                visitors: timeSlots.NIGHT.users.size,
                entries: timeSlots.NIGHT.entries
            }
        ];

        const totalVisitors = dayAttendedUsers.size;

        res.status(200).json({
            success: true,
            message: 'Shift analytics retrieved successfully',
            date,
            shifts,
            chartData,
            totalVisitors
        });

    } catch (error) {
        console.error('Error fetching shift analytics:', error);
        res.status(500).json({ success: false, message: 'Internal server error', error: error.message });
    }
};

// @desc    Get detailed user attendance for a specific day
// @route   GET /api/library/:libraryId/attendance-day-details
const getLibraryAttendanceDayDetails = async (req, res) => {
    try {
        const userId = req.user._id;
        const role = req.user.role;
        const { libraryId } = req.params;
        const { date } = req.query; // YYYY-MM-DD

        if (!date) {
            return res.status(400).json({ message: "Date query parameter is required (YYYY-MM-DD)" });
        }

        const library = await Library.findById(libraryId);
        if (!library) {
            return res.status(404).json({ message: "Library not found" });
        }

        const isOwner = library.ownerId.toString() === userId.toString();
        if (role !== 'admin' && role !== 'co-admin' && !isOwner) {
            return res.status(403).json({ message: "Forbidden: You do not have access" });
        }

        const Attendance = require('../models/Attendance');
        const Subscription = require('../models/Subscription');

        // Sync local UTC mapping with charting endpoint
        const targetStartDate = new Date(`${date}T00:00:00.000Z`);
        const targetEndDate = new Date(`${date}T23:59:59.999Z`);

        // Fetch attendance records and populate user details
        const records = await Attendance.find({ 
            libraryId, 
            date: { $gte: targetStartDate, $lte: targetEndDate } 
        }).populate('userId', 'name email avatar phone');

        const validRecords = records.filter(r => r.userId); // filter out deleted users
        const userIds = validRecords.map(r => r.userId._id);

        // Fetch active subscriptions to get plan information
        const subscriptions = await Subscription.find({
            libraryId,
            userId: { $in: userIds },
            status: 'active'
        });

        // Map sub by userId
        const subMap = new Map();
        subscriptions.forEach(sub => {
            subMap.set(sub.userId.toString(), sub);
        });

        // Format data
        const detailedUsers = validRecords.map(record => {
            const uidStr = record.userId._id.toString();
            const sub = subMap.get(uidStr);

            // Build session details
            const sessionDetails = [];
            if (record.sessions) {
                record.sessions.forEach(session => {
                    if (session.checkInTime) {
                        const inTime = new Date(session.checkInTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
                        const outTime = session.checkOutTime 
                            ? new Date(session.checkOutTime).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) 
                            : 'On Seat Now';
                        const seatNumber = session.seatNumber || 'N/A';
                        sessionDetails.push({
                            inTime,
                            outTime,
                            seatNumber,
                            shiftCode: session.shiftCode || null,
                            shiftName: session.shiftName || null,
                            sessionStatus: session.sessionStatus || (session.checkOutTime ? 'closed' : 'open'),
                            checkoutReason: session.checkoutReason || null,
                            scheduledStart: session.scheduledStart || null,
                            scheduledEnd: session.scheduledEnd || null
                        });
                    }
                });
            }

            return {
                id: uidStr,
                name: record.userId.name,
                email: record.userId.email,
                avatar: record.userId.avatar || '',
                phone: record.userId.phone || 'N/A',
                planName: sub ? (sub.planName || 'Active Plan') : 'No Active Plan',
                accessMode: sub ? (sub.accessMode || 'DAILY_QUOTA') : null,
                shift: sub?.shift || null,
                totalSessions: record.sessionCount,
                totalMinutes: record.totalDurationToday || 0,
                sessions: sessionDetails
            };
        });

        res.status(200).json({
            success: true,
            message: "Day details retrieved successfully",
            date,
            users: detailedUsers
        });

    } catch (error) {
        console.error('Error fetching attendance day details:', error);
        res.status(500).json({
            success: false,
            message: 'Internal server error',
            error: error.message
        });
    }
};

module.exports = {
    addLibrary,
    updateLibrary,
    getAllLibraries,
    getLibraryById,
    getMyLibraries,
    getNearbyLibraries,
    deleteLibrary,
    toggleLibraryStatus,
    rateLibrary,
    deleteReview,
    regenerateQRCode,
    generateSeatsForLibrary,
    getLibraryUsers,
    getUserAnalytics,
    getLibraryStatistics,
    updateUserContactInfo,
    removeUserFromLibrary,
    getLibraryAttendanceChart,
    getLibraryShiftAnalytics,
    getLibraryAttendanceDayDetails
};
