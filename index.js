import express from "express";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import cors from "cors";
import Stripe from "stripe";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const port = process.env.PORT || 8000;

app.use(cors());
app.use(express.json());

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const client = new MongoClient(process.env.MONGODB_URI);
export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const mongoClient = await connectToMongoDB();

const db = mongoClient.db("trimly");
const servicesInfo = db.collection("services");
const booking = db.collection("booking");
const users = db.collection("user");
const payments = db.collection("payments");

// Cache JWKS once at module level instead of recreating it on every request
const clientUrl = process.env.CLIENT_URL?.replace(/\/+$/, "");
if (!clientUrl) {
  console.warn(
    "Warning: CLIENT_URL is not set. Protected routes will fail until CLIENT_URL is configured.",
  );
}
const JWKS = clientUrl
  ? createRemoteJWKSet(new URL(`${clientUrl}/api/auth/jwks`))
  : null;

// ==================== AUTH MIDDLEWARE ====================

export const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send({ message: "Unauthorized!" });
  }

  const token = authHeader.split(" ")[1]?.trim();
  if (!token) {
    return res.status(401).send({ message: "Unauthorized!" });
  }

  if (!JWKS) {
    return res
      .status(500)
      .send({ message: "Server auth configuration error." });
  }

  try {
    const { payload } = await jwtVerify(token, JWKS);

    // Confirm user still exists (blocks deleted users immediately) and pull authoritative role
    const tokenUserId = payload.id || payload.sub;
    let dbUser = null;

    if (tokenUserId && ObjectId.isValid(String(tokenUserId))) {
      dbUser = await users.findOne({ _id: new ObjectId(String(tokenUserId)) });
    } else if (payload.email) {
      dbUser = await users.findOne({ email: String(payload.email).trim() });
    }

    if (!dbUser) {
      return res
        .status(401)
        .send({ message: "Unauthorized: Account not found or removed." });
    }

    req.user = {
      ...payload,
      id: dbUser._id.toString(),
      email: dbUser.email || String(payload.email || "").trim(),
      name: dbUser.name || String(payload.name || "").trim(),
      role: dbUser.role || payload.role || "user",
    };

    return next();
  } catch (error) {
    const code = error?.code || "";
    if (
      code.startsWith("ERR_JWT") ||
      code.startsWith("ERR_JWS") ||
      code.startsWith("ERR_JOSE") ||
      code === "ERR_JWKS_NO_MATCHING_KEY"
    ) {
      return res
        .status(401)
        .send({ message: "Unauthorized: Invalid or expired token." });
    }

    console.error("Token verification error:", error);
    return res.status(500).send({ message: "Server Error!" });
  }
};

export const verifyRole = (roles = []) => {
  const allowedRoles = Array.isArray(roles) ? roles : [roles];

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).send({ message: "Unauthorized!" });
    }

    const role = req.user.role;

    if (role && allowedRoles.includes(role)) {
      return next();
    }

    return res.status(403).send({
      message:
        "Forbidden: You do not have the required role to access this resource.",
    });
  };
};

// ==================== SERVICES ====================

// Admin only: create a new service
app.post("/services", verifyToken, verifyRole(["admin"]), async (req, res) => {
  try {
    const data = req.body ?? {};
    const result = await servicesInfo.insertOne(data);
    res.status(201).send(result);
  } catch (err) {
    console.error("Error creating service:", err);
    res.status(500).send({ message: "Failed to create service." });
  }
});

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Public: browse/search services (used by home page, /services, and admin catalog)
app.get("/services", async (req, res) => {
  const query = {};

  if (req.query.category) {
    query.category = req.query.category;
  }

  if (req.query.status) {
    query.status = req.query.status;
  }

  if (req.query.serviceName) {
    query.serviceName = {
      $regex: escapeRegex(String(req.query.serviceName).trim()),
      $options: "i",
    };
  }

  if (req.query.address) {
    query.address = {
      $regex: escapeRegex(String(req.query.address).trim()),
      $options: "i",
    };
  }

  if (req.query.search) {
    const search = escapeRegex(String(req.query.search).trim());
    if (search) {
      query.$or = [
        { serviceName: { $regex: search, $options: "i" } },
        { category: { $regex: search, $options: "i" } },
        { address: { $regex: search, $options: "i" } },
        { status: { $regex: search, $options: "i" } },
      ];
    }
  }

  const sortOption = {};
  if (req.query.sort === "price-asc") {
    sortOption.price = 1;
  } else if (req.query.sort === "price-desc") {
    sortOption.price = -1;
  }

  try {
    const cursor = servicesInfo.find(query).sort(sortOption);
    const result = await cursor.toArray();
    res.send(result);
  } catch (err) {
    console.error("Error fetching services:", err);
    res.status(500).send({ message: "Failed to fetch services." });
  }
});

