import { createContext, useContext, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  FormControlLabel,
  IconButton,
  Menu,
  ListSubheader,
  MenuItem,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Close from '@material-ui/icons/Close';
import { MONO } from '@letsdev-it/capy-react';
import { free, toIds, toTitles } from './draft';
import { Choice, Input } from './inputs';
import type { Draft, Field, Output, Settings, Variable } from './types';

/**
 * The settings of a block, drawn from what it says about them. Only
 * kinds of fields are known here, and no block.
 */

const useStyles = makeStyles(theme => ({
  fields: { display: 'flex', flexDirection: 'column', gap: theme.spacing(1.5) },
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
    marginTop: theme.spacing(0.75),
    padding: theme.spacing(1, 1.5, 1.5),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
  },
  // Inside of an item a line is enough.
  nested: {
    border: 0,
    borderLeft: `2px solid ${theme.palette.divider}`,
    borderRadius: 0,
    padding: theme.spacing(0, 0, 0, 1.5),
  },
  name: {
    fontSize: 12,
    fontWeight: 500,
    color: theme.palette.text.secondary,
  },
  item: { position: 'relative' },
  remove: { position: 'absolute', top: 4, right: 4, zIndex: 1 },
  problem: { fontSize: 12, color: theme.palette.error.main },
  row: { display: 'flex', gap: theme.spacing(1) },
  tools: { marginTop: theme.spacing(1) },
  small: { fontSize: 12, padding: '0 6px', minWidth: 0 },
  check: { display: 'flex', '& [class*="MuiTypography"]': { fontSize: 13 } },
  menu: { maxHeight: 420, minWidth: 280 },
  subhead: { lineHeight: '30px', fontSize: 12 },
  type: {
    marginLeft: 'auto',
    paddingLeft: theme.spacing(2),
    fontSize: 12,
    color: theme.palette.text.secondary,
  },
  code: { fontFamily: MONO, fontSize: 12 },
}));

export type FormContext = {
  draft: Draft;
  variables: Variable[];
  /** The ways out of the block. */
  outputs: Output[];
  /** What is wrong, by the path of the setting. */
  problems: { at: string; message: string }[];
  /** An item that names a way out has another name, or is gone. */
  onRename: (from: string, to: string | null) => void;
};
const Context = createContext<FormContext | null>(null);

const TYPES: Record<string, string> = {
  string: 'text',
  boolean: 'yes or no',
  json: 'JSON',
};
export const typeName = (type: string) => {
  const base = type.replace('[]', '');
  return type.endsWith('[]')
    ? `list of ${TYPES[base] ?? base}`
    : TYPES[type] ?? type;
};

function useProblem(path: string, deep = false) {
  const { problems } = useContext(Context)!;
  const found = problems.filter(
    p => p.at === path || (deep && p.at.startsWith(`${path}.`)),
  );
  return found.length ? found.map(p => p.message).join('; ') : undefined;
}

/** Text with variables, which people see with the titles of blocks. */
function VariableText({
  id,
  label,
  help,
  value,
  lines,
  code,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  value: string;
  lines?: boolean;
  code?: boolean;
  problem?: string;
  onChange: (value: string) => void;
}) {
  const c = useStyles();
  const { draft, variables } = useContext(Context)!;
  const [text, setText] = useState(() => toTitles(value, draft));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const input = useRef<HTMLTextAreaElement | HTMLInputElement>(null);
  // Typing is never rewritten; anything else that changes the value is shown.
  const shown = toIds(text, draft) === value ? text : toTitles(value, draft);
  const write = (next: string) => {
    setText(next);
    onChange(toIds(next, draft));
  };
  const insert = (title: string) => {
    const { selectionStart: from, selectionEnd: to } = input.current ?? {};
    const at = from ?? shown.length;
    write(
      `${shown.slice(0, at)}{{${title}}}${shown.slice(to ?? shown.length)}`,
    );
    setAnchor(null);
  };
  return (
    <>
      <Input
        id={id}
        label={label}
        multiline={lines}
        minRows={lines ? 5 : undefined}
        maxRows={24}
        inputRef={input}
        value={shown}
        problem={problem}
        help={help}
        onChange={e => write(e.target.value)}
        InputProps={code ? { className: c.code } : undefined}
        tool={
          <Button
            size="small"
            color="primary"
            className={c.small}
            aria-label={`Insert a variable into ${label}`}
            onClick={e => setAnchor(e.currentTarget)}
          >
            + Variable
          </Button>
        }
      />
      <Menu
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        getContentAnchorEl={null}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        MenuListProps={{ dense: true }}
        PaperProps={{ className: c.menu }}
      >
        {variableItems(variables, c, insert)}
      </Menu>
    </>
  );
}

