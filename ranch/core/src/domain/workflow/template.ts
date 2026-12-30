/**
 * Orders written in a workflow. Variables in double braces are replaced
 * once, so a value that looks like a variable stays as it is.
 */

const VARIABLE = /\{\{\s*([^{}]*?)\s*\}\}/g;

export const replaceVariables = (
  text: string,
  valueOf: (variable: string) => string,
) => text.replace(VARIABLE, (_, variable: string) => valueOf(variable));

/** The variable, when the text is nothing else. */
export function onlyVariable(text: string): string | undefined {
  const found = [...text.matchAll(VARIABLE)];
  return found.length === 1 && found[0][0] === text.trim()
    ? found[0][1]
    : undefined;
}

export const templateVariables = (text: string) =>
  [...text.matchAll(VARIABLE)].map(m => m[1]);

/** Replaces every variable by the way people read it. */
export const showTemplate = (text: string, show: (v: string) => string) =>
  text.replace(VARIABLE, (_, variable: string) => `{{${show(variable)}}}`);

/** The block whose answer a variable stands for. */
export const resultBlockOf = (variable: string) =>
  /^results\.([a-z][a-z0-9_]*)$/.exec(variable)?.[1];
/** The block whose reason a variable stands for. */
export const reasonBlockOf = (variable: string) =>
  /^reasons\.([a-z][a-z0-9_]*)$/.exec(variable)?.[1];

export const TASK_VARIABLES = ['task.title', 'task.description'];
/** Known only in a workflow around a pull request. */
export const CODE_VARIABLES = [
  'pull_request.number',
  'pull_request.revision',
  'review.feedback',
];

const showItem = (item: unknown, i: number) =>
  `${i + 1}.\n${typeof item === 'string' ? item : JSON.stringify(item)}`;

export function renderTemplate(
  text: string,
  valueOf: (variable: string) => unknown,
): string {
  return text
    .replace(VARIABLE, (_, variable: string) => {
      const value = valueOf(variable);
      // The run may have come here another way.
      if (value === undefined || value === '') return '(nothing)';
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) {
        return value.length ? value.map(showItem).join('\n\n') : '(nothing)';
      }
      return JSON.stringify(value);
    })
    .trim();
}