// Public: get single service details
app.get("/services/:id", async (req, res) => {
  const { id } = req.params;

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid service ID." });
  }

  try {
    const result = await servicesInfo.findOne({ _id: new ObjectId(id) });

    if (!result) {
      return res.status(404).send({ message: "Service not found." });
    }

    res.send(result);
  } catch (err) {
    console.error("Error fetching service:", err);
    res.status(500).send({ message: "Failed to fetch service." });
  }
});

// Admin only: update an existing service
app.patch(
  "/services/:id",
  verifyToken,
  verifyRole(["admin"]),
  async (req, res) => {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid service ID." });
    }

    const body = req.body ?? {};
    const updates = {};

    if (body.serviceName !== undefined) {
      const trimmed = String(body.serviceName).trim();
      if (!trimmed) {
        return res
          .status(400)
          .send({ message: "Service name cannot be empty." });
      }
      updates.serviceName = trimmed;
    }

    if (body.status !== undefined) {
      const allowedStatuses = ["active", "inactive", "draft"];
      if (!allowedStatuses.includes(body.status)) {
        return res.status(400).send({ message: "Invalid service status." });
      }
      updates.status = body.status;
    }

    if (body.durationMinutes !== undefined) {
      const duration = Number(body.durationMinutes);
      if (!Number.isFinite(duration) || duration <= 0) {
        return res
          .status(400)
          .send({ message: "Duration must be greater than 0 minutes." });
      }
      updates.durationMinutes = duration;
    }

    if (body.price !== undefined) {
      const price = Number(body.price);
      if (!Number.isFinite(price) || price < 0) {
        return res.status(400).send({ message: "Price must be 0 or greater." });
      }
      updates.price = price;
    }

    if (body.securityDeposit !== undefined) {
      const deposit = Number(body.securityDeposit);
      if (!Number.isFinite(deposit) || deposit < 0) {
        return res
          .status(400)
          .send({ message: "Security deposit must be 0 or greater." });
      }
      updates.securityDeposit = deposit;
    }

    if (body.instantBook !== undefined) {
      updates.instantBook = Boolean(body.instantBook);
    }

    const stringFields = [
      "category",
      "area",
      "address",
      "overview",
      "providerName",
      "providerEmail",
      "providerImage",
    ];

    for (const field of stringFields) {
      if (body[field] !== undefined) {
        updates[field] = String(body[field]).trim();
      }
    }

    const arrayFields = [
      "images",
      "audience",
      "accessAndFacilities",
      "bookingPerks",
      "awards",
    ];

    for (const field of arrayFields) {
      if (Array.isArray(body[field])) {
        updates[field] = body[field]
          .map((item) => String(item).trim())
          .filter(Boolean);
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).send({ message: "No valid fields to update." });
    }

    updates.updatedAt = new Date().toISOString();

    try {
      const updatedService = await servicesInfo.findOneAndUpdate(
        { _id: new ObjectId(id) },
        { $set: updates },
        { returnDocument: "after" },
      );

      if (!updatedService) {
        return res.status(404).send({ message: "Service not found." });
      }

      res.send({
        acknowledged: true,
        modifiedCount: 1,
        data: updatedService,
      });
    } catch (err) {
      console.error("Error updating service:", err);
      res.status(500).send({ message: "Failed to update service." });
    }
  },
);

// Admin only: delete a service 
app.delete(
  "/services/:id",
  verifyToken,
  verifyRole(["admin"]),
  async (req, res) => {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid service ID." });
    }

    try {
      const result = await servicesInfo.deleteOne({ _id: new ObjectId(id) });

      if (result.deletedCount === 0) {
        return res.status(404).send({ message: "Service not found." });
      }

      res.send({
        acknowledged: result.acknowledged,
        deletedCount: result.deletedCount,
        message: "Service deleted successfully.",
      });
    } catch (err) {
      console.error("Error deleting service:", err);
      res.status(500).send({ message: "Failed to delete service." });
    }
  },
);

