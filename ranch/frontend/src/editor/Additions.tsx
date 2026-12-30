import { makeStyles } from '@material-ui/core/styles';
import ExpandMore from '@material-ui/icons/ExpandMore';
import { MONO } from '@letsdev-it/capy-react';
import type { Addition } from './types';

/**
 * What a Capy is told besides the texts of the block. It can be read
 * here and not changed, so that no text can break what the system needs.
 */

const useStyles = makeStyles(theme => ({
  about: { fontSize: 12, color: theme.palette.text.secondary, lineHeight: 1.5 },
  list: { display: 'flex', flexDirection: 'column', gap: theme.spacing(0.75) },
  one: {
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    '&[open] $arrow': { transform: 'none' },
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.75),
    padding: theme.spacing(0.75, 1),
    fontSize: 13,
    cursor: 'pointer',
    listStyle: 'none',
    '&::-webkit-details-marker': { display: 'none' },
  },
  arrow: {
    fontSize: 16,
    transform: 'rotate(-90deg)',
    color: theme.palette.text.secondary,
  },
  where: {
    marginLeft: 'auto',
    fontSize: 12,
    whiteSpace: 'nowrap',
    color: theme.palette.text.secondary,
    '& code': { fontFamily: MONO, fontSize: 11 },
  },
  text: {
    margin: 0,
    padding: theme.spacing(1, 1.25),
    borderTop: `1px solid ${theme.palette.divider}`,
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    color: theme.palette.text.secondary,
  },
}));

export function Additions({ adds }: { adds: Addition[] }) {
  const c = useStyles();
  return (
    <>
      <div className={c.about}>
        Always part of the order, whatever the text says.
        {adds.some(a => a.place) &&
          ' A variable in the text moves a part to its place; without it the part comes after the text.'}
      </div>
      <div className={c.list}>
        {adds.map(({ title, text, place, placed }) => (
          <details key={title} className={c.one}>
            <summary className={c.head}>
              <ExpandMore className={c.arrow} />
              {title}
              <span className={c.where}>
                {placed ? <code>{`{{${place}}}`}</code> : 'after the text'}
              </span>
            </summary>
            <pre className={c.text}>{text}</pre>
          </details>
        ))}
      </div>
    </>
  );
}
