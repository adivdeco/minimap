const mongoose = require('mongoose');
const User = require('../models/User');
const PendingUser = require('../models/PendingUser');
const bcrypt = require('bcryptjs');
const validateuser = require('../utils/validators');
const jwt = require('jsonwebtoken');
const authMiddleware = require('../middleware/authMiddleware');

const { sendVerificationEmail } = require('../utils/emailService');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error("FATAL: JWT_SECRET environment variable is not set. Server cannot start.");
const JWT_EXPIRY = 60 * 60 * 24 * 7; // 7 days

// Cookie options
const getCookieOptions = () => {
    return {
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
        expires: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // explicitly ensure browsers do not treat this as a session cookie
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: process.env.NODE_ENV === 'production' ? 'None' : 'Lax',
        path: '/'
    };
};

// @desc    Register new user
// @route   POST /api/auth/register
const registerUser = async (req, res) => {
    try {
        validateuser(req.body);

        const { name, email, password } = req.body;

        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({
                message: "Email is already registered, try with different email"
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        // Generate 6-digit OTP
        const otp = Math.floor(100000 + Math.random() * 900000).toString();

        // Store in PendingUser collection
        await PendingUser.deleteOne({ email }); // Clear invalid/expired attempts

        await PendingUser.create({
            name,
            email,
            password: hashedPassword,
            otp,
            otpExpiry: new Date(Date.now() + 10 * 60 * 1000), // redundant with TTL but good for logic
            avatar: `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(name)}`
        });

        // Send OTP via email
        try {
            await sendVerificationEmail(email, otp);
        } catch (emailError) {
            console.error("Failed to send verification email:", emailError);
        }

        res.status(200).json({
            success: true,
            message: "OTP sent to email. Please verify to complete registration.",
            email: email
        });

    } catch (error) {
        console.error('Error in registerUser:', error);
        res.status(500).json({ message: error.message || 'Internal server error' });
    }
};

// @desc    Verify Email OTP
// @route   POST /api/auth/verify-email
const verifyEmail = async (req, res) => {
    try {
        const { email, otp } = req.body;

        if (!email || !otp) {
            return res.status(400).json({ message: "Email and OTP are required" });
        }

        const pendingUser = await PendingUser.findOne({ email });

        if (!pendingUser) {
            return res.status(400).json({ message: "Registration session expired or invalid. Please register again." });
        }

        if (pendingUser.otp !== otp) {
            return res.status(400).json({ message: "Invalid OTP" });
        }

        // Create actual User
        const user = await User.create({
            name: pendingUser.name,
            email: pendingUser.email,
            password: pendingUser.password,
            role: 'User',
            loginProvider: 'local',
            avatar: pendingUser.avatar,
            emailVerified: true
        });

        // Delete pending record
        await PendingUser.deleteOne({ email });

        // Generate Token
        const token = jwt.sign(
            { userId: user._id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRY }
        );

        const options = getCookieOptions();
        res.cookie('token', token, options);

        res.status(200).json({
            success: true,
            message: "Email verified & Account created successfully",
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                avatar: user.avatar
            }
        });

    } catch (error) {
        console.error('Error in verifyEmail:', error);
        if (error.code === 11000) {
            return res.status(400).json({ message: "Email already registered." });
        }
        res.status(500).json({ message: 'Internal server error' });
    }
};

// @desc    Login user
// @route   POST /api/auth/login
const loginUser = async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                error: "Email and password are required",
                field: !email ? "email" : "password"
            });
        }

        // IMPORTANT: Must select('+password') because password has select: false in schema
        const user = await User.findOne({ email }).select('+password')
            .populate({
                path: 'studentDetails.currentSubscription.libraryId',
                select: 'libraryName location isActive'
            })
            .populate({
                path: 'studentDetails.currentSubscription.subscriptionId',
                select: 'planId planName pricePaid status startDate expiryDate',
                populate: {
                    path: 'planId',
                    model: 'Plan',
                    select: 'name durationInDays'
                }
            });

        if (!user) {
            return res.status(401).json({
                success: false,
                error: "No account found with this email",
                field: "email"
            });
        }

        if (user.isLocked) {
            return res.status(403).json({
                success: false,
                error: "Your account has been suspended by system administrators. Please contact support."
            });
        }

        // Check verification status (skip for admins/pre-verified users if needed, 
        // but strictly enforcing it for security)
        // Feature implementation date approx: 2026-02-19T22:00:00.000Z
        const VERIFICATION_CUTOFF_DATE = new Date('2026-02-19T22:00:00.000Z');

        if (
            (user.loginProvider === 'local' || user.loginProvider === 'email') &&
            !user.emailVerified &&
            (user.createdAt && new Date(user.createdAt) > VERIFICATION_CUTOFF_DATE)
        ) {
            return res.status(403).json({
                success: false,
                error: "Email not verified. Please verify your email.",
                notVerified: true, // Flag for frontend
                email: email
            });
        }

        // Check if user logged in with social provider (not local/email)
        // const isLocalProvider = user.loginProvider !== 'local' || user.loginProvider === 'email';
        if (!user.password) {
            return res.status(401).json({
                success: false,
                error: "This account uses Google login. Please use Google to sign in.",
                field: "password"
            });
        }

        const match = await bcrypt.compare(password, user.password);

        if (!match) {
            return res.status(401).json({
                success: false,
                error: "Incorrect password",
                field: "password"
            });
        }

        const token = jwt.sign(
            { userId: user._id, email: email, role: user.role },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRY }
        );

        const options = getCookieOptions();
        res.cookie('token', token, options);

        res.status(200).json({
            success: true,
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                avatar: user.avatar || '',
                studentDetails: user.studentDetails,
                createdAt: user.createdAt
            },
            message: "Login successful"
        });

    } catch (error) {
        console.error('Error in loginUser:', error);
        res.status(500).json({
            success: false,
            error: "An unexpected error occurred during login"
        });
    }
};

