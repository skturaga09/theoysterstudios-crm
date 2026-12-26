import type { STAFF_DOC_KINDS } from "@pinnacle/shared/schemas";
import { toast } from "@pinnacle/ui";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { confirmChange, fieldLabel } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";
import { auth } from "../lib/firebase";

/** Whose documents: a freelancer or a team member. */
export type StaffRef = { kind: "freelancer" | "member"; id: string };
export type StaffDetails = Partial<Record<"pan" | "aadhaarLast4" | "passportNumber" | "passportExpiry" | "bankHolder" | "bankAccount" | "bankIfsc" | "bankName" | "upiId", string>>;
export type StaffDoc = { id: string; kind: (typeof STAFF_DOC_KINDS)[number]; name: string; type: string; bytes: number; uploadedAt: string; uploadedBy: string };

const DEMO_DETAILS: StaffDetails = { pan: "ABCDE1234F", aadhaarLast4: "9012", bankHolder: "Aniketh K", bankAccount: "50100234567890", bankIfsc: "HDFC0001234", bankName: "HDFC Bank", upiId: "aniketh@okhdfcbank" };
const path = (r: StaffRef) => `/staff/${r.kind}/${r.id}`;

/** One person's KYC details and documents (owners and Finance only), with save, upload and delete. */
export function useStaff(ref: StaffRef) {
  const [details, setDetails] = useState<StaffDetails>();
  const [files, setFiles] = useState<StaffDoc[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setDetails(undefined);
    setFiles([]);
    if (IS_DEMO) return void setDetails(DEMO_DETAILS);
    api<{ details: StaffDetails; files: StaffDoc[] }>(path(ref)).then(
      (r) => (setDetails(r.details), setFiles(r.files)),
      (e: Error) => setError(e.message),
    );
  }, [ref.kind, ref.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Saves the changed fields ("" clears one); resolves false and says why if a number doesn't look right. */
  const save = async (patch: StaffDetails) => {
    // Names the fields only: these are ID and bank numbers.
    if (!(await confirmChange("documents & payment details", Object.keys(patch).map((k) => ({ label: fieldLabel(k) }))))) return false;
    try {
      setDetails(IS_DEMO ? { ...details, ...patch } : await api<StaffDetails>(path(ref), { method: "PUT", body: patch, confirmed: "asked" }));
      toast("Saved");
      return true;
    } catch (e) {
      const issues = (e as { body?: { issues?: { message: string }[] } }).body?.issues;
      toast(issues?.[0]?.message ?? `Couldn't save — ${(e as Error).message}`);
      return false;
    }
  };

  const upload = async (kind: StaffDoc["kind"], file: File) => {
    if (file.size > 5_000_000) return void toast("That file is over 5 MB — scan it at a lower resolution or upload a PDF");
    if (IS_DEMO) return void toast("Uploads work once you're signed in");
    try {
      const data = await base64(file);
      const saved = await api<StaffDoc>(`${path(ref)}/files`, { method: "POST", body: { kind, name: file.name.slice(0, 120), data } });
      setFiles((xs) => [saved, ...xs]);
      toast(`${kind} uploaded`);
    } catch (e) {
      toast(`Couldn't upload it — ${(e as Error).message}`);
    }
  };

  const remove = async (doc: StaffDoc) => {
    try {
      if (!IS_DEMO) await api(`/staff/files/${doc.id}`, { method: "DELETE", confirmed: "asked" });
      setFiles((xs) => xs.filter((x) => x.id !== doc.id));
      toast("Document deleted");
    } catch (e) {
      toast(`Couldn't delete it — ${(e as Error).message}`);
    }
  };

  return { details, files, error, save, upload, remove };
}

/** A chosen file, as the API takes it. */
export const base64 = (file: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] ?? "");
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });

/** The document's bytes as a short-lived address for the in-CRM viewer (the API needs the sign-in token, so no plain link). */
export const fileUrl = async (doc: StaffDoc) => (await openFile(`/staff/files/${doc.id}`)).url;
export async function openFile(path: string) {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`Couldn't open it (${res.status})`);
  const blob = await res.blob();
  return { url: URL.createObjectURL(blob), type: blob.type };
}
