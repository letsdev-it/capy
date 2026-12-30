import { makeStyles, useTheme } from '@material-ui/core/styles';
import { MONO, RADIUS } from '@letsdev-it/capy-react';

// Hues that no status uses, so a role is never read as a state.
const ROLES = [
  { match: /^dev(eloper)?$/i, name: 'DEV', light: '#00707f', dark: '#4dd0e1' },
  { match: /^rev(iewer)?$/i, name: 'REV', light: '#7b1fa2', dark: '#ce93d8' },
  { match: /^arb(iter)?$/i, name: 'ARB', light: '#5d6b00', dark: '#d4e157' },
  { match: /^test(er)?$/i, name: 'TEST', light: '#6d4c41', dark: '#bcaaa4' },
];

const useStyles = makeStyles(theme => ({
  tag: {
    display: 'inline-block',
    padding: '0 5px',
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: RADIUS,
    color: theme.palette.text.secondary,
    fontFamily: MONO,
    fontSize: 11,
    lineHeight: '16px',
    whiteSpace: 'nowrap',
  },
}));

/** A short square label for a role, a tool or a capability. */
export function Tag({ children, title }: { children: string; title?: string }) {
  return (
    <span className={useStyles().tag} title={title}>
      {children}
    </span>
  );
}

/** A role as a filled square tag in its own colour. */
export function RoleTag({ value }: { value: string | null }) {
  const c = useStyles();
  const { palette } = useTheme();
  if (!value) return <>—</>;
  const role = ROLES.find(r => r.match.test(value));
  if (!role) return <Tag>{value}</Tag>;
  const background = palette.type === 'dark' ? role.dark : role.light;
  return (
    <span
      className={c.tag}
      title={value}
      style={{
        background,
        borderColor: background,
        color: palette.getContrastText(background),
        fontWeight: 700,
      }}
    >
      {role.name}
    </span>
  );
}
