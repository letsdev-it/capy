import herd from './assets/agent-herd.gif';

export * from './palette';
export { useRanchPalette } from './useRanchPalette';
export { CapyTheme, MONO, RADIUS, toneColor, type Tone } from './theme';
export { StatusLabel, statusTone } from './CapyStatus';
export {
  Empty,
  Meter,
  Panel,
  ShowMore,
  TableView,
  useCenterStyles,
} from './CenterUI';
export { humanize } from './humanize';
export const capyHerdImage: string = herd;
