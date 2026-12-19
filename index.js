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
