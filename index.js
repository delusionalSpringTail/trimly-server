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
