import Check from '@material-ui/icons/Check';
import { makeStyles, useTheme } from '@material-ui/core/styles';
import type { Theme } from '@material-ui/core/styles';
import { useSearchParams } from 'react-router-dom';

import {
  variants,
  previewPalette,
  type RanchPalette,
} from '@letsdev-it/capy-react';

const useStyles = makeStyles(theme => ({
  gallery: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    '@media (min-width: 1540px)': {
      gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
    },
    '@media (max-width: 840px)': {
      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    },
    '@media (max-width: 440px)': { gridTemplateColumns: '1fr' },
    gap: 12,
    '& button': {
      font: 'inherit',
      fontSize: 14,
      fontWeight: 500,
      cursor: 'pointer',
      padding: 0,
      borderRadius: 4,
      overflow: 'hidden',
      color: theme.palette.text.primary,
      background: theme.palette.background.paper,
      border: `1px solid ${theme.palette.divider}`,
      '&:hover, &:focus-visible': { borderColor: theme.palette.primary.main },
      '&:focus-visible': {
        outline: `2px solid ${theme.palette.primary.main}`,
        outlineOffset: 2,
      },
      '&[aria-pressed=true]': {
        borderColor: theme.palette.primary.main,
        boxShadow: `0 0 0 1px ${theme.palette.primary.main}`,
        background: theme.palette.action.selected,
      },
      '&:disabled': { cursor: 'wait' },
    },
  },
  label: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '8px 12px',
    minHeight: 38,
    boxSizing: 'border-box',
    '& svg': { color: theme.palette.primary.main },
  },
  sample: {
    display: 'grid',
    padding: 12,
    gap: 7,
    borderBottom: `1px solid ${theme.palette.divider}`,
    '& i': { display: 'block', height: 4, borderRadius: 2 },
    '& > span': { display: 'flex', alignItems: 'center', gap: 6 },
  },
  group: {
    display: 'inline-flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 2,
    padding: 3,
    borderRadius: 5,
    border: `1px solid ${theme.palette.divider}`,
    background: theme.palette.background.paper,
    '& button': {
      font: 'inherit',
      fontSize: 12,
      display: 'flex',
      gap: 6,
      alignItems: 'center',
      border: 0,
      borderRadius: 3,
      color: theme.palette.text.secondary,
      background: 'transparent',
      padding: '6px 9px',
      cursor: 'pointer',
      '&:hover': { background: theme.palette.action.hover },
      '&[aria-pressed=true]': {
        background: theme.palette.action.selected,
        color: theme.palette.text.primary,
        fontWeight: 600,
      },
    },
    '& span[aria-hidden=true]': { width: 10, height: 10, borderRadius: '50%' },
  },
}));

function PaletteSample({ id, theme }: { id: RanchPalette; theme: Theme }) {
  const c = useStyles();
  const p = previewPalette(theme, id);
  const outline = id === 'outline';
  const outlineAccent = p.type === 'dark' ? '#86c7bc' : '#247769';
  const accent = outline ? outlineAccent : p.primary.main;
  const panel = {
    background: p.background.paper,
    border: `1px solid ${outline ? accent : p.divider}`,
    borderRadius: 3,
  };
  return (
    <span
      aria-hidden="true"
      className={c.sample}
      style={{ background: p.background.default }}
    >
      <span>
        <i style={{ width: '26%', background: accent }} />
        <i
          style={{ width: '16%', background: p.text.secondary, opacity: 0.5 }}
        />
      </span>
      <span>
        {[accent, p.secondary.main, p.info.main].map((color, index) => (
          <span key={index} style={{ ...panel, flex: 1, padding: 6 }}>
            <i style={{ background: color, width: '48%', height: 7 }} />
            <i
              style={{
                background: p.text.secondary,
                opacity: 0.55,
                width: '80%',
                marginTop: 5,
              }}
            />
          </span>
        ))}
      </span>
      <span
        style={{
          ...panel,
          padding: 7,
          boxShadow: outline ? `inset 3px 0 ${accent}` : undefined,
        }}
      >
        <i style={{ width: '45%', background: p.text.primary, opacity: 0.8 }} />
        <i style={{ marginLeft: 'auto', width: '19%', background: accent }} />
      </span>
    </span>
  );
}

export function PaletteSwitcher({
  baseTheme,
  value,
  onSelect,
  disabled,
}: {
  baseTheme?: Theme;
  value: RanchPalette;
  onSelect?: (id: RanchPalette) => void;
  disabled?: boolean;
}) {
  const c = useStyles();
  const current = useTheme<Theme>();
  const mode = current.palette.type === 'dark' ? 'dark' : 'light';
  const accent = mode === 'dark' ? '#86c7bc' : '#247769';
  const [params, setParams] = useSearchParams();
  const options = {
    backstage: {
      name: 'Backstage',
      dot: mode === 'dark' ? '#a8adb3' : '#60656b',
    },
    outline: { name: 'Outline', dot: 'transparent' },
  };
  return (
    <div
      role="group"
      aria-label={onSelect ? 'Ranch palette' : 'Ranch palette preview'}
      className={onSelect ? c.gallery : c.group}
    >
      {(
        ['backstage', 'outline', 'slate', 'lagoon', 'woodland', 'dusk'] as const
      ).map(id => (
        <button
          type="button"
          key={id}
          aria-pressed={id === value}
          disabled={disabled}
          onClick={() => {
            if (onSelect) {
              onSelect(id);
              return;
            }
            const next = new URLSearchParams(params);
            next.set('palette', id);
            setParams(next, { replace: true });
          }}
        >
          {onSelect ? (
            <PaletteSample theme={baseTheme ?? current} id={id} />
          ) : (
            <span
              aria-hidden="true"
              style={{
                background:
                  id === 'backstage' || id === 'outline'
                    ? options[id].dot
                    : variants[id][mode][3],
                boxShadow:
                  id === 'outline' ? `inset 0 0 0 2px ${accent}` : undefined,
              }}
            />
          )}
          <span className={onSelect ? c.label : undefined}>
            {id === 'backstage' || id === 'outline'
              ? options[id].name
              : variants[id].name}
            {onSelect && id === value && <Check fontSize="small" />}
          </span>
        </button>
      ))}
    </div>
  );
}