// ==================== BOOKINGS ====================

// Authenticated users: create a booking tied strictly to req.user
app.post("/bookings", verifyToken, async (req, res) => {
  const { serviceId, bookingDate, userName } = req.body ?? {};

  if (!serviceId || !bookingDate) {
    return res.status(400).send({
      message: "serviceId and bookingDate are required.",
    });
  }

  if (!ObjectId.isValid(serviceId)) {
    return res.status(400).send({ message: "Invalid service ID." });
  }

  try {
    const serviceDoc = await servicesInfo.findOne({
      _id: new ObjectId(serviceId),
    });

    if (!serviceDoc) {
      return res.status(404).send({ message: "Service not found." });
    }

    if (serviceDoc.status !== "active") {
      return res
        .status(400)
        .send({ message: "This service is not currently available." });
    }

    const bookingData = {
      serviceId: serviceDoc._id.toString(),
      serviceName: serviceDoc.serviceName,
      category: serviceDoc.category,
      durationMinutes: Number(serviceDoc.durationMinutes) || 0,
      price: Number(serviceDoc.price) || 0,
      securityDeposit: Number(serviceDoc.securityDeposit) || 0,
      area: serviceDoc.area || "",
      address: serviceDoc.address || "",
      instantBook: Boolean(serviceDoc.instantBook),
      serviceImage: Array.isArray(serviceDoc.images)
        ? serviceDoc.images[0] || ""
        : "",
      providerName: serviceDoc.providerName || "",
      providerEmail: serviceDoc.providerEmail || "",
      providerImage: serviceDoc.providerImage || "",
      bookingDate: String(bookingDate).trim(),
      appointmentStatus: "pending", // "pending" | "confirmed" | "canceled"
      paymentStatus: "unpaid",
      userId: req.user.id,
      userEmail: req.user.email,
      userName: String(userName || req.user.name || "").trim(),
      createdAt: new Date().toISOString(),
    };

    const result = await booking.insertOne(bookingData);
    res.status(201).send(result);
  } catch (err) {
    console.error("Error creating booking:", err);
    res.status(500).send({ message: "Failed to create booking." });
  }
});

// Authenticated users: admin/staff see all (optionally filtered); regular users see only their own
app.get("/bookings", verifyToken, async (req, res) => {
  const query = {};
  const isPrivileged = ["admin", "staff"].includes(req.user.role);

  if (isPrivileged) {
    if (req.query.userId) {
      query.userId = String(req.query.userId).trim();
    }
  } else {
    query.userId = req.user.id;
  }

  if (req.query.appointmentStatus) {
    query.appointmentStatus = String(req.query.appointmentStatus).trim();
  }

  if (req.query.paymentStatus) {
    query.paymentStatus = String(req.query.paymentStatus).trim();
  }

  try {
    const result = await booking.find(query).sort({ createdAt: -1 }).toArray();
    res.send(result);
  } catch (err) {
    console.error("Error fetching bookings:", err);
    res.status(500).send({ message: "Failed to fetch bookings." });
  }
});

// Authenticated users: owner, staff, or admin only
app.get("/bookings/:id", verifyToken, async (req, res) => {
  const { id } = req.params;

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid booking ID." });
  }

  try {
    const result = await booking.findOne({ _id: new ObjectId(id) });

    if (!result) {
      return res.status(404).send({ message: "Booking not found." });
    }

    const isPrivileged = ["admin", "staff"].includes(req.user.role);
    if (!isPrivileged && result.userId !== req.user.id) {
      return res
        .status(403)
        .send({ message: "Not authorized to view this booking." });
    }

    res.send(result);
  } catch (err) {
    console.error("Error fetching booking:", err);
    res.status(500).send({ message: "Failed to fetch booking." });
  }
});

