import type { Fill } from './blocks/actions';
import type { WorkflowDefinition } from './definition';
import { ROLE, type SystemParts } from './orders';
import {
  onlyVariable,
  renderTemplate,
  replaceVariables,
  templateVariables,
} from './template';
import type { OrderFacts } from './types';
import { givenBy, isList, typeOfReference, valueOf } from './variables';

/** An array as one value; a list is written item by item instead. */
export const asText = (value: unknown) =>
  Array.isArray(value) ? JSON.stringify(value) : value;

type Facts = Pick<OrderFacts, 'task' | 'run' | 'steps'>;

const scopeOf = (
  workflow: WorkflowDefinition,
  { task, run, steps = [] }: Facts,
) => ({ ...workflow, task, run, steps, given: givenBy(workflow, steps) });

/** A text of a workflow of format 2 with its variables filled in. */
export function fillIn(
  workflow: WorkflowDefinition,
  text: string,
  facts: Facts,
): string {
  const scope = scopeOf(workflow, facts);
  return renderTemplate(text, variable => {
    const found = valueOf(scope, variable);
    const type = typeOfReference(workflow, variable);
    return type && isList(type) ? found : asText(found);
  });
}

/** A variable of the order or of the run. */
function orderValues(
  workflow: WorkflowDefinition,
  facts: Facts,
  { values, parts }: SystemParts,
) {
  const own = new Map<string, unknown>([
    ...Object.entries(values),
    ...parts.map(p => [p.name, p.text] as const),
  ]);
  const scope = scopeOf(workflow, facts);
  return (variable: string) => {
    const [, name] = /^order\.(.+)$/.exec(variable) ?? [];
    if (name) return own.get(name);
    const found = valueOf(scope, variable);
    const type = typeOfReference(workflow, variable);
    return type && isList(type) ? found : asText(found);
  };
}

/** A text that is itself a part of an order. */
export const fillPart = (
  workflow: WorkflowDefinition,
  text: string,
  facts: Facts,
  system: SystemParts,
) => renderTemplate(text, orderValues(workflow, facts, system));

const PARAGRAPHS = /\n{2,}/;

/**
 * An order for work on a repository: the text of the workflow with what
 * the system says put in its places, or after the text when it has none. The
 * rules come last, so nothing in a text can leave them out.
 */
export function fillOrder(
  workflow: WorkflowDefinition,
  text: string,
  facts: Facts,
  system: SystemParts,
): string {
  const { parts, rules } = system;
  const value = orderValues(workflow, facts, system);
  const isEmpty = (variable: string) =>
    [undefined, null, ''].includes(value(variable) as any);
  const paragraphs = text.split(PARAGRAPHS);
  // One with nothing but variables goes when all of them are empty.
  const said = paragraphs.filter(paragraph => {
    const names = templateVariables(paragraph);
    const words = replaceVariables(paragraph, () => '').trim();
    return words || !names.every(isEmpty);
  });
  const named = templateVariables(text);
  const left = parts.filter(p => p.text && !named.includes(`order.${p.name}`));
  // The rules go on with the paragraph about the role when it is the last.
  const goesOn = left.length
    ? left.at(-1)!.name === ROLE
    : paragraphs.at(-1)!.includes(`order.${ROLE}`);
  return [
    [
      ...said.map(paragraph => renderTemplate(paragraph, value)),
      ...left.map(p => p.text),
    ].join('\n\n'),
    rules.text,
  ].join(goesOn ? '\n' : '\n\n');
}

/** The same for programs: nothing is added to a text for people to read. */
export function filler(workflow: WorkflowDefinition, facts: Facts): Fill {
  const scope = scopeOf(workflow, facts);
  const plain = (value: unknown) => {
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  const text: Fill['text'] = (template, change = value => value) =>
    replaceVariables(template, variable =>
      change(plain(valueOf(scope, variable))),
    );
  return {
    text,
    value: template => {
      const variable = onlyVariable(template);
      return variable ? valueOf(scope, variable) ?? null : text(template);
    },
  };
}
