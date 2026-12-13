const WORD_DISPLAY: ReadonlyMap<string, string> = new Map([
  ["ac", "AC"],
  ["ach", "ACH"],
  ["ahu", "AHU"],
  ["cip", "CIP"],
  ["cnc", "CNC"],
  ["dp", "DP"],
  ["eu", "EU"],
  ["hepa", "HEPA"],
  ["hvac", "HVAC"],
  ["hx", "HX"],
  ["kva", "kVA"],
  ["kw", "kW"],
  ["plc", "PLC"],
  ["rh", "RH"],
  ["rpm", "RPM"],
  ["rtu", "RTU"],
  ["ups", "UPS"],
  ["vfd", "VFD"],
]);

function titleWord(w: string): string {
  return WORD_DISPLAY.get(w.toLowerCase()) ?? w.charAt(0).toUpperCase() + w.slice(1);
}

function formatKebabCase(name: string): string {
  return name.split("-").map(titleWord).join(" ");
}

function matchesKebabFilter(slug: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return slug.toLowerCase().includes(q) || formatKebabCase(slug).toLowerCase().includes(q);
}

function matchesAssetFilter(id: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return id.toLowerCase().includes(q) || formatAssetName(id).toLowerCase().includes(q);
}

function formatSnakeCase(name: string): string {
  return name.split("_").map(titleWord).join(" ");
}

function formatIdentifierDisplay(value: string): string {
  const v = value.trim();
  if (!v) return v;
  if (v.includes("_")) return formatSnakeCase(v);
  if (/^[A-Z][A-Z0-9_-]*$/.test(v)) return v;
  return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
}

function formatSlugOrSegmentDisplay(name: string): string {
  if (name.includes("_")) return formatIdentifierDisplay(name);
  return formatKebabCase(name);
}

const UNIT_DISPLAY: Record<string, string> = {
  degC: "\u00B0C",
  degF: "\u00B0F",
  um: "\u00B5m",
  "uS/cm": "\u00B5S/cm",
  "m3/h": "m\u00B3/h",
  "mm/s": "mm/s",
  pu: "pu",
  "%": "%",
};

function formatUnit(unit: string | null): string {
  if (!unit) return "";
  return UNIT_DISPLAY[unit] ?? unit;
}

const DISPLAY_LOCALE = "en-US";

function formatLargeIntegerCount(n: number): string {
  const v = Math.max(0, Math.trunc(n));
  if (v < 1_000_000) return v.toLocaleString(DISPLAY_LOCALE);
  return new Intl.NumberFormat(DISPLAY_LOCALE, {
    notation: "compact",
    compactDisplay: "short",
    maximumFractionDigits: 1,
  }).format(v);
}

function formatNumber(value: number): string {
  if (Number.isInteger(value)) {
    return Math.abs(value) >= 10_000 ? value.toLocaleString(DISPLAY_LOCALE) : String(value);
  }
  if (Math.abs(value) >= 100) return value.toFixed(1);
  if (Math.abs(value) >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

function formatIntegerCount(n: number): string {
  return n.toLocaleString(DISPLAY_LOCALE);
}

function formatCount(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function formatAssetName(id: string): string {
  const match = id.match(/^(.+)-(\d{3,})$/);
  if (!match) return formatKebabCase(id);
  const [, base, num] = match;
  if (!base) return formatKebabCase(id);
  return `${formatKebabCase(base)} ${num}`;
}

function buildTopicPath(browsePath: readonly string[]): string {
  return browsePath.join("/");
}

function buildMemberUnsPath(browsePath: readonly string[], memberName: string): string {
  return `${buildTopicPath(browsePath)}/${memberName}`;
}

function formatOperatingHours(hours: number): string {
  const safe = Number.isFinite(hours) && hours >= 0 ? hours : 0;
  const totalMinutes = Math.round(safe * 60);
  const minutesPerDay = 24 * 60;
  const daysPerYear = 365;

  const totalDays = Math.floor(totalMinutes / minutesPerDay);
  const rem = totalMinutes % minutesPerDay;
  const h = Math.floor(rem / 60);
  const m = rem % 60;

  if (totalDays >= daysPerYear) {
    const years = Math.floor(totalDays / daysPerYear);
    const days = totalDays % daysPerYear;
    const parts: string[] = [`${years}y`];
    if (days > 0) parts.push(`${days}d`);
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    return parts.join(" ");
  }

  if (totalDays > 0) {
    const parts: string[] = [`${totalDays}d`];
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    return parts.join(" ");
  }
  if (h > 0) {
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (m > 0) {
    return `${m}m`;
  }
  return "0h";
}

function formatAbsoluteTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(DISPLAY_LOCALE);
}

function formatRelativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString(DISPLAY_LOCALE, {
    month: "short",
    day: "numeric",
  });
}

export const STRING_ENUM_ALARM_VALUES: ReadonlySet<string> = new Set([
  "faulted",
  "critical",
  "stopped",
  "emergency",
]);

export const STRING_ENUM_WARNING_VALUES: ReadonlySet<string> = new Set(["degraded", "uncertain"]);

export function stringEnumAnnunciatorTone(value: string): "bad" | "warn" | "neutral" {
  if (STRING_ENUM_ALARM_VALUES.has(value)) return "bad";
  if (STRING_ENUM_WARNING_VALUES.has(value)) return "warn";
  return "neutral";
}

const ID_LIST_LIMIT = 4;

function summarizeIds(ids: readonly string[]): string {
  if (ids.length <= ID_LIST_LIMIT) return ids.join(", ");
  return `${ids.slice(0, ID_LIST_LIMIT - 1).join(", ")} ... ${ids[ids.length - 1]}`;
}

export {
  buildMemberUnsPath,
  buildTopicPath,
  DISPLAY_LOCALE,
  formatAbsoluteTime,
  formatAssetName,
  formatCount,
  formatIdentifierDisplay,
  formatIntegerCount,
  formatKebabCase,
  formatLargeIntegerCount,
  formatNumber,
  formatOperatingHours,
  formatRelativeTime,
  formatSlugOrSegmentDisplay,
  formatSnakeCase,
  formatUnit,
  matchesAssetFilter,
  matchesKebabFilter,
  summarizeIds,
};
