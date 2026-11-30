import { useEffect } from "react";
import { create } from "zustand";
import { api } from "../lib/api";
import { IS_DEMO } from "../lib/demo";

/** A meeting on my own connected Google Calendar — including ones made outside the CRM (Google Meet invites, team calls). */
export type MyEvent = { id: string; eventId: string; title: string; start: string; end?: string; allDay: boolean; meetLink?: string; htmlLink?: string; guests: number };

const at = (days: number, h: number) => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 + days * 86_400_000 + (h - 5.5) * 3_600_000).toISOString();
const DEMO: MyEvent[] = [
  { id: "me-1", eventId: "g1", title: "Team stand-up", start: at(0, 10), end: at(0, 10.5), allDay: false, meetLink: "https://meet.google.com/", guests: 4 },
  { id: "me-2", eventId: "g2", title: "Album review with Priya", start: at(1, 16), end: at(1, 17), allDay: false, meetLink: "https://meet.google.com/", guests: 1 },
];

const useStore = create<{ items: MyEvent[]; loaded: boolean }>(() => ({ items: [], loaded: false }));

/** My calendar for the next two months, loaded once per visit (the server refreshes it every few minutes). */
export function useMyEvents() {
  const { items, loaded } = useStore();
  useEffect(() => {
    if (loaded) return;
    useStore.setState({ loaded: true });
    if (IS_DEMO) return void useStore.setState({ items: DEMO });
    api<MyEvent[]>("/calendar/mine").then((items) => useStore.setState({ items }), () => {});
  }, [loaded]);
  return items;
}

/** My calendar events the CRM isn't already showing as a client meeting or booking (same event, or same start time). */
export function onlyNew(events: MyEvent[], shown: { eventId?: string; meetingAt?: string }[]) {
  const ids = new Set(shown.map((m) => m.eventId).filter(Boolean));
  const times = new Set(shown.map((m) => m.meetingAt && new Date(m.meetingAt).getTime()));
  return events.filter((e) => !ids.has(e.eventId) && !times.has(new Date(e.start).getTime()));
}

/** Opens the meeting: its Meet link if it has one, else the event in Google Calendar. */
export const openEvent = (e: MyEvent) => window.open(e.meetLink ?? e.htmlLink ?? "https://calendar.google.com", "_blank", "noopener");
