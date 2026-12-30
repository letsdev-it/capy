/**
 * Telemetry carries whole prompts, tool calls and results, so secrets are
 * hidden before anything is written down. The centrala repeats the patterns
 * (capy-core `telemetry/redact.ts`); only the runner also knows the values.
 */
const HIDDEN = '[redacted]';

const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/\b(?:gh[a-z]_|github_pat_)[A-Za-z0-9_.-]{16,}/g, HIDDEN],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bcapy_host_[A-Za-z0-9_-]{8,}/g, HIDDEN],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}/g, HIDDEN],
  [/\bAKIA[A-Z0-9]{16}\b/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, HIDDEN],
  [/\bBearer\s+[A-Za-z0-9+/=._~-]{16,}/gi, HIDDEN],
  [/\b(Authorization["']?\s*[:=]\s*["']?Basic\s+)[A-Za-z0-9+/=]{8,}/gi, `$1${HIDDEN}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, '$1'],
  // NAME_TOKEN=value, but not a reference such as NAME_TOKEN=$OTHER.
  [/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY)\\?["']?\s*[=:]\s*\\?["']?)(?![$[])[^\s"'\\,;]{6,}/g, `$1${HIDDEN}`],
  [/\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\\?["']?\s*[:=]\s*\\?["'])(?![$[])[^"'\\\s]{6,}/gi, `$1${HIDDEN}`],
];
const SECRET_KEY = /^(?:password|passwd|secret|token|authorization|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/i;
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|KEY|CREDENTIAL/i;
const MAX_TEXT = 100_000;
const MAX_JSON = 400_000;

export class Redactor {
  private readonly values = new Set<string>();

  constructor(env: Record<string, string | undefined> = {}) {
    for (const [name, value] of Object.entries(env)) if (SECRET_ENV.test(name)) this.add(value);
  }

  /** A secret known by its value, e.g. a token just issued. */
  add(value: string | undefined) {
    if (value && value.length >= 12) this.values.add(value);
  }

  text(value: string): string {
    let result = value;
    for (const secret of this.values) result = result.replaceAll(secret, HIDDEN);
    for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
    return result;
  }

  /** Hides secrets at any depth and keeps the size within what is worth sending. */
  content(value: unknown): unknown {
    const clean = this.walk(value);
    const json = JSON.stringify(clean);
    if (json === undefined || json.length <= MAX_JSON) return clean;
    return clip(json, MAX_JSON / 2);
  }

  private walk(value: unknown): unknown {
    if (typeof value === 'string') return clip(this.text(value), MAX_TEXT);
    if (Array.isArray(value)) return value.map(v => this.walk(v));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [key, typeof v === 'string' && SECRET_KEY.test(key) ? HIDDEN : this.walk(v)]),
      );
    }
    return value;
  }
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n… [${text.length - max} more characters]` : text;
