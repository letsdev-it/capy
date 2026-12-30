import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@material-ui/core';
import Replay from '@material-ui/icons/Replay';
import { Errors, usePost } from './boardApi';
import type { TaskWorkflow } from './workflowTypes';

/** Restart with latest, after showing what it does. */
export function Restart({
  taskId,
  version,
  preview,
  reload,
}: {
  taskId: string;
  version: number;
  preview: NonNullable<TaskWorkflow['restart']>;
  reload: () => void;
}) {
  const post = usePost();
  // The version seen when asked; a newer board rejects the restart.
  const [seen, setSeen] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const { workflow, interrupts, closes } = preview;

  const restart = async () => {
    setBusy(true);
    const result = await post(`/board/tasks/${taskId}/restart`, {
      version: seen,
    });
    setBusy(false);
    setSeen(undefined);
    setMessages(result.messages);
    if (result.ok || result.stale) reload();
  };

  return (
    <>
      <Button
        size="small"
        startIcon={<Replay />}
        onClick={() => {
          setMessages([]);
          setSeen(version);
        }}
      >
        Restart with latest
      </Button>
      <Errors messages={messages} />
      <Dialog open={seen !== undefined} onClose={() => setSeen(undefined)}>
        <DialogTitle>Restart this task?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" component="div">
            It starts again from the beginning with {workflow.title}, version{' '}
            {workflow.version}. Nothing of the work so far is carried over.
            <ul>
              {interrupts && <li>Work in progress is stopped.</li>}
              {closes !== null && (
                <li>Pull request #{closes} is closed. Its branch stays.</li>
              )}
              <li>The earlier run stays in the history.</li>
            </ul>
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSeen(undefined)}>Keep</Button>
          <Button color="secondary" disabled={busy} onClick={restart}>
            Restart
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
