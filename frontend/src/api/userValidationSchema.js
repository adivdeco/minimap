import { z } from "zod";

const optionalObjectId = (label) =>
    z.string().optional().refine(
        (val) => !val || val.trim() === "" || /^[0-9a-fA-F]{24}$/.test(val.trim()),
        { message: `${label} must be a valid 24-character ID or left empty` }
    );

export const UserUpdateSchema = z.object({
    name: z.string().min(1, "Name is required"),
    email: z.string().email("Invalid email address"),
    phone: z.string().optional(),
    role: z.enum(["User", "admin", "co-admin", "library_owner"]),
    password: z.string().optional().refine(
        (val) => !val || val.trim() === "" || val.length >= 6,
        { message: "Password must be at least 6 characters" }
    ),
    emailVerified: z.boolean().optional(),
    isLocked: z.boolean().optional(),
    address: z.object({
        street: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        pincode: z.string().optional(),
        country: z.string().optional(),
    }).optional(),
    // We will just validate that if Library Owner details are present, they are objects/strings as expected
    // but not strictly require them since they are optional based on role
    libraryOwnerDetails: z.object({
        gstNumber: z.string().optional(),
        businessPan: z.string().optional(),
        isVerified: z.boolean().optional(),
    }).optional(),
    avatar: z.string().optional(),
    // Access Control & Subscription for Admins
    studentDetails: z.object({
        currentSubscription: z.object({
            status: z.enum(['active', 'expired', 'pending', 'cancelled']).optional(),
            startDate: z.string().optional().or(z.date().optional()), // Form might pass string
            expiryDate: z.string().optional().or(z.date().optional()),
            libraryId: optionalObjectId("Library ID"),
            planId: optionalObjectId("Plan ID"),
        }).optional(),
        assignedSeat: z.object({
            seatNumber: z.string().optional(),
        }).optional(),
    }).optional(),
});
