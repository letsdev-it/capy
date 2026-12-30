// Names are kept without Polish letters, as they are used in signatures.
const SPELLING: Record<string, string> = {
  madra: 'mądra',
  roza: 'róża',
  smiala: 'śmiała',
  wesola: 'wesoła',
};

/** A call of a small model costs a part of a cent; two digits of it always show. */
export function formatCost(usd: number) {
  const digits = usd > 0 && usd < 0.1 ? Math.ceil(-Math.log10(usd)) + 1 : 2;
  return `$${usd.toFixed(Math.min(digits <= 2 ? 2 : Math.max(4, digits), 20))}`;
}

/** `ciekawska-ania` → `Ciekawska Ania`. */
export function capyDisplayName(name: string) {
  return name
    .split('-')
    .map(part => SPELLING[part] ?? part)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatTimestamp(value?: string | null) {
  return value ? new Date(value).toLocaleString() : 'never';
}

/** The time alone for today, otherwise with the day. */
export function formatWhen(value: string) {
  const date = new Date(value);
  const time = { hour: '2-digit', minute: '2-digit' } as const;
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, time)
    : date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        ...time,
      });
}

/** How long ago, in the largest whole unit: `now`, `4m`, `3h`, `2d`. */
export function formatAge(value: string) {
  const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}
