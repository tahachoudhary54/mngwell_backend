import mongoose from "mongoose";

async function queryDnsOverHttps(name, type) {
  const endpoints = [
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`,
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`,
  ];

  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data?.Answer) && data.Answer.length > 0) {
        return data.Answer;
      }
    } catch {
      // Try next DoH provider
    }
  }
  return [];
}

async function resolveSrvUriViaDoh(srvUri) {
  const parsed = new URL(srvUri);
  const host = parsed.hostname;
  const [srvAnswers, txtAnswers] = await Promise.all([
    queryDnsOverHttps(`_mongodb._tcp.${host}`, "SRV"),
    queryDnsOverHttps(host, "TXT"),
  ]);

  const hosts = srvAnswers
    .map((ans) => String(ans?.data || "").trim())
    .map((line) => {
      const parts = line.split(/\s+/);
      if (parts.length < 4) return null;
      const port = Number(parts[2]) || 27017;
      const target = parts[3].replace(/\.$/, "");
      return `${target}:${port}`;
    })
    .filter(Boolean);

  if (hosts.length === 0) {
    throw new Error(`Could not resolve SRV records for ${host} via DNS-over-HTTPS.`);
  }

  const params = new URLSearchParams();
  for (const ans of txtAnswers) {
    const raw = String(ans?.data || "").replace(/^"|"$/g, "");
    const txtParams = new URLSearchParams(raw);
    for (const [k, v] of txtParams.entries()) {
      if (!params.has(k)) params.set(k, v);
    }
  }
  for (const [k, v] of parsed.searchParams.entries()) {
    params.set(k, v);
  }
  if (!params.has("tls") && !params.has("ssl")) {
    params.set("tls", "true");
  }

  const auth = parsed.username
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
    : "";
  const dbPath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/";
  const query = params.toString();
  return `mongodb://${auth}${hosts.join(",")}${dbPath}${query ? `?${query}` : ""}`;
}

export async function connectDb() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error("MONGO_URI is missing in environment variables.");
  }

  try {
    await mongoose.connect(uri, { dbName: "mngwell" });
    console.log("Connected to MongoDB (db: mngwell)");
  } catch (err) {
    const isSrvLookupFailure =
      uri.startsWith("mongodb+srv://") &&
      /querySrv\s+(ECONNREFUSED|ETIMEOUT|ESERVFAIL|ENOTFOUND)/i.test(err?.message || "");

    if (!isSrvLookupFailure) {
      throw err;
    }

    console.warn("Direct SRV DNS lookup failed; resolving MongoDB Atlas hosts via DNS-over-HTTPS...");
    const standardUri = await resolveSrvUriViaDoh(uri);
    await mongoose.connect(standardUri, { dbName: "mngwell" });
    console.log("Connected to MongoDB (db: mngwell)");
  }
}
