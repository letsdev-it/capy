import type { Theme } from '@material-ui/core/styles';

export const variants = {
  slate: {
    name: 'Slate',
    dark: [
      '#292d32',
      '#363b42',
      '#505861',
      '#96c7c7',
      '#a8beda',
      '#bcb7d4',
      '#eef1f4',
      '#bac1c9',
    ],
    light: [
      '#f2f4f6',
      '#fff',
      '#d6dce1',
      '#286568',
      '#3b6086',
      '#675686',
      '#27313a',
      '#51606d',
    ],
  },
  lagoon: {
    name: 'Lagoon',
    dark: [
      '#191f28',
      '#232b36',
      '#354453',
      '#73ded5',
      '#9dc5ff',
      '#c6abff',
      '#f2f6fd',
      '#adbed0',
    ],
    light: [
      '#edf4f8',
      '#ffffff',
      '#cddfe9',
      '#006c72',
      '#1856a3',
      '#7050ac',
      '#15283c',
      '#506579',
    ],
  },
  woodland: {
    name: 'Woodland',
    dark: [
      '#18241f',
      '#23322b',
      '#3e5043',
      '#ffbf75',
      '#8cdbb3',
      '#e5b3cf',
      '#f6f3df',
      '#bfccbc',
    ],
    light: [
      '#f5f4e9',
      '#fffef7',
      '#d7ddc9',
      '#914509',
      '#236546',
      '#944976',
      '#22382d',
      '#53665a',
    ],
  },
  dusk: {
    name: 'Dusk',
    dark: [
      '#201d30',
      '#302b45',
      '#4b4467',
      '#c7acff',
      '#8cdce9',
      '#ff9fbb',
      '#f8f4ff',
      '#c6bddb',
    ],
    light: [
      '#f4f1fb',
      '#fffaff',
      '#e2d9ef',
      '#6741ad',
      '#046579',
      '#a22a5e',
      '#302642',
      '#695a7c',
    ],
  },
} as const;
export type RanchPalette = keyof typeof variants | 'backstage' | 'outline';
export function paletteName(value: string | null): RanchPalette | undefined {
  if (
    value === 'backstage' ||
    value === 'slate' ||
    value === 'outline' ||
    value === 'lagoon' ||
    value === 'woodland' ||
    value === 'dusk'
  )
    return value;
  return undefined;
}

export function previewPalette(
  theme: Theme,
  variant?: RanchPalette,
): Theme['palette'] {
  const p = theme.palette;
  if (!variant || variant === 'backstage' || variant === 'outline') return p;
  const dark = p.type === 'dark';
  const [
    background,
    paper,
    divider,
    primary,
    secondary,
    highlight,
    text,
    muted,
  ] = variants[variant][dark ? 'dark' : 'light'];
  return {
    ...p,
    background: { ...p.background, default: background, paper },
    divider,
    text: { ...p.text, primary: text, secondary: muted },
    primary: {
      ...p.primary,
      main: primary,
      contrastText: dark ? background : '#fff',
      dark: dark ? secondary : primary,
    },
    secondary: {
      ...p.secondary,
      main: secondary,
      contrastText: dark ? background : '#fff',
    },
    info: { ...p.info, main: highlight },
    action: {
      ...p.action,
      active: muted,
      selected: `${primary}25`,
      hover: `${primary}10`,
    },
  };
}