const ownerOf = ({ name, title }: Variable) =>
  title.slice(0, title.length - name.slice(name.indexOf('.')).length);
const OWNERS: Record<string, string> = {
  const: 'Constants',
  task: 'Task',
  run: 'Run',
  order: 'This order',
};

/** Variables under the names of the blocks they come from. */
function variableItems(
  variables: Variable[],
  c: ReturnType<typeof useStyles>,
  onPick?: (title: string) => void,
) {
  return variables.flatMap((variable, i) => {
    const { name, title, type } = variable;
    const owner = ownerOf(variable);
    const first = !i || ownerOf(variables[i - 1]) !== owner;
    return [
      ...(first
        ? [
            <ListSubheader
              key={`of ${name}`}
              disableSticky
              className={c.subhead}
            >
              {OWNERS[owner] ?? owner}
            </ListSubheader>,
          ]
        : []),
      <MenuItem
        key={name}
        value={name}
        dense
        onClick={onPick && (() => onPick(title))}
      >
        {title}
        <span className={c.type}>{typeName(type)}</span>
      </MenuItem>,
    ];
  });
}

/** JSON is stored only while it can be read. */
function JsonField({
  id,
  field,
  value,
  problem,
  onChange,
}: {
  id: string;
  field: Field & { kind: 'json' };
  value: unknown;
  problem?: string;
  onChange: (value: unknown) => void;
}) {
  const write = (v: unknown) =>
    v === undefined ? '' : JSON.stringify(v, null, 2);
  const [text, setText] = useState(() => write(value));
  const [broken, setBroken] = useState(false);
  return (
    <VariableText
      id={id}
      label={field.label}
      help={field.help}
      lines
      code
      value={text}
      problem={broken ? 'Not JSON yet, so it is not stored' : problem}
      onChange={next => {
        setText(next);
        if (!next.trim() && field.optional) {
          setBroken(false);
          onChange(undefined);
          return;
        }
        try {
          onChange(JSON.parse(next));
          setBroken(false);
        } catch {
          setBroken(true);
        }
      }}
    />
  );
}

function VariableSelect({
  id,
  label,
  value,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  problem?: string;
  onChange: (value: string) => void;
}) {
  const c = useStyles();
  const { variables, draft } = useContext(Context)!;
  const known = variables.some(v => v.name === value);
  return (
    <Input
      select
      id={id}
      label={label}
      value={value}
      problem={problem}
      onChange={e => onChange(e.target.value)}
      SelectProps={{
        renderValue: v => {
          if (!v) return 'Pick a variable';
          return (
            variables.find(x => x.name === v)?.title ??
            toTitles(`{{${v}}}`, draft).slice(2, -2)
          );
        },
      }}
    >
      {value && !known && <MenuItem value={value}>{value}</MenuItem>}
      {variableItems(variables, c)}
    </Input>
  );
}

const CONSTANTS = { string: 'Text', number: 'Number', boolean: 'Yes or no' };
type ConstantType = keyof typeof CONSTANTS;
const FIRST = { string: '', number: 0, boolean: true };

/** A number is kept as people type it until it is one. */
export function ConstantInput({
  id,
  label,
  value,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  value: string | number | boolean;
  problem?: string;
  onChange: (value: string | number | boolean) => void;
}) {
  const [typed, setTyped] = useState(String(value));
  const common = { id, label, problem };
  if (typeof value === 'boolean') {
    return (
      <Choice
        {...common}
        value={String(value)}
        onPick={next => onChange(next === 'true')}
        options={[
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ]}
      />
    );
  }
  if (typeof value === 'number') {
    return (
      <Input
        {...common}
        type="number"
        inputProps={{ step: 'any' }}
        value={Number(typed) === value ? typed : String(value)}
        onChange={e => {
          setTyped(e.target.value);
          onChange(Number(e.target.value));
        }}
      />
    );
  }
  return (
    <Input {...common} value={value} onChange={e => onChange(e.target.value)} />
  );
}

export function ConstantTypeSelect({
  id,
  value,
  variable = false,
  onChange,
}: {
  id: string;
  value: string;
  /** Offers a variable as well. */
  variable?: boolean;
  onChange: (first: string | number | boolean, type: string) => void;
}) {
  return (
    <div style={{ flex: '0 0 104px' }}>
      <Choice
        id={id}
        label="Type"
        value={value}
        onPick={type => onChange(FIRST[type as ConstantType], type)}
        options={[
          ...Object.entries(CONSTANTS).map(([type, name]) => ({
            value: type,
            label: name,
          })),
          ...(variable ? [{ value: 'variable', label: 'Variable' }] : []),
        ]}
      />
    </div>
  );
}

