/**
 * Telemetry carries whole prompts, tool calls and results. The runner
 * hides secrets before it sends anything (`runner/app/src/redact.ts`); Core
 * repeats the patterns for what comes from the board, integrations and older
 * runners.
 */
const HIDDEN = '[redacted]';

const PATTERNS: Array<[RegExp, string]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    HIDDEN,
  ],
  [/\b(?:gh[a-z]_|github_pat_)[A-Za-z0-9_.-]{16,}/g, HIDDEN],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bcapy_host_[A-Za-z0-9_-]{8,}/g, HIDDEN],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}/g, HIDDEN],
  [/\bAKIA[A-Z0-9]{16}\b/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, HIDDEN],
  [/\bBearer\s+[A-Za-z0-9+/=._~-]{16,}/gi, HIDDEN],
  [
    /\b(Authorization["']?\s*[:=]\s*["']?Basic\s+)[A-Za-z0-9+/=]{8,}/gi,
    `$1${HIDDEN}`,
  ],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, '$1'],
  // NAME_TOKEN=value, but not a reference such as NAME_TOKEN=$OTHER.
  [
    /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY)\\?["']?\s*[=:]\s*\\?["']?)(?![$[])[^\s"'\\,;]{6,}/g,
    `$1${HIDDEN}`,
  ],
  [
    /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\\?["']?\s*[:=]\s*\\?["'])(?![$[])[^"'\\\s]{6,}/gi,
    `$1${HIDDEN}`,
  ],
];
const SECRET_KEY =
  /^(?:password|passwd|secret|token|authorization|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/i;
const MAX_TEXT = 100_000;
const MAX_JSON = 400_000;

const clip = (text: string, max: number) =>
  text.length > max
    ? `${text.slice(0, max)}\n… [${text.length - max} more characters]`
    : text;

export function redact(value: string): string {
  return PATTERNS.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    value,
  );
}

function walk(value: unknown): unknown {
  if (typeof value === 'string') return clip(redact(value), MAX_TEXT);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        typeof v === 'string' && SECRET_KEY.test(key) ? HIDDEN : walk(v),
      ]),
    );
  }
  return value;
}

/** Hides secrets at any depth and limits the size. */
export function redactContent(value: unknown): unknown {
  const clean = walk(value);
  const json = JSON.stringify(clean);
  if (json === undefined || json.length <= MAX_JSON) return clean;
  return clip(json, MAX_JSON / 2);
}
