import type { Operator, Test } from './comparison';
import type { WorkflowDefinition } from './definition';
import {
  isList,
  type Scope,
  typeOfReference,
  valueOf,
  type VariableType,
} from './variables';

/** One comparison of a condition block. */

const ORDERED: Operator[] = ['lt', 'lte', 'gt', 'gte'];

/** Why the comparison makes no sense; undefined when it does. */
export function testProblem(
  definition: Pick<WorkflowDefinition, 'blocks' | 'constants'>,
  { left, op, right }: Test,
): string | undefined {
  const typeOf = (reference: string) => typeOfReference(definition, reference);
  const type = typeOf(left);
  if (!type) return `unknown variable ${left}`;
  const other =
    'variable' in right
      ? typeOf(right.variable)
      : (typeof right.value as VariableType);
  if (!other)
    return `unknown variable ${(right as { variable: string }).variable}`;
  if (op === 'contains') {
    if (type === 'string' && other === 'string') return undefined;
    return type === `${other}[]`
      ? undefined
      : `${left} (${type}) cannot contain a ${other}`;
  }
  if (type === 'json' || other === 'json' || isList(type) || isList(other))
    return `${left} (${type}) cannot be compared with a ${other}`;
  if (type !== other)
    return `${left} is a ${type} and is compared with a ${other}`;
  return ORDERED.includes(op) && type !== 'number'
    ? `${left} is a ${type}, which has no order`
    : undefined;
}

/** Nothing holds about a variable that has no value yet. */
export function holds({ left, op, right }: Test, scope: Scope): boolean {
  const a = valueOf(scope, left);
  const b = 'variable' in right ? valueOf(scope, right.variable) : right.value;
  if (a === undefined || a === null || b === undefined || b === null)
    return false;
  switch (op) {
    case 'eq':
      return a === b;
    case 'ne':
      return a !== b;
    case 'lt':
      return a < b;
    case 'lte':
      return a <= b;
    case 'gt':
      return a > b;
    case 'gte':
      return a >= b;
    default:
      return (a as string | unknown[]).includes(b as string);
  }
}