// @desc    Social/Google login
// @route   POST /api/auth/google
const { OAuth2Client } = require('google-auth-library');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "dummy_client_id";
const client = new OAuth2Client(GOOGLE_CLIENT_ID);

if (!process.env.GOOGLE_CLIENT_ID) {
    console.warn("WARNING: GOOGLE_CLIENT_ID is not set in .env. Google Auth will not work.");
}

const socialLogin = async (req, res) => {
    try {
        const { credential, clientId, auth0User } = req.body;

        let email, name, picture, googleId, email_verified;

        if (auth0User) {
            // AUTH0 FLOW
            email = auth0User.email;
            name = auth0User.name;
            picture = auth0User.picture;
            googleId = auth0User.sub; // Auth0 sub is unique ID (e.g., "google-oauth2|123456")
            email_verified = auth0User.email_verified;
        } else if (credential) {
            // GOOGLE DIRECT FLOW
            const ticket = await client.verifyIdToken({
                idToken: credential,
                audience: process.env.GOOGLE_CLIENT_ID,
            });
            const payload = ticket.getPayload();
            email = payload.email;
            name = payload.name;
            picture = payload.picture;
            googleId = `google|${payload.sub}`;
            email_verified = payload.email_verified;
        } else {
            return res.status(400).json({ message: "No credential or user data provided" });
        }

        let user = await User.findOne({
            $or: [{ auth0Id: googleId }, { email: email }]
        });

        if (user) {
            // Update existing user with Google/Auth0 info if missing
            if (!user.auth0Id) {
                user.auth0Id = googleId;
                user.loginProvider = 'google'; // or 'auth0'
                if (!user.avatar && picture) user.avatar = picture;
                await user.save();
            }
        } else {
            // Create new user
            user = await User.create({
                name,
                email,
                auth0Id: googleId,
                avatar: picture || `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(name)}`,
                loginProvider: 'google',
                role: 'User',
                password: await bcrypt.hash(Math.random().toString(36), 10), // Random password
                emailVerified: email_verified
            });
        }

        const token = jwt.sign(
            { userId: user._id, email: user.email, role: user.role },
            JWT_SECRET,
            { expiresIn: JWT_EXPIRY }
        );

        const options = getCookieOptions();
        res.cookie('token', token, options);

        res.status(200).json({
            success: true,
            message: "Social login successful",
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                avatar: user.avatar
            }
        });

    } catch (error) {
        console.error('Error in socialLogin:', error);
        res.status(401).json({ message: 'Authentication failed', error: error.message });
    }
};