// Authenticated users:
// - Regular user: can only cancel their own pending booking
// - Staff: can update appointmentStatus
// - Admin: can update appointmentStatus and paymentStatus
app.patch("/bookings/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  const { appointmentStatus, paymentStatus } = req.body ?? {};

  if (!ObjectId.isValid(id)) {
    return res.status(400).send({ message: "Invalid booking ID." });
  }

  const allowedAppointmentStatuses = ["pending", "confirmed", "canceled"];
  const allowedPaymentStatuses = ["unpaid", "paid"];

  if (
    appointmentStatus !== undefined &&
    !allowedAppointmentStatuses.includes(appointmentStatus)
  ) {
    return res.status(400).send({ message: "Invalid appointmentStatus." });
  }

  if (
    paymentStatus !== undefined &&
    !allowedPaymentStatuses.includes(paymentStatus)
  ) {
    return res.status(400).send({ message: "Invalid paymentStatus." });
  }

  try {
    const existing = await booking.findOne({ _id: new ObjectId(id) });

    if (!existing) {
      return res.status(404).send({ message: "Booking not found." });
    }

    const isAdmin = req.user.role === "admin";
    const isPrivileged = isAdmin || req.user.role === "staff";
    const isOwner = existing.userId === req.user.id;

    if (!isPrivileged && !isOwner) {
      return res
        .status(403)
        .send({ message: "Not authorized to update this booking." });
    }

    // Only admins can manually toggle paymentStatus (users pay via /payments/checkout-verify)
    if (paymentStatus !== undefined && !isAdmin) {
      return res.status(403).send({
        message: "Forbidden: Only admins can update payment status directly.",
      });
    }

    // Regular users can only cancel their own bookings
    if (
      !isPrivileged &&
      appointmentStatus !== undefined &&
      appointmentStatus !== "canceled"
    ) {
      return res.status(403).send({
        message: "Forbidden: You can only cancel pending appointments.",
      });
    }

    const updates = {};

    if (appointmentStatus === "canceled") {
      if (!isPrivileged && existing.appointmentStatus !== "pending") {
        return res.status(400).send({
          message: "Only pending appointments can be canceled.",
        });
      }
      updates.appointmentStatus = "canceled";
      updates.canceledAt = new Date().toISOString();
    } else if (appointmentStatus !== undefined) {
      updates.appointmentStatus = appointmentStatus;
    }

    const effectiveAppointmentStatus =
      updates.appointmentStatus ?? existing.appointmentStatus;

    if (paymentStatus === "paid") {
      if (effectiveAppointmentStatus !== "confirmed") {
        return res.status(400).send({
          message: "Only confirmed appointments can be paid.",
        });
      }
      if (existing.paymentStatus === "paid") {
        return res.status(400).send({
          message: "This appointment is already paid.",
        });
      }
      updates.paymentStatus = "paid";
      updates.paidAt = new Date().toISOString();
    } else if (paymentStatus !== undefined) {
      updates.paymentStatus = paymentStatus;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).send({ message: "No valid fields to update." });
    }

    updates.updatedAt = new Date().toISOString();

    const updatedBooking = await booking.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updates },
      { returnDocument: "after" },
    );

    res.send({
      acknowledged: true,
      modifiedCount: 1,
      data: updatedBooking,
    });
  } catch (err) {
    console.error("Error updating booking:", err);
    res.status(500).send({ message: "Failed to update booking." });
  }
});

// ==================== PAYMENTS ====================

