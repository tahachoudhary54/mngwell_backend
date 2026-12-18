import "dotenv/config";
import bcrypt from "bcryptjs";
import { connectDb } from "../config/db.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { TERMS_EFFECTIVE_DATE, TERMS_VERSION } from "../config/plans.js";

const NORMAL_USER = {
  name: "Aarav Sharma",
  email: "user@mngwell.com",
  password: "User@12345",
  role: "user",
  planId: "free",
};

const ADMIN_USER = {
  name: "MngWell Admin",
  email: "admin@mngwell.com",
  password: "Admin@12345",
  role: "admin",
  planId: "premium",
};

async function upsertAccount(account) {
  const passwordHash = await bcrypt.hash(account.password, 10);
  let user = await User.findOne({ email: account.email });

  if (!user) {
    user = await User.create({
      name: account.name,
      email: account.email,
      passwordHash,
      planId: account.planId,
      role: account.role,
      emailVerified: true,
      termsAcceptedVersion: TERMS_VERSION,
      termsEffectiveDate: TERMS_EFFECTIVE_DATE,
      termsAcceptedAt: new Date(),
    });
  } else {
    user.name = account.name;
    user.passwordHash = passwordHash;
    user.role = account.role;
    user.planId = account.planId;
    user.emailVerified = true;
    await user.save();
  }

  const existingFolders = await Folder.countDocuments({ userId: user._id });
  if (existingFolders === 0) {
    await Folder.create({
      userId: user._id,
      name: "Identity & Travel",
      scope: "personal",
    });
  }

  return user;
}

async function run() {
  await connectDb();
  const user = await upsertAccount(NORMAL_USER);
  const admin = await upsertAccount(ADMIN_USER);
  console.log("Seeded normal user:", user.email, "role:", user.role);
  console.log("Seeded admin user:", admin.email, "role:", admin.role);
  process.exit(0);
}

run().catch((err) => {
  console.error("Seed error:", err);
  process.exit(1);
});