// @desc    Logout user
// @route   POST /api/auth/logout
const logoutUser = async (req, res) => {
    try {
        const options = getCookieOptions();
        // Set expires to the past and remove maxAge to clear the cookie
        res.cookie('token', null, {
            ...options,
            expires: new Date(0),
            maxAge: 0
        });

        res.status(200).json({
            success: true,
            message: "Logout successful"
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            error: "Error: " + err.message
        });
    }
};

// @desc    Check if user is logged in
// @route   GET /api/auth/check-session
const checkSession = async (req, res) => {
    try {
        const token = req.cookies.token;

        if (!token) {
            return res.status(200).json({ user: null });
        }

        const decoded = jwt.verify(token, JWT_SECRET);
        const user = await User.findById(decoded.userId)
            .select('-password')
            .populate({
                path: 'studentDetails.currentSubscription.libraryId',
                select: 'libraryName location isActive'
            })
            .populate({
                path: 'studentDetails.currentSubscription.subscriptionId',
                select: 'planId planName pricePaid status startDate expiryDate',
                populate: {
                    path: 'planId',
                    model: 'Plan',
                    select: 'name durationInDays'
                }
            });

        if (!user) {
            return res.status(200).json({ user: null });
        }

        res.status(200).json({ user });
    } catch (error) {
        res.status(200).json({ user: null });
    }
};

// @desc    Get all users (Admin/Co-Admin only)
// @route   GET /api/auth/users
const allUsers = async (req, res) => {
    try {
        const role = req.user.role;

        if (role !== 'co-admin' && role !== 'admin') {
            return res.status(403).json({
                message: "Forbidden: You do not have access to view all users"
            });
        }

        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        // Filter options
        const filter = {};
        if (req.query.role) filter.role = req.query.role;
        if (req.query.search) {
            const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const safePattern = new RegExp(escapeRegex(req.query.search), 'i');
            filter.$or = [
                { name: safePattern },
                { email: safePattern }
            ];
        }

        const totalUsers = await User.countDocuments(filter);
        const users = await User.find(filter)
            .select('-password')
            .populate('studentDetails.currentSubscription.libraryId', 'libraryName')
            .populate('studentDetails.assignedSeat.seatId', 'seatNumber category')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit);

        res.status(200).json({
            message: "Users retrieved successfully",
            users,
            pagination: {
                total: totalUsers,
                totalPages: Math.ceil(totalUsers / limit),
                currentPage: page,
                hasNextPage: page * limit < totalUsers,
                hasPrevPage: page > 1
            }
        });

    } catch (error) {
        console.error('Error fetching users:', error);
        res.status(500).json({ message: 'Internal server error', error: error.message });
    }
};

