import { useMemo } from 'react';
import { previewPalette, type RanchPalette } from './palette';
import type { ReactNode } from 'react';
import { ThemeProvider, useTheme } from '@material-ui/core/styles';
import type { Theme } from '@material-ui/core/styles';

/** Corner radius of every Capy surface and control. */
export const RADIUS = 2;
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONES: Record<'light' | 'dark', Record<Tone, string>> = {
  light: {
    neutral: '#5f6368',
    info: '#1557b0',
    success: '#1b7f3b',
    warning: '#9a5b00',
    danger: '#b3261e',
  },
  dark: {
    neutral: '#a8adb3',
    info: '#8ab4f8',
    success: '#81c995',
    warning: '#fdc069',
    danger: '#f28b82',
  },
};

export const toneColor = (theme: Theme, tone: Tone) =>
  TONES[theme.palette.type === 'dark' ? 'dark' : 'light'][tone];

/** The host palette remains the default outside explicit Ranch previews. */
const capyTheme = (outer: Theme, preview?: RanchPalette): Theme => ({
  ...outer,
  palette: previewPalette(outer, preview),
  shape: { ...outer.shape, borderRadius: RADIUS },
  overrides: {
    ...outer.overrides,
    MuiButton: {
      root: {
        borderRadius: RADIUS,
        textTransform: 'none',
        letterSpacing: 0,
        fontWeight: 600,
      },
      contained: {
        boxShadow: 'none',
        '&:hover, &:active, &:focus': { boxShadow: 'none' },
      },
    },
    MuiPaper: { rounded: { borderRadius: RADIUS } },
    MuiOutlinedInput: { root: { borderRadius: RADIUS } },
    MuiChip: {
      root: { borderRadius: RADIUS, margin: 0 },
    },
  },
});

/** Wraps every Capy view, including its drawers and dialogs. */
export function CapyTheme({
  children,
  preview,
}: {
  children: ReactNode;
  preview?: RanchPalette;
}) {
  const outer = useTheme();
  const theme = useMemo(() => capyTheme(outer, preview), [outer, preview]);
  return <ThemeProvider theme={theme}>{children}</ThemeProvider>;
}
