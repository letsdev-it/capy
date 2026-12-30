/** `waiting_for_human` or `waiting-for-human` → `Waiting for human`. */
export function humanize(value: string) {
  const text = value.replace(/[-_]/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
