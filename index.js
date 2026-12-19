import express from "express";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";
import cors from "cors";
// import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();
const port = 8000;

app.use(cors());
app.use(express.json());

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

// services
app.post("/services", async (req, res) => {
  const data = req.body;
  const result = await servicesInfo.insertOne(data);
  res.send(result);
});

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

  const cursor = servicesInfo.find(query).sort(sortOption);
  const result = await cursor.toArray();
  res.send(result);
});

// Get single service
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

//booking
app.post("/bookings", async (req, res) => {
  const { serviceId, bookingDate, userEmail, userName, userId } = req.body;

  if (!serviceId || !bookingDate || !userEmail) {
    return res.status(400).send({
      message: "serviceId, bookingDate, and userEmail are required.",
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

    // Pull the authoritative MongoDB _id from the user collection by email
    const userDoc = await users.findOne({ email: String(userEmail).trim() });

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
      userId: userDoc ? userDoc._id.toString() : String(userId || ""),
      userEmail: String(userEmail).trim(),
      userName: String(userName || userDoc?.name || "").trim(),
      createdAt: new Date().toISOString(),
    };

    const result = await booking.insertOne(bookingData);
    res.status(201).send(result);
  } catch (err) {
    console.error("Error creating booking:", err);
    res.status(500).send({ message: "Failed to create booking." });
  }
});

        // Get bookings (filter by userId, appointmentStatus, or paymentStatus)
app.get("/bookings", async (req, res) => {
  const query = {};

  if (req.query.userId) {
    query.userId = String(req.query.userId).trim();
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

        // Update booking (user cancel when pending, user pay when confirmed, or admin status update)
app.patch("/bookings/:id", async (req, res) => {
  const { id } = req.params;
  const { appointmentStatus, paymentStatus, userId } = req.body;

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

    // Ownership check when updated by the user
    if (userId && existing.userId !== String(userId).trim()) {
      return res
        .status(403)
        .send({ message: "Not authorized to update this booking." });
    }

    const updates = {};

    if (appointmentStatus === "canceled") {
      if (userId && existing.appointmentStatus !== "pending") {
        return res.status(400).send({
          message: "Only pending appointments can be canceled.",
        });
      }
      updates.appointmentStatus = "canceled";
      updates.canceledAt = new Date().toISOString();
    } else if (appointmentStatus !== undefined) {
      updates.appointmentStatus = appointmentStatus;
    }

    if (paymentStatus === "paid") {
      if (existing.appointmentStatus !== "confirmed") {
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

// user
app.get("/users", async (req, res) => {
  const result = await users.find().toArray();
  res.send(result);
});

app.get("/", (req, res) => {
  res.send("Hello backend!");
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});

export default app;
