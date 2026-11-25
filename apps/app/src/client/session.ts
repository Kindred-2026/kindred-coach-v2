import { useQuery } from "@tanstack/react-query";
import { useOutletContext } from "react-router";
import { fetchMe, type Profile } from "./api.ts";

export const meQueryKey = ["me"] as const;

export function useMeQuery() {
  return useQuery({ queryKey: meQueryKey, queryFn: fetchMe });
}

/** The signed-in user. Only pages rendered inside the signed-in layout may call this. */
export function useProfile(): Profile {
  return useOutletContext<Profile>();
}
