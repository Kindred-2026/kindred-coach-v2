import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ProgressRange } from "../shared/checkins.ts";
import { deviceDay } from "../shared/day.ts";
import { fetchDay, fetchProgress, listHabits } from "./api.ts";

/*
 * Everything the check-in screens read is cached under one prefix, so that after any
 * change all of it is read again together and no two screens can show different
 * numbers for the same day.
 */
const CHECK_INS = "check-ins";
export const dayKey = (day: string) => [CHECK_INS, "day", day] as const;
export const habitsKey = [CHECK_INS, "habits"] as const;
export const historyKey = [CHECK_INS, "history"] as const;
export const progressKey = (today: string, range: ProgressRange) =>
  [CHECK_INS, "progress", today, range] as const;

export const refreshCheckIns = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: [CHECK_INS] });

/**
 * A day as the Today page and the day pages show it. Read again whenever the person
 * comes back to the tab, so that what was done on another device shows up and the
 * suggested next step is not advice about something already done.
 */
export const useDay = (day: string) =>
  useQuery({ queryKey: dayKey(day), queryFn: () => fetchDay(day), refetchOnWindowFocus: true });

export const dayForWritingKey = (day: string) => [CHECK_INS, "writing", day] as const;

/**
 * A day as a form opens on it: read from the server every time a form is opened, and
 * not kept once the form is closed. The form itself also refuses any answer older than
 * its own opening (see `Entry`), so it can never start from an old copy.
 */
export const useDayForWriting = (day: string) =>
  useQuery({
    queryKey: dayForWritingKey(day),
    queryFn: () => fetchDay(day),
    staleTime: 0,
    gcTime: 0,
  });

export const useHabits = () => useQuery({ queryKey: habitsKey, queryFn: listHabits });

export const useProgress = (today: string, range: ProgressRange) =>
  useQuery({
    queryKey: progressKey(today, range),
    queryFn: () => fetchProgress(today, range),
    refetchOnWindowFocus: true,
  });

/**
 * The date and the hour on this device, kept current. A page left open overnight, or
 * come back to after hours away, moves on to the new day by itself.
 */
export function useNow(): { today: string; hour: number } {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return { today: deviceDay(now), hour: now.getHours() };
}

// A day has no time zone, so it is formatted as the date it names, wherever the reader is.
const atNoon = (day: string) => new Date(`${day}T12:00:00Z`);
const LONG = new Intl.DateTimeFormat("en-CA", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});
const LONG_WITH_YEAR = new Intl.DateTimeFormat("en-CA", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const SHORT = new Intl.DateTimeFormat("en-CA", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const WEEKDAY = new Intl.DateTimeFormat("en-CA", { weekday: "short", timeZone: "UTC" });
const MONTH_DAY = new Intl.DateTimeFormat("en-CA", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Thursday, November 26", with the year when it is not this one. */
export function longDay(day: string, today: string): string {
  const format = day.slice(0, 4) === today.slice(0, 4) ? LONG : LONG_WITH_YEAR;
  return format.format(atNoon(day));
}
/** "Thu, Nov 26" */
export const shortDay = (day: string) => SHORT.format(atNoon(day));
/** "Thu" */
export const weekday = (day: string) => WEEKDAY.format(atNoon(day));
/** "Nov 26" */
export const monthDay = (day: string) => MONTH_DAY.format(atNoon(day));

/** "1 day", "3 days" */
export const countDays = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;
