import type { Theme } from '@material-ui/core/styles';

/**
 * Colours of blocks. A block names one; they only tell kinds of work apart and
 * mean no state.
 */
export type Accent = 'amber' | 'blue' | 'violet' | 'teal' | 'pink' | 'grey';
const ACCENTS: Record<'light' | 'dark', Record<Accent, string>> = {
  light: {
    amber: '#9a5b00',
    blue: '#1557b0',
    violet: '#7b1fa2',
    teal: '#00707f',
    pink: '#b0255f',
    grey: '#5f6368',
  },
  dark: {
    amber: '#fdc069',
    blue: '#8ab4f8',
    violet: '#ce93d8',
    teal: '#4dd0e1',
    pink: '#f48fb1',
    grey: '#a8adb3',
  },
};
export const accentColor = (theme: Theme, accent: Accent = 'grey') =>
  ACCENTS[theme.palette.type === 'dark' ? 'dark' : 'light'][accent] ??
  ACCENTS.dark.grey;