// @desc    Update user (Admin/Co-Admin only)
// @route   PUT /api/auth/users/:id
const updateUser = async (req, res) => {
    try {
        const callerRole = req.user.role;

        if (callerRole !== 'co-admin' && callerRole !== 'admin') {
            return res.status(403).json({
                message: "Forbidden: You do not have access to update users"
            });
        }

        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({ message: 'Invalid user ID' });
        }

        const existingUser = await User.findById(id)
            .select('role studentDetails libraryOwnerDetails')
            .lean();
        if (!existingUser) {
            return res.status(404).json({ message: 'User not found' });
        }

        if (callerRole === 'co-admin' && existingUser.role === 'admin') {
            return res.status(403).json({
                message: 'Forbidden: Co-admin cannot modify an admin account'
            });
        }

        const body = req.body || {};

        // Only admin can change roles
        if (body.role && body.role !== existingUser.role && callerRole !== 'admin') {
            return res.status(403).json({
                message: 'Forbidden: Only admin can change user roles'
            });
        }

        const setFields = {};

        // Allowed top-level scalar fields
        if (typeof body.name === 'string' && body.name.trim()) {
            setFields.name = body.name.trim();
        }
        if (typeof body.email === 'string' && body.email.trim()) {
            setFields.email = body.email.trim().toLowerCase();
        }
        if (body.phone !== undefined) {
            setFields.phone = typeof body.phone === 'string' ? body.phone.trim() : body.phone;
        }
        if (body.role && callerRole === 'admin') {
            setFields.role = body.role;
        }
        if (typeof body.avatar === 'string') {
            setFields.avatar = body.avatar;
        }
        if (typeof body.emailVerified === 'boolean') {
            setFields.emailVerified = body.emailVerified;
        }
        if (typeof body.isLocked === 'boolean') {
            setFields.isLocked = body.isLocked;
        }
        if (Array.isArray(body.addresses)) {
            setFields.addresses = body.addresses;
        }

        // Optional password reset by admin / co-admin (ignored when left blank)
        if (typeof body.password === 'string' && body.password.trim().length > 0) {
            if (body.password.length < 6) {
                return res.status(400).json({ message: 'Password must be at least 6 characters' });
            }
            setFields.password = await bcrypt.hash(body.password, 10);
        }

        // Safely flatten libraryOwnerDetails without wiping ownedLibraries or failing when parent is null
        if (body.libraryOwnerDetails && typeof body.libraryOwnerDetails === 'object') {
            const ownerDetails = body.libraryOwnerDetails;
            const ownerUpdates = {};
            if (ownerDetails.gstNumber !== undefined) {
                ownerUpdates.gstNumber = ownerDetails.gstNumber;
            }
            if (ownerDetails.businessPan !== undefined) {
                ownerUpdates.businessPan = ownerDetails.businessPan;
            }
            if (typeof ownerDetails.isVerified === 'boolean') {
                ownerUpdates.isVerified = ownerDetails.isVerified;
            }

            if (Object.keys(ownerUpdates).length > 0) {
                if (!existingUser.libraryOwnerDetails || typeof existingUser.libraryOwnerDetails !== 'object') {
                    setFields.libraryOwnerDetails = ownerUpdates;
                } else {
                    for (const [k, v] of Object.entries(ownerUpdates)) {
                        setFields[`libraryOwnerDetails.${k}`] = v;
                    }
                }
            }
        }

        // Safely flatten studentDetails without overwriting omitted fields, casting "" to ObjectId, or hitting PathNotViable on null subdocs
        if (body.studentDetails && typeof body.studentDetails === 'object') {
            const details = body.studentDetails;
            const subUpdates = {};
            const seatUpdates = {};

            if (details.currentSubscription && typeof details.currentSubscription === 'object') {
                const sub = details.currentSubscription;

                if (sub.status) {
                    subUpdates.status = sub.status;
                }

                for (const idField of ['planId', 'libraryId', 'subscriptionId']) {
                    const rawVal = sub[idField];
                    if (typeof rawVal === 'string') {
                        const trimmed = rawVal.trim();
                        if (trimmed !== '') {
                            if (!mongoose.Types.ObjectId.isValid(trimmed)) {
                                return res.status(400).json({ message: `Invalid ${idField} format` });
                            }
                            subUpdates[idField] = trimmed;
                        }
                    } else if (rawVal === null) {
                        subUpdates[idField] = null;
                    }
                }

                for (const dateField of ['startDate', 'expiryDate']) {
                    const rawDate = sub[dateField];
                    if (rawDate !== undefined && rawDate !== null && String(rawDate).trim() !== '') {
                        const parsed = new Date(rawDate);
                        if (Number.isNaN(parsed.getTime())) {
                            return res.status(400).json({ message: `Invalid ${dateField}` });
                        }
                        subUpdates[dateField] = parsed;
                    }
                }
            }

            if (details.assignedSeat && typeof details.assignedSeat === 'object') {
                const seat = details.assignedSeat;
                if (seat.seatNumber !== undefined) {
                    seatUpdates.seatNumber = typeof seat.seatNumber === 'string'
                        ? seat.seatNumber.trim()
                        : seat.seatNumber;
                }
                if (typeof seat.seatId === 'string') {
                    const trimmedSeatId = seat.seatId.trim();
                    if (trimmedSeatId !== '') {
                        if (!mongoose.Types.ObjectId.isValid(trimmedSeatId)) {
                            return res.status(400).json({ message: 'Invalid seatId format' });
                        }
                        seatUpdates.seatId = trimmedSeatId;
                    }
                } else if (seat.seatId === null) {
                    seatUpdates.seatId = null;
                }
            }

            const hasExistingSubObj =
                existingUser.studentDetails &&
                typeof existingUser.studentDetails === 'object' &&
                existingUser.studentDetails.currentSubscription &&
                typeof existingUser.studentDetails.currentSubscription === 'object';

            const hasMeaningfulSubData = Object.entries(subUpdates).some(
                ([k, v]) => k !== 'status' || v !== 'pending'
            );

            const hasExistingSeatObj =
                existingUser.studentDetails &&
                typeof existingUser.studentDetails === 'object' &&
                existingUser.studentDetails.assignedSeat &&
                typeof existingUser.studentDetails.assignedSeat === 'object';

            const hasMeaningfulSeatData = Boolean(seatUpdates.seatNumber || seatUpdates.seatId);

            if (!existingUser.studentDetails || typeof existingUser.studentDetails !== 'object') {
                const newStudentDetails = {};
                if (Object.keys(subUpdates).length > 0 && hasMeaningfulSubData) {
                    newStudentDetails.currentSubscription = subUpdates;
                }
                if (hasMeaningfulSeatData) {
                    newStudentDetails.assignedSeat = seatUpdates;
                }
                if (Object.keys(newStudentDetails).length > 0) {
                    setFields.studentDetails = newStudentDetails;
                }
            } else {
                if (Object.keys(subUpdates).length > 0) {
                    if (!hasExistingSubObj) {
                        if (hasMeaningfulSubData) {
                            setFields['studentDetails.currentSubscription'] = subUpdates;
                        }
                    } else {
                        for (const [k, v] of Object.entries(subUpdates)) {
                            setFields[`studentDetails.currentSubscription.${k}`] = v;
                        }
                    }
                }

                if (Object.keys(seatUpdates).length > 0) {
                    if (!hasExistingSeatObj) {
                        if (hasMeaningfulSeatData) {
                            setFields['studentDetails.assignedSeat'] = seatUpdates;
                        }
                    } else if (!hasMeaningfulSeatData && !existingUser.studentDetails?.assignedSeat?.seatId) {
                        setFields['studentDetails.assignedSeat'] = null;
                    } else {
                        for (const [k, v] of Object.entries(seatUpdates)) {
                            setFields[`studentDetails.assignedSeat.${k}`] = v;
                        }
                    }
                }
            }
        }

        const user = await User.findByIdAndUpdate(
            id,
            { $set: setFields },
            { new: true, runValidators: true }
        )
            .select('-password')
            .populate('studentDetails.currentSubscription.libraryId', 'libraryName')
            .populate('studentDetails.assignedSeat.seatId', 'seatNumber category');

        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        authMiddleware.invalidateUserCache(id);

        res.status(200).json({
            message: "User updated successfully",
            user
        });

    } catch (error) {
        console.error('Error updating user:', error);
        res.status(500).json({ message: "Error updating user", error: error.message });
    }
};

