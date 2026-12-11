import mongoose from "mongoose";

export async function connectDb() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is missing in environment variables.");
  }
  await mongoose.connect(uri, { dbName: "mngwell" });
  console.log("Connected to MongoDB (db: mngwell)");
}

