import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
} from '@xyflow/react';
import { makeStyles, type Theme, useTheme } from '@material-ui/core/styles';
import { softPath } from './routes';
import { toneColor } from '@letsdev-it/capy-react';
import type { Point } from './workflowTypes';

/** Brighter than anything else: where the task is matters most. */
export const currentColor = (theme: Theme) =>
  theme.palette.type === 'dark' ? '#8df5a5' : '#22a052';

export type WayData = {
  points: Point[];
  label: Point;
  labels: string[];
  /** Led around blocks people have put, and not by the layout. */
  led?: boolean;
  /**
   * - `taken`: the run has just gone this way.
   * - `picked`: it belongs to what is selected in the editor.
   * - `wrong`: its end takes something else.
   */
  mark?: 'taken' | 'picked' | 'wrong';
};

const useStyles = makeStyles(theme => ({
  label: {
    position: 'absolute',
    padding: '0 4px',
    fontSize: 11,
    lineHeight: '18px',
    textAlign: 'center',
    whiteSpace: 'nowrap',
    color: theme.palette.text.secondary,
    background: 'var(--capy-canvas)',
  },
}));

/** A way between two blocks, the same on every drawing. */
export function Way({
  data,
  markerEnd,
  interactionWidth,
}: EdgeProps<Edge<WayData>>) {
  const c = useStyles();
  const theme = useTheme();
  const { points, label, labels, led, mark } = data!;
  const styles = {
    taken: { stroke: currentColor(theme), strokeWidth: 3 },
    picked: { stroke: theme.palette.primary.main, strokeWidth: 2 },
    wrong: { stroke: toneColor(theme, 'danger'), strokeDasharray: '6 4' },
  };
  return (
    <>
      <BaseEdge
        path={softPath(points, led ? 60 : undefined)}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth}
        style={mark && styles[mark]}
      />
      {labels.length > 0 && (
        <EdgeLabelRenderer>
          <div
            className={c.label}
            style={{
              transform: `translate(-50%, -50%) translate(${label.x}px, ${label.y}px)`,
              ...(mark === 'wrong' ? { color: styles.wrong.stroke } : {}),
            }}
          >
            {labels.map(text => (
              <div key={text}>{text}</div>
            ))}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
