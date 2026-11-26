import { useQuery } from "@tanstack/react-query";
import { useOutletContext } from "react-router";
import { fetchMe, type Profile } from "./api.ts";

export const meQueryKey = ["me"] as const;

export function useMeQuery() {
  return useQuery({
    queryKey: meQueryKey,
    queryFn: fetchMe,
    // Not re-read just because the connection came back. If the session had ended
    // meanwhile, that would swap the whole app for the sign-in page under someone
    // part-way through writing, and what they had written would be gone unread. The
    // next thing they do says they are signed out, and keeps their words.
    refetchOnReconnect: false,
  });
}

/** The signed-in user. Only pages rendered inside the signed-in layout may call this. */
export function useProfile(): Profile {
  return useOutletContext<Profile>();
}
