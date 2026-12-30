import { useEffect, useState } from 'react';
import { Button, IconButton, Slider } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';
import Pause from '@material-ui/icons/Pause';
import PlayArrow from '@material-ui/icons/PlayArrow';
import type { TaskWorkflow } from './workflowTypes';

const useStyles = makeStyles(theme => ({
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    minHeight: 40,
    fontSize: 13,
  },
  slider: { flex: '0 1 130px', minWidth: 80 },
  text: {
    flex: 1,
    minWidth: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontVariantNumeric: 'tabular-nums',
  },
}));

/** Every move takes the same time, however long the run waited in between. */
const MOVE_MS = 1100;

/**
 * `42 s`, `3 min 5 s`, `2 h 10 min`. It counts whole seconds of the clock, so
 * that it agrees with the times shown next to it.
 */
export function timeBetween(from: string, to: string) {
  const second = (at: string) => Math.floor(Date.parse(at) / 1000);
  const seconds = Math.max(0, second(to) - second(from));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Plays the way of a run again. `frame` is null when it shows the present. */
export function Replay({
  moves,
  nameOf,
  frame,
  setFrame,
}: {
  moves: TaskWorkflow['moves'];
  nameOf: (block: string) => string;
  frame: number | null;
  setFrame: (frame: number | null) => void;
}) {
  const c = useStyles();
  const [playing, setPlaying] = useState(false);
  const last = moves.length - 1;
  useEffect(() => {
    if (!playing || frame === null) return undefined;
    if (frame >= last) {
      setPlaying(false);
      return undefined;
    }
    const timer = setTimeout(() => setFrame(frame + 1), MOVE_MS);
    return () => clearTimeout(timer);
  }, [playing, frame, last, setFrame]);

  const play = () => {
    if (frame === null || frame >= last) setFrame(0);
    setPlaying(true);
  };
  if (frame === null) {
    return (
      <div className={c.row}>
        <Button size="small" startIcon={<PlayArrow />} onClick={play}>
          Replay
        </Button>
      </div>
    );
  }
  const { block, at } = moves[frame];
  return (
    <div className={c.row} role="group" aria-label="Replay">
      <IconButton
        size="small"
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={playing ? () => setPlaying(false) : play}
      >
        {playing ? <Pause /> : <PlayArrow />}
      </IconButton>
      <Slider
        className={c.slider}
        aria-label="Move"
        min={0}
        max={last}
        value={frame}
        onChange={(_, value) => {
          setPlaying(false);
          setFrame(value as number);
        }}
      />
      <span className={c.text}>
        {new Date(at).toLocaleTimeString()} (+{timeBetween(moves[0].at, at)}) ·{' '}
        {nameOf(block)}
      </span>
      <Button
        size="small"
        onClick={() => {
          setPlaying(false);
          setFrame(null);
        }}
      >
        Back to now
      </Button>
    </div>
  );
}
