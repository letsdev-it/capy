import {
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useMemo,
  useState,
} from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputBase,
  Tooltip,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import AccountTree from '@material-ui/icons/AccountTree';
import Close from '@material-ui/icons/Close';
import DeleteOutline from '@material-ui/icons/DeleteOutline';
import ErrorOutline from '@material-ui/icons/ErrorOutline';
import RedoIcon from '@material-ui/icons/Redo';
import UndoIcon from '@material-ui/icons/Undo';
import Alert from '@material-ui/lab/Alert';
import { BlockIcon, MISSING_LOOK, TRIGGER_LOOK } from '../BlockFace';
import { Errors } from '../boardApi';
import { MONO } from '@letsdev-it/capy-react';
import { START } from '../workflowLayout';
import { WorkflowVersions } from '../WorkflowVersions';
import type { Look, Point } from '../workflowTypes';
import { Additions } from './Additions';
import {
  BlockForm,
  ConstantInput,
  ConstantTypeSelect,
  typeName,
} from './BlockForm';
import { Canvas, drawingOf, placesOf } from './Canvas';
import {
  addOffer,
  addTrigger,
  change,
  connect,
  kindOf,
  removeBlock,
  removeTrigger,
  replaceBlock,
  renameWay,
} from './draft';
import { Choice, Input } from './inputs';
import { droppedPiece, Palette, type Piece } from './Palette';
import type {
  BlockKind,
  Check,
  Constant,
  Draft,
  Problem,
  Variable,
  Work,
} from './types';
import { type Saving, useDraft } from './useDraft';

const START_LOOK: Look = { icon: 'M8 5v14l11-7z', color: 'blue' };

const useStyles = makeStyles(theme => ({
  paper: {
    width: '96vw',
    height: '94vh',
    maxHeight: 'none',
    margin: 0,
    overflow: 'hidden',
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    minHeight: 52,
    padding: theme.spacing(0, 1, 0, 1.5),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  // Text that turns into a field under the pointer.
  name: {
    fontWeight: 600,
    '& input': {
      padding: '5px 8px',
      border: '1px solid transparent',
      borderRadius: theme.shape.borderRadius,
      '&:hover': { borderColor: theme.palette.divider },
      '&:focus': {
        borderColor: theme.palette.primary.main,
        background: theme.palette.background.default,
      },
    },
  },
  muted: { fontSize: 13, color: theme.palette.text.secondary },
  grow: { flex: 1 },
  notes: { padding: theme.spacing(0, 2, 1) },
  body: { flex: 1, minHeight: 0, display: 'grid' },
  side: {
    position: 'relative',
    minHeight: 0,
    borderLeft: `1px solid ${theme.palette.divider}`,
  },
  scroll: { height: '100%', overflow: 'auto' },
  grip: {
    position: 'absolute',
    zIndex: 1,
    top: 0,
    bottom: 0,
    left: -3,
    width: 6,
    cursor: 'col-resize',
    '&:hover': { background: theme.palette.primary.main },
  },
  part: {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1.5),
    padding: theme.spacing(2),
    '& + &': { borderTop: `1px solid ${theme.palette.divider}` },
  },
  what: { display: 'flex', alignItems: 'center', gap: theme.spacing(1.25) },
  whatName: { fontSize: 14, fontWeight: 600 },
  heading: { fontSize: 13, fontWeight: 600 },
  row: { display: 'flex', gap: theme.spacing(1), alignItems: 'flex-end' },
  variable: {
    display: 'flex',
    alignItems: 'baseline',
    gap: theme.spacing(1),
    width: '100%',
    padding: '3px 6px',
    margin: '0 -6px',
    font: 'inherit',
    fontSize: 12,
    textAlign: 'left',
    color: theme.palette.text.primary,
    background: 'none',
    border: 0,
    borderRadius: theme.shape.borderRadius,
    cursor: 'copy',
    '& code': { flex: 1, fontFamily: MONO, overflowWrap: 'anywhere' },
    '&:hover': { background: theme.palette.action.hover },
  },
  link: {
    font: 'inherit',
    fontSize: 13,
    textAlign: 'left',
    color: theme.palette.text.primary,
    background: 'none',
    border: `1px solid ${theme.palette.divider}`,
    borderLeft: `2px solid ${theme.palette.error.main}`,
    borderRadius: theme.shape.borderRadius,
    padding: theme.spacing(0.75, 1.25),
    '& strong': { fontWeight: 600 },
  },
  opens: {
    cursor: 'pointer',
    '&:hover': { borderColor: theme.palette.primary.main },
  },
  problem: { fontSize: 13, color: theme.palette.error.main },
  newer: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 1.25),
    fontSize: 13,
    border: `1px solid ${theme.palette.divider}`,
    borderLeft: `2px solid ${theme.palette.primary.main}`,
    borderRadius: theme.shape.borderRadius,
  },
}));