// @desc    Admin / Library Owner Add Student or User directly
// @route   POST /api/auth/users
const createUser = async (req, res) => {
    try {
        const callerRole = req.user.role;

        // Permissions check: admin, co-admin, or library_owner
        if (callerRole !== 'admin' && callerRole !== 'co-admin' && callerRole !== 'library_owner') {
            return res.status(403).json({
                message: "Forbidden: You do not have permission to create users"
            });
        }

        const { name, email, password, phone, role } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({ message: "Name, email, and password are required" });
        }

        if (password.length < 6) {
            return res.status(400).json({ message: "Password must be at least 6 characters" });
        }

        const normalizedEmail = email.toLowerCase().trim();
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser) {
            return res.status(400).json({ message: "A user with this email already exists" });
        }

        // Role assignment:
        // Only super admin can assign admin/library_owner roles; library owners create 'User' (students)
        let assignedRole = 'User';
        if (callerRole === 'admin' && role) {
            assignedRole = role;
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const newUser = await User.create({
            name: name.trim(),
            email: normalizedEmail,
            phone: phone ? phone.trim() : undefined,
            password: hashedPassword,
            role: assignedRole,
            loginProvider: 'local',
            emailVerified: true,
            avatar: `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(name.trim())}`
        });

        res.status(201).json({
            success: true,
            message: "Student / User created successfully",
            user: {
                _id: newUser._id,
                name: newUser.name,
                email: newUser.email,
                phone: newUser.phone,
                role: newUser.role,
                avatar: newUser.avatar,
                createdAt: newUser.createdAt
            }
        });

    } catch (error) {
        console.error('Error creating user:', error);
        res.status(500).json({ message: error.message || 'Internal server error' });
    }
};

