import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@material-ui/core';
import { goalUrl } from './api';
import type { Pull, SpecsApi } from './api';
import { asError, SpecsError, useRequestId, useStyles } from './ui';

export type GoalContext = { path: string; revision: string; pull?: Pull };

export function GoalDialog({
  context,
  api,
  close,
  onCreated,
}: {
  context: GoalContext;
  api: SpecsApi;
  close: () => void;
  onCreated: () => void;
}) {
  const { path, revision, pull } = context;
  const classes = useStyles();
  const id = useId();
  const requestId = useRequestId();
  const [title, setTitle] = useState(pull?.title ?? '');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [goalId, setGoalId] = useState<string>();
  const valid = title.trim() && (pull || description.trim());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || goalId || !valid) return;
    setBusy(true);
    setError(undefined);
    try {
      const body = {
        path,
        revision,
        ...(pull ? { pullNumber: pull.number } : {}),
        title: title.trim(),
        description: description.trim(),
      };
      const goal = await api.createGoal({
        ...body,
        requestId: requestId(body),
      });
      setGoalId(goal.goalId);
      onCreated();
    } catch (e) {
      setError(asError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) close();
      }}
      aria-labelledby={`${id}-heading`}
      fullWidth
      maxWidth="sm"
    >
      <form onSubmit={submit}>
        <DialogTitle id={`${id}-heading`}>Create Ranch goal</DialogTitle>
        <DialogContent className={classes.dialog}>
          <Typography variant="body2" color="textSecondary">
            {pull ? (
              <>
                Use pull request <a href={pull.url}>#{pull.number}</a> as the
                planning context.
              </>
            ) : (
              <>
                Use <code>{path}</code> at revision <code>{revision}</code> as
                the planning context.
              </>
            )}
          </Typography>
          {goalId ? (
            <Typography role="status">
              Goal created. <Link to={goalUrl(goalId)}>Open Ranch goal</Link>
            </Typography>
          ) : (
            <>
              <TextField
                id={`${id}-title`}
                label="Goal title"
                variant="outlined"
                size="small"
                required
                disabled={busy}
                inputProps={{ maxLength: 255 }}
                value={title}
                onChange={event => setTitle(event.target.value)}
              />
              <TextField
                id={`${id}-description`}
                label="Goal description"
                variant="outlined"
                required={!pull}
                inputProps={{ maxLength: 20000 }}
                multiline
                minRows={3}
                disabled={busy}
                value={description}
                onChange={event => setDescription(event.target.value)}
              />
            </>
          )}
          {error && <SpecsError error={error} />}
        </DialogContent>
        <DialogActions>
          <Button className={classes.button} onClick={close} disabled={busy}>
            {goalId ? 'Close' : 'Cancel'}
          </Button>
          {!goalId && (
            <Button
              className={classes.button}
              type="submit"
              color="primary"
              variant="contained"
              disabled={busy || !valid}
            >
              Create goal
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}