const SAVING: Record<Saving, string> = {
  saved: 'Draft saved',
  saving: 'Saving…',
  conflict: 'Not saved',
  failed: 'Not saved',
};

type Update = (next: (work: Work) => Work) => void;

/** Where something leads, for people who would rather pick than draw. */
function LeadsTo({
  id,
  label,
  draft,
  to,
  allowed,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  draft: Draft;
  to: string | null;
  allowed: (block: string) => boolean;
  problem?: string;
  onChange: (to: string | null) => void;
}) {
  return (
    <Choice
      beside
      id={id}
      label={label}
      value={to && to in draft.blocks ? to : ''}
      problem={problem}
      onPick={next => onChange(next || null)}
      options={[
        { value: '', label: 'Nowhere yet' },
        ...Object.entries(draft.blocks)
          .filter(([block]) => block === to || allowed(block))
          .map(([block, { title }]) => ({
            value: block,
            label: title || block,
          })),
      ]}
    />
  );
}

/** What stands at the top of the settings, with the way to take it off. */
function What({
  look,
  title,
  about,
  onRemove,
}: {
  look?: Look;
  title: string;
  about?: string;
  onRemove?: () => void;
}) {
  const c = useStyles();
  return (
    <>
      <div className={c.what}>
        <BlockIcon look={look} />
        <span className={`${c.whatName} ${c.grow}`}>{title}</span>
        {onRemove && (
          <Tooltip title="Remove">
            <IconButton
              size="small"
              aria-label={`Remove ${title}`}
              onClick={onRemove}
            >
              <DeleteOutline fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </div>
      {about && <div className={c.muted}>{about}</div>}
    </>
  );
}

/** What later blocks can read of this one, ready to be copied. */
function Gives({ variables }: { variables: Variable[] }) {
  const c = useStyles();
  const [copied, setCopied] = useState<string>();
  if (!variables.length) return null;
  return (
    <div className={c.part}>
      <div>
        <div className={c.heading}>What others can read of it</div>
        <div className={c.muted}>Click a variable to copy it.</div>
      </div>
      <div>
        {variables.map(({ name, title, type }) => (
          <button
            key={name}
            type="button"
            className={c.variable}
            onClick={() => {
              navigator.clipboard?.writeText(`{{${title}}}`);
              setCopied(name);
            }}
          >
            <code>{`{{${title}}}`}</code>
            <span className={c.muted}>
              {copied === name ? 'copied' : typeName(type)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Blocks are never changed behind the back of people. */
function Newer({
  text,
  action,
  onUpdate,
}: {
  text: string;
  action: string;
  onUpdate: () => void;
}) {
  const c = useStyles();
  return (
    <div className={c.newer}>
      <span className={c.grow}>{text}</span>
      <Button
        size="small"
        color="primary"
        style={{ whiteSpace: 'nowrap' }}
        onClick={onUpdate}
      >
        {action}
      </Button>
    </div>
  );
}

function BlockSettings({
  id,
  work: { draft },
  check,
  kinds,
  update,
  onRemove,
}: {
  id: string;
  work: Work;
  check: Check;
  kinds: BlockKind[];
  update: Update;
  onRemove: () => void;
}) {
  const c = useStyles();
  const block = draft.blocks[id];
  const kind = kindOf(kinds, block);
  const {
    outputs = [],
    adds = [],
    variables = [],
    newer,
  } = check.blocks[id] ?? {};
  const problems = check.problems.filter(p => p.block === id);
  const at = (place: string) =>
    problems
      .filter(p => p.at === place)
      .map(p => p.message)
      .join('; ') || undefined;
  const patch = (next: Parameters<typeof change>[2]) =>
    update(w => ({ ...w, draft: change(w.draft, id, next) }));
  const gone = Object.keys(block.next).filter(
    o => !outputs.some(x => x.id === o),
  );
  const fields = kind?.fields ?? [];
  const gives = check.variables.filter(
    v => v.name.startsWith(`${id}.`) && !v.name.endsWith('.count'),
  );
  // Settings with several variants have more keys than fields.
  const keys = new Set([
    ...fields.map(f => f.key),
    ...Object.keys(block.config),
  ]);
  const shown = (p: Problem) =>
    !!p.at &&
    (['title', 'max_passes'].includes(p.at) ||
      outputs.some(o => o.id === p.at) ||
      keys.has(p.at.split('.')[0]));
  return (
    <>
      <div className={c.part}>
        <What
          look={kind ? kind.look : MISSING_LOOK}
          title={kind?.title ?? 'Missing block'}
          about={
            kind?.description ??
            `Here was the block “${block.type}”, version ${block.version}. Its ways and settings are kept for when its plugin is installed again.`
          }
          onRemove={onRemove}
        />
        {problems
          .filter(p => !shown(p))
          .map(p => (
            <div key={p.message} className={c.problem}>
              {p.message[0].toUpperCase() + p.message.slice(1)}
            </div>
          ))}
        {newer && newer.version !== block.version && (
          <Newer
            text="There is a newer version of this block. Your settings are carried over."
            action="Update the block"
            onUpdate={() => patch(newer)}
          />
        )}
        {!kind && (
          <Choice
            id="block-replace"
            label="Put another block here"
            value=""
            onPick={picked => {
              const [k, i] = picked.split('/').map(Number);
              const to = kinds[k];
              update(w => ({
                ...w,
                draft: replaceBlock(w.draft, id, to, to.offers[i]),
              }));
            }}
            options={[
              { value: '', label: 'Pick a block', disabled: true },
              ...kinds.flatMap((other, k) =>
                other.offers.flatMap((offer, i) =>
                  !offer.only || offer.only === draft.kind
                    ? [{ value: `${k}/${i}`, label: offer.title }]
                    : [],
                ),
              ),
            ]}
          />
        )}
        <Input
          id="block-title"
          label="Name"
          value={block.title}
          problem={at('title')}
          help={
            gives.length
              ? `Its variables begin with this name: {{${gives[0].title}}}`
              : undefined
          }
          onChange={e => patch({ title: e.target.value })}
        />
      </div>
      {fields.length > 0 && (
        <div className={c.part}>
          <div className={c.heading}>Settings</div>
          <BlockForm
            // Another block has other fields to be typed in.
            key={id}
            fields={fields}
            value={block.config}
            onChange={config => patch({ config })}
            draft={draft}
            variables={[...variables, ...check.variables]}
            outputs={outputs}
            problems={problems.flatMap(p =>
              p.at ? [{ at: p.at, message: p.message }] : [],
            )}
            onRename={(from, to) =>
              update(w => ({
                ...w,
                draft: change(w.draft, id, {
                  next: renameWay(w.draft.blocks[id].next, from, to),
                }),
              }))
            }
          />
        </div>
      )}
      {adds.length > 0 && (
        <div className={c.part}>
          <div className={c.heading}>What the system adds</div>
          <Additions adds={adds} />
        </div>
      )}
      {outputs.length + gone.length > 0 && (
        <div className={c.part}>
          <div className={c.heading}>Ways out</div>
          {outputs.map(output => (
            <LeadsTo
              key={output.id}
              id={`way-${output.id}`}
              label={output.label || 'Next'}
              draft={draft}
              to={block.next[output.id] ?? null}
              allowed={to => {
                const takes = check.blocks[to]?.takes;
                return !takes || takes === output.gives;
              }}
              problem={at(output.id)}
              onChange={to =>
                update(w => ({
                  ...w,
                  draft: connect(w.draft, id, output.id, to),
                }))
              }
            />
          ))}
          {gone.map(output => (
            <div key={output} className={c.row}>
              <span className={`${c.problem} ${c.grow}`}>
                “{output}” is no longer a way out
              </span>
              <Button
                size="small"
                onClick={() =>
                  update(w => ({
                    ...w,
                    draft: connect(w.draft, id, output, null),
                  }))
                }
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
      {kind?.guarded && (
        <div className={c.part}>
          <div className={c.heading}>Loops</div>
          <Input
            id="block-passes"
            type="number"
            label="Most times in a run"
            placeholder="10"
            inputProps={{ min: 1, max: 99 }}
            value={block.max_passes ?? ''}
            problem={at('max_passes')}
            help="After that a person decides whether to go on. 10 if empty."
            onChange={e =>
              patch({
                max_passes: e.target.value ? Number(e.target.value) : undefined,
              })
            }
          />
        </div>
      )}
      <Gives variables={gives} />
    </>
  );
}

function Constants({ draft, update }: { draft: Draft; update: Update }) {
  const c = useStyles();
  const [name, setName] = useState('');
  const entries = Object.entries(draft.constants);
  const put = (constants: Record<string, Constant>) =>
    update(w => ({ ...w, draft: { ...w.draft, constants } }));
  const valid = /^[a-z][a-z0-9_]*$/.test(name) && !(name in draft.constants);
  return (
    <div className={c.part}>
      <div className={c.heading}>Constants</div>
      <div className={c.muted}>
        Values used in many places. Blocks read them as {'{{const.name}}'}.
      </div>
      {entries.map(([key, value]) => (
        <div key={key} className={c.row}>
          <ConstantTypeSelect
            id={`constant-${key}-type`}
            value={typeof value}
            onChange={first => put({ ...draft.constants, [key]: first })}
          />
          <ConstantInput
            key={typeof value}
            id={`constant-${key}`}
            label={key}
            value={value}
            onChange={next => put({ ...draft.constants, [key]: next })}
          />
          <IconButton
            size="small"
            aria-label={`Remove ${key}`}
            onClick={() =>
              put(Object.fromEntries(entries.filter(([k]) => k !== key)))
            }
          >
            <Close fontSize="small" />
          </IconButton>
        </div>
      ))}
      <div className={c.row}>
        <Input
          id="constant-name"
          data-own-undo
          label="New constant"
          placeholder="max_rounds"
          value={name}
          problem={
            name && !valid
              ? 'A new name of small letters, digits and _'
              : undefined
          }
          onChange={e => setName(e.target.value)}
        />
        <Button
          size="small"
          color="primary"
          disabled={!valid}
          onClick={() => {
            put({ ...draft.constants, [name]: '' });
            setName('');
          }}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

const eventName = (kinds: BlockKind[], on: string) =>
  kinds.flatMap(k => k.events).find(e => e.on === on)?.label ?? on;

function ProblemList({
  draft,
  kinds,
  check: { problems, blocks },
  onSelect,
}: {
  draft: Draft;
  kinds: BlockKind[];
  check: Check;
  onSelect: (id: string) => void;
}) {
  const c = useStyles();
  return (
    <div className={c.part}>
      <div className={c.heading}>
        {problems.length ? 'To fix before publishing' : 'Problems'}
      </div>
      {!problems.length && <div className={c.muted}>Nothing is wrong.</div>}
      {problems.map(({ block, at, message }) => {
        const key = `${block}/${at}/${message}`;
        const trigger = draft.triggers.find(t => t.id === block);
        const title =
          block &&
          (draft.blocks[block]?.title ||
            (trigger && eventName(kinds, trigger.on)));
        const way = block && blocks[block]?.outputs.find(o => o.id === at);
        const place = (way && way.label) || at;
        return block ? (
          <button
            key={key}
            type="button"
            className={`${c.link} ${c.opens}`}
            onClick={() => onSelect(block)}
          >
            <strong>{title || block}</strong>
            {place ? ` (${place})` : ''}: {message}
          </button>
        ) : (
          <div key={key} className={c.link}>
            {message[0].toUpperCase() + message.slice(1)}
          </div>
        );
      })}
    </div>
  );
}

type Asked = 'publish' | 'discard' | null;

/** Makes and changes a workflow without code. */
export default function WorkflowEditor({
  id,
  close,
  published,
}: {
  id: string;
  close: () => void;
  published: () => void;
}) {
  const c = useStyles();
  const editor = useDraft(id);
  const { work, check, kinds, base, exists, saving, messages, update } = editor;
  const { history, go } = editor;
  const [selected, setSelected] = useState<string | null>(null);
  const [asked, setAsked] = useState<Asked>(null);
  const [versions, setVersions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(360);
  const places = useMemo(
    () =>
      work && check && kinds ? placesOf(drawingOf(work, check, kinds)) : {},
    [work, check, kinds],
  );

  /**
   * As long as the drawing arranges itself, it does so after every change.
   * Once people have put something somewhere, all blocks stay in their places.
   */
  const redraw = (next: (work: Work) => Work, place = false) =>
    update(w => {
      const arranged = !place && !Object.keys(w.layout).length;
      const done = next({ ...w, layout: { ...places, ...w.layout } });
      return arranged ? { ...done, layout: {} } : done;
    });
  const remove = (item: string) => {
    redraw(w =>
      item in w.draft.blocks
        ? removeBlock(w, kinds!, item)
        : removeTrigger(w, item),
    );
    setSelected(null);
  };

  /** At the place it was dropped, or else below what is selected. */
  const add = (piece: Piece, dropped?: Point) => {
    const { draft } = work!;
    const others = Object.values(places);
    const near = selected ? places[selected] : undefined;
    const spot = near
      ? { x: near.x, y: near.y + 170 }
      : {
          x: others.length ? Math.min(...others.map(p => p.x)) : 0,
          y: others.length ? Math.max(...others.map(p => p.y)) + 150 : 0,
        };
    // Never right on top of another block.
    while (
      others.some(
        p => Math.abs(p.x - spot.x) < 230 && Math.abs(p.y - spot.y) < 110,
      )
    )
      spot.x += 250;
    const at = dropped ?? spot;
    let added = '';
    if ('on' in piece) {
      redraw(w => {
        const { added: made, ...rest } = addTrigger(w, piece.on, at);
        added = made;
        return rest;
      }, !!dropped);
    } else {
      const { kind, offer } = piece;
      const outputs = (selected && check!.blocks[selected]?.outputs) || [];
      const open = outputs.find(
        o => !draft.blocks[selected!]?.next[o.id] && o.gives === offer.takes,
      );
      const waits =
        (selected === START && !draft.start) ||
        draft.triggers.some(t => t.id === selected && !t.to);
      const from =
        !dropped && (open || waits)
          ? { block: selected!, output: open?.id }
          : undefined;
      redraw(w => {
        const { added: made, ...rest } = addOffer(
          w,
          kinds!,
          kind,
          offer,
          at,
          from,
        );
        added = made;
        return rest;
      }, !!dropped);
    }
    setSelected(added);
  };

  const resize = (e: ReactMouseEvent) => {
    e.preventDefault();
    const { clientX } = e;
    const move = (m: MouseEvent) =>
      setWidth(Math.min(720, Math.max(300, width + clientX - m.clientX)));
    const stop = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', stop);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', stop);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || versions) return;
    const key = e.key.toLowerCase();
    const redo = key === 'y' || (key === 'z' && e.shiftKey);
    if (!redo && key !== 'z') return;
    // Fields that are no part of the draft undo their text by themselves.
    if ((e.target as Element).closest('[data-own-undo]')) return;
    e.preventDefault();
    go(redo ? 'redo' : 'undo');
  };

  const { next = 0, problems = [], changed = false, current } = check ?? {};
  const moved = !!base && !changed;
  const ready = exists && !problems.length && saving === 'saved';
  const confirm = async () => {
    setBusy(true);
    const done =
      asked === 'publish' ? await editor.publish() : await editor.discard();
    setBusy(false);
    setAsked(null);
    if (!done) return;
    published();
    close();
  };

  const trigger = work?.draft.triggers.find(t => t.id === selected);
  let side = null;
  if (work && check && kinds) {
    const { draft } = work;
    // Until the backend has answered, one just updated still seems old.
    const older = Object.entries(check.blocks).flatMap(([block, { newer }]) =>
      newer && draft.blocks[block]?.version !== newer.version
        ? [[block, newer] as const]
        : [],
    );
    const takesResult = (to: string) => {
      const takes = check.blocks[to]?.takes;
      return !takes || takes === 'result';
    };
    if (selected && selected in draft.blocks) {
      side = (
        <BlockSettings
          // Fields keep what is being typed, which is not what came back.
          key={history.turn}
          id={selected}
          work={work}
          check={check}
          kinds={kinds}
          update={update}
          onRemove={() => remove(selected)}
        />
      );
    } else if (trigger || selected === START) {
      const from = trigger?.id ?? START;
      side = (
        <div className={c.part}>
          <What
            look={trigger ? TRIGGER_LOOK : START_LOOK}
            title={trigger ? eventName(kinds, trigger.on) : 'Start'}
            about={
              trigger
                ? 'A trigger. When this happens, whatever goes on is stopped and the task goes on from here.'
                : 'Every run begins here.'
            }
            onRemove={trigger && (() => remove(trigger.id))}
          />
          {check.problems
            .filter(p => trigger && p.block === trigger.id)
            .map(p => (
              <div key={p.message} className={c.problem}>
                {p.message[0].toUpperCase() + p.message.slice(1)}
              </div>
            ))}
          <LeadsTo
            id="way-first"
            label="Leads to"
            draft={draft}
            to={trigger ? trigger.to : draft.start}
            allowed={takesResult}
            onChange={to =>
              update(w => ({ ...w, draft: connect(w.draft, from, null, to) }))
            }
          />
        </div>
      );
    } else {
      side = (
        <>
          <ProblemList
            draft={draft}
            kinds={kinds}
            check={check}
            onSelect={setSelected}
          />
          {older.length > 0 && (
            <div className={c.part}>
              <Newer
                text={`${
                  older.length === 1
                    ? '1 block has'
                    : `${older.length} blocks have`
                } a newer version.`}
                action="Update all"
                onUpdate={() =>
                  update(w => ({
                    ...w,
                    draft: older.reduce(
                      (d, [block, newer]) => change(d, block, newer),
                      w.draft,
                    ),
                  }))
                }
              />
            </div>
          )}
          <Constants draft={draft} update={update} />
        </>
      );
    }
  }

  return (
    <Dialog
      open
      maxWidth={false}
      classes={{ paper: c.paper }}
      disableEscapeKeyDown
      onKeyDown={onKeyDown}
      PaperProps={
        { 'aria-label': 'Workflow editor' } as HTMLAttributes<HTMLElement>
      }
    >
      <div className={c.head}>
        <InputBase
          className={c.name}
          value={work?.draft.title ?? ''}
          placeholder="Name of the workflow"
          disabled={!work}
          inputProps={{
            'aria-label': 'Name of the workflow',
            size: Math.max(12, (work?.draft.title.length ?? 0) + 1),
          }}
          onChange={e => {
            const { value: title } = e.target;
            update(w => ({ ...w, draft: { ...w.draft, title } }));
          }}
        />
        <span className={c.muted}>
          {base ? `Changes version ${base}` : 'Not published yet'}
          {(exists || saving !== 'saved') && ` · ${SAVING[saving]}`}
          {base !== null && current && current !== base
            ? ` · the current one is ${current} now`
            : ''}
        </span>
        <span className={c.grow} />
        {(['undo', 'redo'] as const).map(direction => {
          const isUndo = direction === 'undo';
          const title = isUndo ? 'Undo' : 'Redo';
          return (
            <Tooltip
              key={direction}
              title={`${title} (${isUndo ? '⌘Z' : '⇧⌘Z'})`}
            >
              {/* Around the button, as one that is off shows no text. */}
              <span>
                <IconButton
                  size="small"
                  aria-label={title}
                  disabled={!history[direction]}
                  onClick={() => go(direction)}
                >
                  {isUndo ? (
                    <UndoIcon fontSize="small" />
                  ) : (
                    <RedoIcon fontSize="small" />
                  )}
                </IconButton>
              </span>
            </Tooltip>
          );
        })}
        {problems.length > 0 && (
          <Button
            size="small"
            className={c.problem}
            startIcon={<ErrorOutline />}
            onClick={() => setSelected(null)}
          >
            {problems.length === 1
              ? '1 problem'
              : `${problems.length} problems`}
          </Button>
        )}
        <Button size="small" disabled={!base} onClick={() => setVersions(true)}>
          Versions
        </Button>
        <Button
          size="small"
          disabled={!exists}
          onClick={() => setAsked('discard')}
        >
          Discard draft
        </Button>
        <Button
          size="small"
          variant="contained"
          color="primary"
          disabled={!ready || !work}
          onClick={() => setAsked('publish')}
        >
          {moved && exists ? 'Save the drawing' : `Publish version ${next}`}
        </Button>
        <IconButton size="small" aria-label="Close the editor" onClick={close}>
          <Close fontSize="small" />
        </IconButton>
      </div>
      {messages.length > 0 && (
        <div className={c.notes}>
          <Errors messages={messages} />
        </div>
      )}
      {(saving === 'conflict' || saving === 'failed') && (
        <Alert
          severity="warning"
          action={
            <Button
              size="small"
              color="inherit"
              onClick={() =>
                saving === 'failed' && work ? editor.save() : editor.open()
              }
            >
              {saving === 'failed' ? 'Try again' : 'Open what is stored'}
            </Button>
          }
        >
          Your last changes are not stored.
        </Alert>
      )}
      {work && check && kinds && (
        <div
          className={c.body}
          style={{ gridTemplateColumns: `210px minmax(0, 1fr) ${width}px` }}
        >
          <Palette kinds={kinds} draft={work.draft} onAdd={add} />
          <Canvas
            work={work}
            check={check}
            kinds={kinds}
            selected={selected}
            onSelect={setSelected}
            onMove={(block, to) =>
              redraw(
                w => ({ ...w, layout: { ...w.layout, [block]: to } }),
                true,
              )
            }
            onConnect={(from, output, to) =>
              redraw(w => ({
                ...w,
                draft: connect(w.draft, from, output, to),
              }))
            }
            onRemove={remove}
            onDrop={(event, at) => {
              const piece = droppedPiece(event, kinds);
              if (piece) add(piece, at);
            }}
            corner={
              <Tooltip title="Let the drawing arrange itself">
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<AccountTree />}
                  onClick={() => update(w => ({ ...w, layout: {} }))}
                >
                  Arrange
                </Button>
              </Tooltip>
            }
          />
          <aside className={c.side} aria-label="Settings">
            {/* Only a help for the mouse; everything fits without it. */}
            {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
            <div className={c.grip} onMouseDown={resize} />
            <div className={c.scroll}>{side}</div>
          </aside>
        </div>
      )}
      {versions && (
        <WorkflowVersions
          id={id}
          title={work?.draft.title ?? id}
          hasDraft={exists}
          draftRevision={editor.stored}
          close={() => setVersions(false)}
          cloned={() => {
            setVersions(false);
            setSelected(null);
            editor.open();
            published();
          }}
          changed={async () => {
            // The checks of the draft are made against the current version.
            if (await editor.save()) await editor.open();
            published();
          }}
        />
      )}
      <Dialog open={!!asked} onClose={() => setAsked(null)}>
        <DialogTitle>
          {asked === 'discard' && 'Discard the draft?'}
          {asked === 'publish' &&
            (moved ? 'Save the drawing?' : `Publish version ${next}?`)}
        </DialogTitle>
        <DialogContent>
          {asked === 'discard' &&
            (base
              ? `Version ${current ?? base} stays as it is.`
              : 'The workflow was never published, so nothing of it stays.')}
          {asked === 'publish' &&
            (moved
              ? `Only the places of blocks changed, so version ${base} stays.`
              : 'New tasks and restarts will follow it. Runs that go on keep the version they started with. A published version cannot be changed.')}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAsked(null)}>Cancel</Button>
          <Button color="primary" disabled={busy} onClick={confirm}>
            {asked === 'discard' ? 'Discard' : 'Confirm'}
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
