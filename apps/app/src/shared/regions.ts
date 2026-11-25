/** Where a person can say they live. Codes are the ISO 3166-2:CA province and territory codes. */
export const REGIONS = [
  { code: "AB", name: "Alberta" },
  { code: "BC", name: "British Columbia" },
  { code: "MB", name: "Manitoba" },
  { code: "NB", name: "New Brunswick" },
  { code: "NL", name: "Newfoundland and Labrador" },
  { code: "NT", name: "Northwest Territories" },
  { code: "NS", name: "Nova Scotia" },
  { code: "NU", name: "Nunavut" },
  { code: "ON", name: "Ontario" },
  { code: "PE", name: "Prince Edward Island" },
  { code: "QC", name: "Quebec" },
  { code: "SK", name: "Saskatchewan" },
  { code: "YT", name: "Yukon" },
  { code: "OUTSIDE_CA", name: "I live outside Canada" },
] as const;

export type RegionCode = (typeof REGIONS)[number]["code"];

/**
 * Places the service is not offered yet. This is the one list to change when that changes.
 *
 * Quebec: needs service in French and a privacy assessment under Quebec's Law 25 first.
 * Outside Canada: other countries' health-data and consumer laws have not been reviewed.
 */
const NOT_SERVED: ReadonlySet<string> = new Set<RegionCode>(["QC", "OUTSIDE_CA"]);

export function isRegionCode(value: string): value is RegionCode {
  return REGIONS.some((r) => r.code === value);
}

export function isServedRegion(code: string | null): boolean {
  return code !== null && isRegionCode(code) && !NOT_SERVED.has(code);
}

export function regionName(code: string | null): string | null {
  return REGIONS.find((r) => r.code === code)?.name ?? null;
}
