import { alpha, makeStyles, useTheme } from '@material-ui/core/styles';
import { CapyAvatar } from './CapyAvatar';
import { accentColor } from './theme';
import { RADIUS } from '@letsdev-it/capy-react';
import type { Look } from './workflowTypes';

/** Of a block that is not installed now: nobody can say how it looks. */
export const MISSING_LOOK: Look = {
  icon: 'M11.07 12.85c.77-1.39 2.25-2.21 3.11-3.44.91-1.29.4-3.7-2.18-3.7-1.69 0-2.52 1.28-2.87 2.34L6.54 6.96C7.25 4.83 9.18 3 11.99 3c2.35 0 3.96 1.07 4.78 2.41.7 1.15 1.11 3.3.03 4.9-1.2 1.77-2.35 2.31-2.97 3.45-.25.46-.35.76-.35 2.24h-2.89c-.01-.78-.13-2.05.48-3.15zM14 20c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2z',
  color: 'grey',
};

export const TRIGGER_LOOK: Look = {
  icon: 'M7 2v11h3v9l7-12h-4l4-8z',
  color: 'grey',
};

const useStyles = makeStyles(theme => ({
  icon: {
    flex: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: RADIUS,
  },
  face: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    height: 50,
    padding: '0 10px',
  },
  // The type stands apart on top; the line below it has the colour of the block.
  type: {
    height: 22,
    boxSizing: 'border-box',
    padding: '0 10px',
    borderBottom: '2px solid',
    fontSize: 10,
    fontWeight: 600,
    letterSpacing: '0.1em',
    lineHeight: '20px',
    textTransform: 'uppercase',
  },
  text: { flex: 1, minWidth: 0 },
  line: {
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  title: { fontSize: 13, fontWeight: 600, lineHeight: '18px' },
  detail: {
    fontSize: 12,
    lineHeight: '17px',
    color: theme.palette.text.secondary,
  },
}));

/** The icon a block brings, or the Capy at work there. */
export function BlockIcon({
  look,
  pose,
  size = 32,
}: {
  look?: Look;
  /** The state of the Capy that works there; none in the editor. */
  pose?: string;
  size?: number;
}) {
  const c = useStyles();
  const color = accentColor(useTheme(), look?.color);
  if (look?.capy && pose) return <CapyAvatar status={pose} size={size + 4} />;
  return (
    <span
      className={c.icon}
      style={{
        width: size,
        height: size,
        color,
        background: alpha(color, 0.16),
      }}
    >
      <svg
        viewBox="0 0 24 24"
        width={size * 0.6}
        height={size * 0.6}
        fill="currentColor"
        aria-hidden
      >
        <path d={look?.icon} />
      </svg>
    </span>
  );
}

/** What a block shows on every drawing: its type, icon, name and settings. */
export function BlockFace({
  look,
  pose,
  title,
  kind,
  detail,
}: {
  look?: Look;
  pose?: string;
  title: string;
  kind: string;
  detail: string;
}) {
  const c = useStyles();
  const color = accentColor(useTheme(), look?.color);
  return (
    <>
      <div
        className={`${c.type} ${c.line}`}
        style={{ color, background: alpha(color, 0.12), borderColor: color }}
      >
        {kind}
      </div>
      <div className={c.face}>
        <BlockIcon look={look} pose={pose} />
        <div className={c.text}>
          <div className={`${c.line} ${c.title}`} title={title}>
            {title}
          </div>
          <div className={`${c.line} ${c.detail}`} title={detail}>
            {detail}
          </div>
        </div>
      </div>
    </>
  );
}
