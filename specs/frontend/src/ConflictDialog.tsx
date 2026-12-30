import { useId, useMemo, useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  TextField,
  Typography,
} from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import { merge } from './merge';
import { useStyles } from './ui';

type Choice = 'local' | 'remote' | 'both';

const useConflictStyles = makeStyles(theme => ({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    padding: theme.spacing(2),
    borderRadius: 2,
  },
  versions: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: theme.spacing(1),
    [theme.breakpoints.down('xs')]: { gridTemplateColumns: '1fr' },
  },
  version: {
    minWidth: 0,
    padding: theme.spacing(1),
    background: theme.palette.background.default,
    borderRadius: 2,
    '& pre': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 13,
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      margin: theme.spacing(1, 0, 0),
      maxHeight: 180,
      overflow: 'auto',
    },
  },
  choices: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: theme.spacing(1),
    '& button': { textTransform: 'none' },
  },
}));

export function ConflictDialog({
  path,
  base,
  local,
  remote,
  onResolve,
  onCancel,
}: {
  path: string;
  base: string;
  local: string;
  remote: string;
  onResolve: (content: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const classes = useStyles();
  const styles = useConflictStyles();
  const parts = useMemo(
    () => merge(base, local, remote),
    [base, local, remote],
  );
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [edited, setEdited] = useState<string>();
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const conflicts = parts.filter(part => !('text' in part)).length;
  const remaining = conflicts - Object.keys(choices).length;
  const assembled = parts
    .map((part, index) => {
      if ('text' in part) return part.text;
      if (choices[index] === 'remote') return part.remote;
      if (choices[index] === 'both') return part.local + part.remote;
      return part.local;
    })
    .join('');
  const result = edited ?? assembled;
  let conflictNumber = 0;

  function choose(index: number, choice: Choice) {
    setChoices(previous => ({ ...previous, [index]: choice }));
  }

  function cancel() {
    if (edited !== undefined || Object.keys(choices).length)
      setConfirmCancel(true);
    else onCancel();
  }

  return (
    <Dialog
      open
      onClose={cancel}
      aria-labelledby={`${id}-title`}
      fullWidth
      maxWidth="md"
    >
      <DialogTitle id={`${id}-title`}>Resolve document conflicts</DialogTitle>
      <DialogContent className={classes.dialog}>
        <Typography variant="body2" color="textSecondary">
          Both versions changed <code>{path}</code>. Choose which text to keep
          for each conflict, then review the combined document.
        </Typography>
        {parts.map((part, index) => {
          if ('text' in part) return null;
          conflictNumber += 1;
          return (
            <Paper key={index} variant="outlined" className={styles.section}>
              <Typography component="h3" variant="subtitle1">
                Conflict {conflictNumber}
              </Typography>
              <div className={styles.versions}>
                <div className={styles.version}>
                  <Typography variant="subtitle2">My version</Typography>
                  <pre>{part.local || '(Empty)'}</pre>
                </div>
                <div className={styles.version}>
                  <Typography variant="subtitle2">Latest version</Typography>
                  <pre>{part.remote || '(Empty)'}</pre>
                </div>
              </div>
              <details>
                <summary>Original text</summary>
                <pre className={classes.diff}>{part.base || '(Empty)'}</pre>
              </details>
              <div className={styles.choices}>
                {(
                  [
                    ['local', 'Keep mine'],
                    ['remote', 'Keep latest'],
                    ['both', 'Keep both'],
                  ] as const
                ).map(([choice, label]) => (
                  <Button
                    key={choice}
                    size="small"
                    color="primary"
                    variant={
                      choices[index] === choice ? 'contained' : 'outlined'
                    }
                    aria-pressed={choices[index] === choice}
                    disabled={edited !== undefined}
                    onClick={() => choose(index, choice)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </Paper>
          );
        })}
        <Typography variant="body2" role="status">
          {remaining} conflicts left to choose
        </Typography>
        <TextField
          id={`${id}-result`}
          label="Combined document"
          variant="outlined"
          multiline
          minRows={6}
          fullWidth
          InputProps={{ readOnly: remaining > 0 }}
          helperText={
            remaining > 0
              ? 'Choose each conflict to edit the combined document.'
              : undefined
          }
          value={result}
          onChange={event => setEdited(event.target.value)}
        />
        {edited !== undefined && (
          <div>
            <Typography variant="body2" color="textSecondary">
              Your edits are preserved here. Reset the combined document to
              change the choices above.
            </Typography>
            {confirmReset ? (
              <div className={styles.choices}>
                <Button
                  onClick={() => {
                    setEdited(undefined);
                    setConfirmReset(false);
                  }}
                >
                  Discard edits and reset
                </Button>
                <Button onClick={() => setConfirmReset(false)}>
                  Keep editing
                </Button>
              </div>
            ) : (
              <Button onClick={() => setConfirmReset(true)}>
                Reset to choices
              </Button>
            )}
          </div>
        )}
        {confirmCancel && (
          <div role="alert">
            <Typography variant="body2">Discard this resolution?</Typography>
            <div className={styles.choices}>
              <Button onClick={onCancel}>Discard resolution</Button>
              <Button onClick={() => setConfirmCancel(false)}>
                Continue resolving
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
      <DialogActions>
        <Button className={classes.button} onClick={cancel}>
          Cancel
        </Button>
        <Button
          className={classes.button}
          color="primary"
          variant="contained"
          disabled={remaining > 0}
          onClick={() => onResolve(result)}
        >
          Apply resolution
        </Button>
      </DialogActions>
    </Dialog>
  );
}
