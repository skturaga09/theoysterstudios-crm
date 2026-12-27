import type { Business } from "@pinnacle/shared";
import { create } from "zustand";

type Composer = "deal" | "task" | "call" | "invoice" | "quote" | "company" | "contact";

/** Small UI state: open sheets, the screen's create action, the Won pulse. */
interface UiState {
  dealId?: string;
  openDeal: (id: string) => void;
  closeDeal: () => void;
  /** `invoiceId` / `taskId`: edit that draft or task instead of creating a new one. */
  composer?: { kind: Composer; dealId?: string; stage?: string; invoiceId?: string; taskId?: string; business?: Business };
  openComposer: (kind: Composer, opts?: { dealId?: string; stage?: string; invoiceId?: string; taskId?: string; business?: Business }) => void;
  closeComposer: () => void;
  create?: () => void;
  setCreate: (fn?: () => void) => void;
  wonPulse?: string;
}
export const useUi = create<UiState>((set) => ({
  openDeal: (dealId) => set({ dealId }),
  closeDeal: () => set({ dealId: undefined }),
  openComposer: (kind, opts) => set({ composer: { kind, ...opts } }),
  closeComposer: () => set({ composer: undefined }),
  setCreate: (create) => set({ create }),
}));
