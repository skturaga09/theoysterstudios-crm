// Copies the whole CRM database into another one and proves it: `node copy-database.mjs [--replace]` in apps/api.
// Reads FROM_MONGODB_URI and only ever reads it; writes TO_MONGODB_URI. A target that already holds records is refused
// without --replace, which makes it match the source exactly (records only in the target are deleted).
// Not copied: connections to the client's accounts (reconnected on the new site, or both sites would read the same
// inbox) and half-finished sign-ins.
import { createHash } from "node:crypto";
import { BSON, MongoClient } from "mongodb";

const { FROM_MONGODB_URI: from, TO_MONGODB_URI: to } = process.env;
const replace = process.argv.includes("--replace");
if (!from || !to) throw new Error("Set FROM_MONGODB_URI and TO_MONGODB_URI");
const place = (uri) => { const u = new URL(uri); return u.host + u.pathname; };
if (place(from) === place(to)) throw new Error("The two databases are the same one");
if (new URL(to).pathname.length < 2) throw new Error("TO_MONGODB_URI names no database");

const SKIP = new Set(["googleAccounts", "integrations"]);
const keep = (col, d) => !(col === "setup" && /^(oauth|lock):/.test(String(d._id)));
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const hash = (d) => createHash("sha256").update(BSON.EJSON.stringify(sorted(d), { relaxed: false })).digest("hex");
const print = (docs) => new Map(docs.map((d) => [String(d._id), hash(d)]));

const [a, b] = [from, to].map((uri) => new MongoClient(uri, { retryWrites: false }));
try {
  await Promise.all([a.connect(), b.connect()]);
  const [src, dst] = [a.db(), b.db()];
  const names = (await src.listCollections().toArray()).map((c) => c.name).filter((n) => !SKIP.has(n)).sort();
  const before = await Promise.all((await dst.listCollections().toArray()).map(async (c) => [c.name, await dst.collection(c.name).countDocuments()]));
  if (before.some(([, n]) => n) && !replace) throw new Error(`The target already holds records (${before.filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(", ")}). Add --replace to overwrite it.`);

  let bad = 0;
  for (const name of names) {
    const docs = (await src.collection(name).find().toArray()).filter((d) => keep(name, d));
    const col = dst.collection(name);
    if (replace) await col.deleteMany({ _id: { $nin: docs.map((d) => d._id) } });
    for (let i = 0; i < docs.length; i += 100) await col.bulkWrite(docs.slice(i, i + 100).map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })));
    const want = print(docs);
    const got = print(await col.find().toArray());
    const wrong = [...want].filter(([id, h]) => got.get(id) !== h).length + [...got.keys()].filter((id) => !want.has(id)).length;
    bad += wrong;
    console.log(`${wrong ? "✗" : "✓"} ${name}: ${want.size} in source, ${got.size} in copy${wrong ? `, ${wrong} differ` : ""}`);
  }
  console.log(bad ? `${bad} records differ: don't use this copy` : "Every record matches");
  process.exitCode = bad ? 1 : 0;
} finally {
  await Promise.all([a.close(), b.close()]);
}