type Right = { value: string | number | boolean } | { variable: string };

/** A value written here, or a variable. */
function ValueField({
  id,
  label,
  value,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  value: Right;
  problem?: string;
  onChange: (value: Right) => void;
}) {
  const c = useStyles();
  const type = 'variable' in value ? 'variable' : typeof value.value;
  return (
    <div className={c.row}>
      <ConstantTypeSelect
        id={`${id}-type`}
        value={type}
        variable
        onChange={(first, to) =>
          onChange(to === 'variable' ? { variable: '' } : { value: first })
        }
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        {'variable' in value ? (
          <VariableSelect
            id={id}
            label={label}
            value={value.variable}
            problem={problem}
            onChange={variable => onChange({ variable })}
          />
        ) : (
          <ConstantInput
            key={type}
            id={id}
            label={label}
            value={value.value}
            problem={problem}
            onChange={next => onChange({ value: next })}
          />
        )}
      </div>
    </div>
  );
}

function without(value: Settings, keys: string[]): Settings {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );
}

type FieldProps = {
  field: Field;
  path: string;
  /** The settings the field is one of. */
  value: Settings;
  onChange: (value: Settings) => void;
};

function OneField({ field, path, value, onChange }: FieldProps) {
  const c = useStyles();
  const { outputs, onRename } = useContext(Context)!;
  const { key, label, help } = field;
  const problem = useProblem(path);
  const inside = useProblem(path, true);
  const current = value[key];
  const id = `setting-${path.replace(/\./g, '-')}`;
  const set = (next: unknown) =>
    onChange(
      next === undefined ? without(value, [key]) : { ...value, [key]: next },
    );
  const select = (
    options: { value: string; label: string }[],
    pick: (next: string) => void,
  ) => (
    <Choice
      id={id}
      label={label}
      value={current ?? ''}
      problem={problem}
      help={help}
      onPick={pick}
      options={[
        ...(current && !options.some(o => o.value === current)
          ? [{ value: String(current), label: String(current) }]
          : []),
        ...(current
          ? []
          : [{ value: '', label: 'Nothing picked', disabled: true }]),
        ...options,
      ]}
    />
  );

  switch (field.kind) {
    case 'choice':
      return field.none ? (
        <Choice
          id={id}
          label={label}
          value={current ?? ''}
          problem={problem}
          help={help}
          onPick={next => set(next || undefined)}
          options={[{ value: '', label: field.none }, ...field.options]}
        />
      ) : (
        select(field.options, set)
      );
    case 'number':
      return (
        <Input
          id={id}
          label={label}
          type="number"
          inputProps={{ min: 0, step: 'any' }}
          value={current ?? ''}
          problem={problem}
          help={help}
          onChange={e =>
            set(e.target.value === '' ? undefined : Number(e.target.value))
          }
        />
      );
    case 'text': {
      const write = (text: string) =>
        set(field.optional && !text ? undefined : text);
      return field.variables ? (
        <VariableText
          id={id}
          label={label}
          help={help}
          lines={field.lines}
          value={String(current ?? '')}
          problem={problem}
          onChange={write}
        />
      ) : (
        <Input
          id={id}
          label={label}
          multiline={field.lines}
          value={current ?? ''}
          problem={problem}
          help={help}
          onChange={e => write(e.target.value)}
        />
      );
    }
    case 'flag':
      return (
        <FormControlLabel
          className={c.check}
          control={
            <Checkbox
              size="small"
              color="primary"
              checked={current === true}
              onChange={e => set(e.target.checked ? true : undefined)}
            />
          }
          label={label}
        />
      );
    case 'json':
      return (
        <JsonField
          id={id}
          field={field}
          value={current}
          problem={inside}
          onChange={set}
        />
      );
    case 'variable':
      return (
        <VariableSelect
          id={id}
          label={label}
          value={String(current ?? '')}
          problem={problem}
          onChange={set}
        />
      );
    case 'value':
      return (
        <ValueField
          id={id}
          label={label}
          value={(current as Right) ?? { value: '' }}
          problem={inside}
          onChange={set}
        />
      );
    case 'exits': {
      const picked = (current as string[] | undefined) ?? [];
      // One that is gone stays here until it is taken off.
      const gone = picked.filter(x => !outputs.some(o => o.id === x));
      return (
        <div>
          <div className={c.name}>{label}</div>
          {[
            ...outputs.map(o => ({ id: o.id, label: o.label || o.id })),
            ...gone.map(x => ({ id: x, label: `${x} (gone)` })),
          ].map(o => (
            <FormControlLabel
              key={o.id}
              className={c.check}
              control={
                <Checkbox
                  size="small"
                  color="primary"
                  checked={picked.includes(o.id)}
                  onChange={e => {
                    const next = e.target.checked
                      ? [...picked, o.id]
                      : picked.filter(x => x !== o.id);
                    set(next.length ? next : undefined);
                  }}
                />
              }
              label={o.label}
            />
          ))}
          {inside && <div className={c.problem}>{inside}</div>}
        </div>
      );
    }
    case 'group':
      return (
        <div role="group" aria-label={label}>
          <div className={c.name}>{label}</div>
          <div className={`${c.group} ${path.includes('.') ? c.nested : ''}`}>
            <Fields
              fields={field.fields}
              path={path}
              value={(current as Settings) ?? {}}
              onChange={set}
            />
          </div>
          {problem && <div className={c.problem}>{problem}</div>}
        </div>
      );
    case 'variants': {
      const { options } = field;
      const option = options.find(o => o.value === current);
      return (
        <>
          {select(options, next => {
            const to = options.find(o => o.value === next)!;
            // What belonged only to the other variant goes with it.
            const old = option
              ? [
                  ...option.fields.map(f => f.key),
                  ...Object.keys(option.initial),
                ]
              : [];
            onChange({ ...without(value, old), [key]: next, ...to.initial });
          })}
          {option && (
            <Fields
              fields={option.fields}
              // These stand next to the key itself.
              path={path.slice(0, -key.length - 1)}
              value={value}
              onChange={onChange}
            />
          )}
        </>
      );
    }
    case 'list': {
      const items = (current as Settings[] | undefined) ?? [];
      const { identity, item: fields, initial, add } = field;
      const replace = (i: number, next: Settings) => {
        const [before, after] = [items[i], next].map(
          x => identity && String(x[identity] ?? ''),
        );
        if (before && after && before !== after) onRename(before, after);
        set(items.map((x, at) => (at === i ? next : x)));
      };
      return (
        <div role="group" aria-label={label}>
          <div className={c.name}>{label}</div>
          <div className={c.fields}>
            {items.map((item, i) => (
              // Items have no lasting name: people may change the one they have.
              // eslint-disable-next-line react/no-array-index-key
              <div key={i} className={`${c.group} ${c.item}`}>
                <Fields
                  fields={fields}
                  path={`${path}.${i}`}
                  value={item}
                  onChange={next => replace(i, next)}
                />
                <IconButton
                  size="small"
                  className={c.remove}
                  aria-label={`Remove ${label} ${i + 1}`}
                  onClick={() => {
                    if (identity) onRename(String(item[identity]), null);
                    set(items.filter((_, at) => at !== i));
                  }}
                >
                  <Close fontSize="small" />
                </IconButton>
              </div>
            ))}
          </div>
          {problem && <div className={c.problem}>{problem}</div>}
          <Button
            size="small"
            color="primary"
            className={c.tools}
            onClick={() =>
              set([
                ...items,
                identity
                  ? {
                      ...initial,
                      [identity]: free(
                        `${initial[identity]}_${items.length + 1}`,
                        name => items.some(x => x[identity] === name),
                      ),
                    }
                  : initial,
              ])
            }
          >
            {add}
          </Button>
        </div>
      );
    }
    default:
      return null;
  }
}

function Fields({
  fields,
  path,
  value,
  onChange,
}: {
  fields: Field[];
  /** Empty for the settings of the block itself. */
  path: string;
  value: Settings;
  onChange: (value: Settings) => void;
}) {
  return (
    <>
      {fields.map(field => (
        <OneField
          key={field.key}
          field={field}
          path={path ? `${path}.${field.key}` : field.key}
          value={value}
          onChange={onChange}
        />
      ))}
    </>
  );
}

export function BlockForm({
  fields,
  value,
  onChange,
  ...context
}: FormContext & {
  fields: Field[];
  value: Settings;
  onChange: (value: Settings) => void;
}) {
  const c = useStyles();
  return (
    <Context.Provider value={context}>
      <div className={c.fields}>
        <Fields fields={fields} path="" value={value} onChange={onChange} />
      </div>
    </Context.Provider>
  );
}