// @desc    Delete user (Admin/Co-Admin only)
// @route   DELETE /api/auth/users/:id
const deleteUser = async (req, res) => {
    try {
        const role = req.user.role;

        if (role !== 'co-admin' && role !== 'admin') {
            return res.status(403).json({
                message: "Forbidden: You do not have access to delete users"
            });
        }

        const { id } = req.params;

        // Prevent deleting yourself
        if (id === req.user._id.toString()) {
            return res.status(400).json({ message: "You cannot delete your own account" });
        }

        const user = await User.findById(id);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        // Only admin can delete other admins
        if (user.role === 'admin' && req.user.role !== 'admin') {
            return res.status(403).json({ message: "Forbidden: Only admin can delete admin accounts" });
        }

        await User.findByIdAndDelete(id);

        res.status(200).json({
            message: "User deleted successfully",
            deletedUser: {
                _id: user._id,
                name: user.name,
                email: user.email,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Error deleting user:', error);
        res.status(500).json({ message: "Error deleting user", error: error.message });
    }
};

// @desc    Update own profile
// @route   PUT /api/auth/profile
const updateProfile = async (req, res) => {
    try {
        const userId = req.user._id;
        const updateData = req.body;

        // Fields that users can update themselves
        const allowedFields = ['name', 'phone', 'avatar', 'addresses', 'preferences'];
        const filteredData = {};

        for (const key of allowedFields) {
            if (updateData[key] !== undefined) {
                filteredData[key] = updateData[key];
            }
        }

        const user = await User.findByIdAndUpdate(
            userId,
            { $set: filteredData },
            { new: true, runValidators: true }
        ).select('-password');

        res.status(200).json({
            message: "Profile updated successfully",
            user
        });

    } catch (error) {
        console.error('Error updating profile:', error);
        res.status(500).json({ message: "Error updating profile", error: error.message });
    }
};

// @desc    Change password
// @route   PUT /api/auth/change-password
const changePassword = async (req, res) => {
    try {
        const userId = req.user._id;
        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({ message: "Current password and new password are required" });
        }

        if (newPassword.length < 6) {
            return res.status(400).json({ message: "New password must be at least 6 characters" });
        }

        const user = await User.findById(userId).select('+password');

        if (!user.password) {
            return res.status(400).json({ message: "This account uses social login. Password cannot be changed." });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: "Current password is incorrect" });
        }

        user.password = await bcrypt.hash(newPassword, 10);
        await user.save();

        res.status(200).json({ message: "Password changed successfully" });

    } catch (error) {
        console.error('Error changing password:', error);
        res.status(500).json({ message: "Error changing password", error: error.message });
    }
};

module.exports = {
    registerUser,
    loginUser,
    socialLogin,
    logoutUser,
    checkSession,
    allUsers,
    createUser,
    updateUser,
    deleteUser,
    updateProfile,
    changePassword,
    verifyEmail
};
