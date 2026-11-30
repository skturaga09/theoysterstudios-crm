/**
 * Staff documents: ID proofs and bank proofs of freelancers and team members. Kept in the CRM's own database,
 * never at a public address — every read goes through a signed-in owner or Finance request.
 * A document can be larger than one database record allows, so its bytes are split into chunks.
 */
import { randomBytes } from "node:crypto";
import { Binary, type Db } from "mongodb";

export type StaffFile = { _id: string; staffId: string; kind: string; name: string; type: string; bytes: number; chunks: number; uploadedAt: string; uploadedBy: string };
type Chunk = { _id: string; fileId: string; n: number; data: Binary };

export const MAX_DOC_BYTES = 5_000_000;
const CHUNK = 700_000; // under the 1 MiB record limit of Firestore's MongoDB mode

/** What a file's first bytes say it is — trust these, not the name or the claimed type. */
export function sniffDoc(b: Buffer): string | undefined {
  if (b.length > 4 && b.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return undefined;
}

/** Stores a document; throws a readable error for an empty, oversized or unsupported file. */
export async function saveStaffFile(db: Db, meta: Pick<StaffFile, "staffId" | "kind" | "name" | "uploadedBy">, bytes: Buffer): Promise<StaffFile> {
  if (!bytes.length || bytes.length > MAX_DOC_BYTES) throw new Error("The file must be under 5 MB");
  const type = sniffDoc(bytes);
  if (!type) throw new Error("Upload a PDF, JPEG, PNG or WebP file");
  const _id = randomBytes(18).toString("base64url");
  const chunks: Chunk[] = [];
  for (let n = 0; n * CHUNK < bytes.length; n++) chunks.push({ _id: `${_id}:${n}`, fileId: _id, n, data: new Binary(bytes.subarray(n * CHUNK, (n + 1) * CHUNK)) });
  await db.collection<Chunk>("staffFileChunks").insertMany(chunks);
  const file: StaffFile = { _id, ...meta, type, bytes: bytes.length, chunks: chunks.length, uploadedAt: new Date().toISOString() };
  await db.collection<StaffFile>("staffFiles").insertOne(file);
  return file;
}

export async function readStaffFile(db: Db, file: StaffFile): Promise<Buffer> {
  const chunks = await db.collection<Chunk>("staffFileChunks").find({ fileId: file._id }).sort({ n: 1 }).toArray();
  return Buffer.concat(chunks.map((c) => Buffer.from(c.data.buffer)));
}

/** Removes files (and their bytes) by id, or every file of one person. */
export async function deleteStaffFiles(db: Db, filter: { _id: string } | { staffId: string }) {
  const files = await db.collection<StaffFile>("staffFiles").find(filter, { projection: { _id: 1 } }).toArray();
  if (!files.length) return 0;
  const ids = files.map((f) => f._id);
  await db.collection<Chunk>("staffFileChunks").deleteMany({ fileId: { $in: ids } });
  await db.collection<StaffFile>("staffFiles").deleteMany({ _id: { $in: ids } });
  return ids.length;
}
