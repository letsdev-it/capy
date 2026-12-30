import { diffArrays } from 'diff';

type Edit = {
  start: number;
  end: number;
  lines: string[];
  side: 'local' | 'remote';
};

function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function edits(base: string[], next: string[], side: Edit['side']): Edit[] {
  const result: Edit[] = [];
  let position = 0;
  let current: Edit | undefined;
  for (const part of diffArrays(base, next)) {
    if (!part.added && !part.removed) {
      if (current) result.push(current);
      current = undefined;
      position += part.value.length;
    } else {
      current ??= { start: position, end: position, lines: [], side };
      if (part.removed) {
        position += part.value.length;
        current.end = position;
      } else {
        current.lines.push(...part.value);
      }
    }
  }
  if (current) result.push(current);
  return result;
}

function render(
  base: string[],
  start: number,
  end: number,
  changes: Edit[],
): string {
  let position = start;
  let text = '';
  for (const change of changes) {
    text += base.slice(position, change.start).join('') + change.lines.join('');
    position = change.end;
  }
  return text + base.slice(position, end).join('');
}

/** Merge line changes, retaining original line terminators in all segments. */
export function merge(
  base: string,
  local: string,
  remote: string,
): Array<{ text: string } | { local: string; remote: string; base: string }> {
  const original = lines(base);
  const changes = [
    ...edits(original, lines(local), 'local'),
    ...edits(original, lines(remote), 'remote'),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
  const result: Array<
    { text: string } | { local: string; remote: string; base: string }
  > = [];
  const append = (text: string) => {
    if (!text) return;
    const last = result[result.length - 1];
    if (last && 'text' in last) last.text += text;
    else result.push({ text });
  };
  let position = 0;
  for (let i = 0; i < changes.length; ) {
    const group = [changes[i++]];
    const start = group[0].start;
    let end = group[0].end;
    // Insertions at a shared position overlap each other. An insertion at
    // the boundary of a replacement remains independent of that replacement.
    while (i < changes.length) {
      const next = changes[i];
      if (
        !(
          next.start < end ||
          (start === end && next.start === start && next.end === start)
        )
      )
        break;
      group.push(next);
      end = Math.max(end, next.end);
      i++;
    }
    append(original.slice(position, start).join(''));
    const left = group.filter(change => change.side === 'local');
    const right = group.filter(change => change.side === 'remote');
    const localText = render(original, start, end, left);
    const remoteText = render(original, start, end, right);
    if (!left.length) append(remoteText);
    else if (!right.length || localText === remoteText) append(localText);
    else
      result.push({
        local: localText,
        remote: remoteText,
        base: original.slice(start, end).join(''),
      });
    position = end;
  }
  append(original.slice(position).join(''));
  return result;
}