// Authenticated users: verify their own Stripe Checkout session and mark booking as paid
app.post("/payments/checkout-verify", verifyToken, async (req, res) => {
  const { sessionId } = req.body ?? {};

  if (!sessionId) {
    return res
      .status(400)
      .send({ success: false, message: "Session ID is required." });
  }

  try {
    const stripeSession = await stripe.checkout.sessions.retrieve(sessionId);

    const {
      status,
      payment_status,
      customer_email,
      customer_details,
      metadata,
      payment_intent,
      amount_total,
      currency,
    } = stripeSession;

    // 1. Ensure the session belongs to the authenticated user (or admin)
    if (!metadata?.userId || !metadata?.bookingId) {
      return res.status(400).send({
        success: false,
        message: "Missing booking or user metadata on payment session.",
      });
    }

    if (String(metadata.userId) !== req.user.id && req.user.role !== "admin") {
      return res.status(403).send({
        success: false,
        message: "This payment session does not belong to the current user.",
      });
    }

    // 2. Confirm Stripe reports the checkout as complete and paid
    if (status !== "complete" || payment_status !== "paid") {
      return res.status(400).send({
        success: false,
        message: "Payment verification failed.",
      });
    }

    // 3. Idempotency: if already saved (e.g. page refresh), return cleanly without duplicating
    const existingPayment = await payments.findOne({ sessionId });
    if (existingPayment) {
      return res.send({
        success: true,
        alreadyVerified: true,
        message: "Payment already verified.",
        payment: existingPayment,
      });
    }

    // 4. Insert payment record into `payments` collection
    const nowIso = new Date().toISOString();
    const payment = {
      sessionId,
      bookingId: String(metadata.bookingId),
      serviceId: String(metadata.serviceId || ""),
      serviceName: String(metadata.serviceName || ""),
      amountTotal: (amount_total ?? 0) / 100,
      currency: currency || "usd",
      status,
      payment_status,
      customer_email: customer_email || customer_details?.email || "",
      userId: String(metadata.userId),
      payment_intent:
        typeof payment_intent === "string"
          ? payment_intent
          : payment_intent?.id || null,
      payment_date: nowIso,
    };

    const result = await payments.insertOne(payment);

    // 5. Mark the booking as paid inside `booking` collection
    let updateResult = null;
    if (ObjectId.isValid(metadata.bookingId)) {
      updateResult = await booking.updateOne(
        { _id: new ObjectId(metadata.bookingId) },
        {
          $set: {
            paymentStatus: "paid",
            paymentSessionId: sessionId,
            paidAt: nowIso,
            updatedAt: nowIso,
          },
        },
      );
    }

    return res.send({
      success: true,
      alreadyVerified: false,
      result,
      updateResult,
      payment: { ...payment, _id: result.insertedId },
    });
  } catch (err) {
    if (err?.code === 11000) {
      const existing = await payments.findOne({ sessionId });
      return res.send({
        success: true,
        alreadyVerified: true,
        message: "Payment already verified.",
        payment: existing,
      });
    }

    console.error("Error verifying payment:", err);
    return res.status(500).send({
      success: false,
      message: "Payment verification failed.",
    });
  }
});

// Authenticated users: admin sees all payments (optionally filtered); others see only their own
app.get("/payments", verifyToken, async (req, res) => {
  const query = {};
  const isAdmin = req.user.role === "admin";

  if (isAdmin) {
    if (req.query.userId) {
      query.userId = String(req.query.userId).trim();
    }
  } else {
    query.userId = req.user.id;
  }

  if (req.query.payment_status) {
    query.payment_status = String(req.query.payment_status).trim();
  }

  try {
    const result = await payments
      .find(query)
      .sort({ payment_date: -1, _id: -1 })
      .toArray();

    res.send(result);
  } catch (err) {
    console.error("Error fetching payments:", err);
    res.status(500).send({ message: "Failed to fetch payments." });
  }
});

// ==================== USERS ====================

// Admin only: list all users
app.get("/users", verifyToken, verifyRole(["admin"]), async (req, res) => {
  try {
    const result = await users.find().sort({ createdAt: -1 }).toArray();
    res.send(result);
  } catch (err) {
    console.error("Error fetching users:", err);
    res.status(500).send({ message: "Failed to fetch users." });
  }
});

// Admin only: delete (block) a user and clear linked Better Auth sessions/accounts
app.delete(
  "/users/:id",
  verifyToken,
  verifyRole(["admin"]),
  async (req, res) => {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({ message: "Invalid user ID." });
    }

    if (req.user.id === id) {
      return res
        .status(400)
        .send({ message: "You cannot delete your own admin account." });
    }

    try {
      const objectId = new ObjectId(id);
      const result = await users.deleteOne({ _id: objectId });

      if (result.deletedCount === 0) {
        return res.status(404).send({ message: "User not found." });
      }

      const userIdMatch = { $in: [objectId, id] };
      await Promise.all([
        db.collection("session").deleteMany({ userId: userIdMatch }),
        db.collection("account").deleteMany({ userId: userIdMatch }),
      ]);

      res.send({
        acknowledged: result.acknowledged,
        deletedCount: result.deletedCount,
        message: "User blocked and deleted successfully.",
      });
    } catch (err) {
      console.error("Error deleting user:", err);
      res.status(500).send({ message: "Failed to delete user." });
    }
  },
);

app.get("/", (req, res) => {
  res.send("Hello backend!");
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});

export default app;
