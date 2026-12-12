import "dotenv/config";
import bcrypt from "bcryptjs";
import { connectDb } from "../config/db.js";
import { User } from "../models/User.js";
import { Folder } from "../models/Folder.js";
import { Document } from "../models/Document.js";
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

async function upsertAccount(account, seedDemoRecords = false) {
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
    const personal = await Folder.create({
      userId: user._id,
      name: "Identity & Travel",
      scope: "personal",
    });

    if (seedDemoRecords) {
      const vehicles = await Folder.create({
        userId: user._id,
        name: "Vehicles & Insurance",
        scope: "personal",
      });

      const addDays = (d) => {
        const dt = new Date();
        dt.setDate(dt.getDate() + d);
        return dt.toISOString().slice(0, 10);
      };

      await Document.insertMany([
        {
          userId: user._id,
          folderId: personal._id,
          title: "Indian Passport",
          docType: "Passport",
          expiryDate: addDays(22),
          confirmed: false,
          extractedFields: {
            fullName: "Aarav Sharma",
            documentNumber: "Z4819204",
            address: "42 MG Road, Bengaluru",
          },
          reminders: { days: [30, 7, 2], email: true, inApp: true, whatsapp: false },
          status: "active",
        },
        {
          userId: user._id,
          folderId: personal._id,
          title: "Driving Licence (KA-01)",
          docType: "Driving Licence",
          expiryDate: addDays(140),
          confirmed: true,
          extractedFields: {
            fullName: "Aarav K. Sharma",
            documentNumber: "KA01 20180049210",
            address: "18 Indiranagar, Bengaluru",
          },
          reminders: { days: [30, 7], email: true, inApp: true, whatsapp: false },
          status: "active",
        },
        {
          userId: user._id,
          folderId: vehicles._id,
          title: "Car Insurance Policy",
          docType: "Insurance",
          expiryDate: addDays(5),
          confirmed: true,
          extractedFields: {
            fullName: "Aarav Sharma",
            documentNumber: "POL-88412-IND",
            vehicleNumber: "KA-01-MJ-4410",
          },
          reminders: { days: [30, 7, 2], email: true, inApp: true, whatsapp: false },
          status: "active",
        },
      ]);
    }
  }

  return user;
}

async function run() {
  await connectDb();
  const user = await upsertAccount(NORMAL_USER, true);
  const admin = await upsertAccount(ADMIN_USER, false);
  console.log("Seeded normal user:", user.email, "role:", user.role);
  console.log("Seeded admin user:", admin.email, "role:", admin.role);
  process.exit(0);
}

run().catch((err) => {
  console.error("Seed error:", err);
  process.exit(1);
});

