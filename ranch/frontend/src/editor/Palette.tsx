import { type DragEvent, useState } from 'react';
import { InputBase, Tooltip } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Search from '@material-ui/icons/Search';
import { BlockIcon, TRIGGER_LOOK } from '../BlockFace';
import type { Look } from '../workflowTypes';
import type { BlockKind, Draft, Offer } from './types';

/** What can be put on the drawing: a block, or a trigger for an event. */
export type Piece = { kind: BlockKind; offer: Offer } | { on: string };

const useStyles = makeStyles(theme => ({
  root: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    borderRight: `1px solid ${theme.palette.divider}`,
    background: theme.palette.background.paper,
  },
  search: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 1.5),
    borderBottom: `1px solid ${theme.palette.divider}`,
    color: theme.palette.text.secondary,
    '& input': { fontSize: 13 },
  },
  list: { flex: 1, overflow: 'auto', padding: theme.spacing(0.5, 1, 2) },
  group: {
    padding: theme.spacing(1.5, 0.5, 0.75),
    fontSize: 12,
    fontWeight: 600,
    color: theme.palette.text.secondary,
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    width: '100%',
    marginBottom: 4,
    padding: 5,
    font: 'inherit',
    fontSize: 13,
    fontWeight: 500,
    textAlign: 'left',
    color: theme.palette.text.primary,
    background: 'none',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    cursor: 'grab',
    '&:hover, &:focus-visible': {
      borderColor: theme.palette.primary.main,
      outline: 'none',
    },
    '&:disabled': { opacity: 0.45, cursor: 'default' },
    '&:disabled:hover': { borderColor: theme.palette.divider },
  },
  trigger: { borderStyle: 'dashed' },
}));

const DRAGGED = 'application/x-capy-piece';

/** What was dropped; undefined when it came from somewhere else. */
export function droppedPiece(
  event: DragEvent,
  kinds: BlockKind[],
): Piece | undefined {
  const text = event.dataTransfer.getData(DRAGGED);
  if (!text) return undefined;
  const { on, type, version, title } = JSON.parse(text);
  if (on) return { on };
  const kind = kinds.find(k => k.type === type && k.version === version);
  const offer = kind?.offers.find(o => o.title === title);
  return kind && offer && { kind, offer };
}

/** The blocks there are, in the groups they put themselves in. */
export function Palette({
  kinds,
  draft,
  onAdd,
}: {
  kinds: BlockKind[];
  draft: Draft;
  onAdd: (piece: Piece) => void;
}) {
  const c = useStyles();
  const [wanted, setWanted] = useState('');
  const found = (...texts: string[]) =>
    texts.some(t => t.toLowerCase().includes(wanted.trim().toLowerCase()));
  const offers = kinds.flatMap(kind =>
    kind.offers
      .filter(o => !o.only || o.only === draft.kind)
      .filter(o => found(o.title, o.description, kind.look.group))
      .map(offer => ({ kind, offer })),
  );
  const groups = [...new Set(offers.map(o => o.kind.look.group))];
  const events = kinds
    .flatMap(k => k.events)
    .filter(e => found(e.label, 'Triggers'));

  const item = (
    title: string,
    description: string,
    look: Look,
    piece: Piece,
    data: object,
    disabled = false,
  ) => (
    <Tooltip key={title} title={description} placement="right" enterDelay={400}>
      {/* A button that is off tells nobody why, so the text is around it. */}
      <span style={{ display: 'block' }}>
        <button
          type="button"
          className={`${c.item} ${'on' in piece ? c.trigger : ''}`}
          disabled={disabled}
          draggable={!disabled}
          onDragStart={e => {
            e.dataTransfer.setData(DRAGGED, JSON.stringify(data));
            e.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => onAdd(piece)}
        >
          <BlockIcon look={look} size={26} />
          {title}
        </button>
      </span>
    </Tooltip>
  );

  return (
    <aside className={c.root} aria-label="Blocks">
      <div className={c.search} data-own-undo>
        <Search fontSize="small" />
        <InputBase
          fullWidth
          placeholder="Search blocks"
          value={wanted}
          onChange={e => setWanted(e.target.value)}
          inputProps={{ 'aria-label': 'Search blocks' }}
        />
      </div>
      <div className={c.list}>
        {groups.map(group => (
          <div key={group} role="group" aria-label={group}>
            <div className={c.group}>{group}</div>
            {offers
              .filter(o => o.kind.look.group === group)
              .map(({ kind, offer }) =>
                item(
                  offer.title,
                  offer.description,
                  kind.look,
                  { kind, offer },
                  {
                    type: kind.type,
                    version: kind.version,
                    title: offer.title,
                  },
                ),
              )}
          </div>
        ))}
        {events.length > 0 && (
          <div role="group" aria-label="Triggers">
            <div className={c.group}>Triggers</div>
            {events.map(({ on, label }) => {
              const there = draft.triggers.some(t => t.on === on);
              return item(
                label,
                there
                  ? 'Already on the drawing: an event has one trigger'
                  : 'Stops whatever goes on when it happens, and leads elsewhere',
                TRIGGER_LOOK,
                { on },
                { on },
                there,
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
