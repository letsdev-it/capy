import { makeStyles, useTheme } from '@material-ui/core/styles';
import { humanize } from './humanize';
import { toneColor } from './theme';
import type { Tone } from './theme';

const TONES: Record<Tone, string[]> = {
  success: [
    'online',
    'idle',
    'enabled',
    'succeeded',
    'success',
    'done',
    'completed',
    'approved',
    'merged',
    'resolved',
  ],
  info: [
    'provisioning',
    'busy',
    'active',
    'in-progress',
    'settling',
    'running',
    'pending',
    'waiting',
    'connecting',
    'answered',
    'open',
  ],
  warning: [
    'waiting-for-human',
    'in-human-review',
    'needs-human',
    'needs-input',
    'needs-answer',
    'stopping',
    'interrupted',
    'changes-requested',
  ],
  danger: [
    'waiting-for-quota',
    'waiting-for-retry',
    'blocked',
    'failed',
    'failure',
    'error',
    'unavailable',
    'missing',
  ],
  neutral: [],
};
const TONE_OF = new Map(
  (Object.keys(TONES) as Tone[]).flatMap(tone =>
    TONES[tone].map(status => [status, tone] as const),
  ),
);

export const statusTone = (status: string): Tone =>
  TONE_OF.get(status.toLowerCase().replace(/[ _]/g, '-')) ?? 'neutral';

const useStyles = makeStyles({
  root: {
    display: 'inline-block',
    flex: 'none',
    padding: '0 8px',
    borderRadius: 9,
    fontSize: 11,
    lineHeight: '18px',
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
});

/**
 * A status as a filled pill, the one rounded shape, so that it stands out. `label` replaces the name where
 * the context already gives it; `detail` adds the reason after it.
 */
export function StatusLabel({
  status,
  label,
  detail,
}: {
  status: string;
  label?: string;
  detail?: string;
}) {
  const c = useStyles();
  const theme = useTheme();
  const tone = statusTone(status);
  const background =
    tone === 'neutral' ? theme.palette.action.selected : toneColor(theme, tone);
  const color =
    tone === 'neutral'
      ? theme.palette.text.primary
      : theme.palette.getContrastText(background);
  const name =
    status === 'stopping' ? 'Stop pending' : humanize(status.toLowerCase());
  return (
    <span className={c.root} style={{ background, color }}>
      {label ?? name}
      {detail && ` · ${humanize(detail).toLowerCase()}`}
    </span>
  );
}
