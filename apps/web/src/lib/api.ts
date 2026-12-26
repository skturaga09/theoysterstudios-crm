import { toast } from "@pinnacle/ui";
import { IS_DEMO } from "./demo";
import { auth } from "./firebase";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: string; email?: string } | undefined,
  ) {
    super(body?.error ?? `Request failed (${status})`);
  }
}

/**
 * How a change to saved data was confirmed. Required for every update and delete, so a new one can't skip the warning:
 * "asked" = the person said yes (confirmChange / confirmDialog); "adds" = it only adds something new to a record;
 * "undo" = they pressed Undo, or a failed step is being cleaned up; "automatic" = nobody changed anything (marking a chat read).
 */
export type Confirmed = "asked" | "adds" | "undo" | "automatic";
type Options = { method?: "GET" | "POST"; body?: unknown } | { method: "PATCH" | "PUT" | "DELETE"; body?: unknown; confirmed: Confirmed };

/** Calls the CRM API with the signed-in person's Google ID token (refreshed automatically when it expires). */
export async function api<T>(path: string, { method = "GET", body }: Options = {}): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

/** Saves in the background after an optimistic update; if the save fails, undoes the change and says so. */
export function save(request: Promise<unknown>, rollback: () => void) {
  // The demo has no sign-in, so its saves are refused; keep the change on screen instead.
  if (IS_DEMO) return void request.catch(() => {});
  request.catch((e: Error) => {
    rollback();
    toast(`Couldn't save — ${e.message}. Your change was undone.`);
  });
}
