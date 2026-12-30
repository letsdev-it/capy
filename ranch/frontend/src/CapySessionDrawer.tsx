import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import CircularProgress from '@material-ui/core/CircularProgress';
import Drawer from '@material-ui/core/Drawer';
import IconButton from '@material-ui/core/IconButton';
import Tooltip from '@material-ui/core/Tooltip';
import Typography from '@material-ui/core/Typography';
import { makeStyles } from '@material-ui/core/styles';
import CloseIcon from '@material-ui/icons/Close';
import RefreshIcon from '@material-ui/icons/Refresh';
import Alert from '@material-ui/lab/Alert';
import { CapyAvatar } from './CapyAvatar';
import { StatusLabel } from '@letsdev-it/capy-react';
import { Escalations } from './Escalations';
import { formatTimestamp } from './format';
import { RoleTag } from './RoleTag';
import { SessionTranscript } from './SessionTranscript';
import type { SessionHistory } from './sessionTypes';

/** The part of a Capy the drawer needs; the caller gets it from the board. */
export type SessionCapy = {
  capyId: string;
  name: string;
  status: string;
  role?: string | null;
  herd?: string;
  taskId?: string;
  taskTitle?: string | null;
  retiredAt?: string | null;
};

const useStyles = makeStyles(theme => ({
  paper: {
    width: 960,
    maxWidth: '100vw',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    padding: theme.spacing(1.5, 3),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  title: { flex: 1, minWidth: 0 },
  name: {
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    margin: 0,
    fontSize: 18,
    fontWeight: 600,
    lineHeight: 1.3,
  },
  task: {
    fontSize: 13,
    color: theme.palette.text.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '& a': {
      color: theme.palette.primary.main,
      textDecoration: 'none',
      '&:hover': { textDecoration: 'underline' },
    },
  },
  // Reversed, so the view stays at the newest entry while content loads.
  body: {
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    display: 'flex',
    flexDirection: 'column-reverse',
  },
  log: {
    padding: theme.spacing(1.5, 3, 3, 1),
    marginBottom: 'auto',
  },
  notice: { marginLeft: theme.spacing(2), marginBottom: theme.spacing(1.5) },
  pending: {
    flex: 'none',
    borderTop: `1px solid ${theme.palette.divider}`,
    padding: theme.spacing(1.5, 3),
    maxHeight: '50%',
    overflow: 'auto',
  },
}));

/** Loads the session history through the centrala, only when asked. */
function useSession(capyId: string | undefined) {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [state, setState] = useState<{
    history?: SessionHistory;
    error?: string;
    loading: boolean;
  }>({ loading: false });
  const latestLoad = useRef(0);

  const load = useCallback(async () => {
    if (!capyId) return;
    const loadId = ++latestLoad.current;
    setState(s => ({ ...s, loading: true }));
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(
        `${base}/capies/${encodeURIComponent(capyId)}/session`,
      );
      if (!res.ok) throw new Error(await errorMessage(res));
      const history = (await res.json()) as SessionHistory;
      if (history.capy !== capyId) throw new Error('Capy identity mismatch');
      if (loadId === latestLoad.current) {
        setState({ history, loading: false });
      }
    } catch (error) {
      if (loadId === latestLoad.current) {
        setState({ error: (error as Error).message, loading: false });
      }
    }
  }, [capyId, discovery, fetch]);

  return { ...state, load };
}

async function errorMessage(res: Response) {
  try {
    const body = await res.json();
    return body?.error?.message ?? `${res.status} ${res.statusText}`;
  } catch {
    return `${res.status} ${res.statusText}`;
  }
}

/**
 * Right-hand drawer with the session history of one Capy. The history
 * is read only when the drawer opens, on refresh and when the Capy's status
 * changes. The human escalation history provides the answer controls.
 */
export function CapySessionDrawer(props: {
  capy?: SessionCapy;
  onClose: () => void;
}) {
  const { capy, onClose } = props;
  const classes = useStyles();
  const { history, error, loading, load } = useSession(capy?.capyId);

  // Load on open and whenever the Capy's status changes.
  useEffect(() => {
    load();
  }, [load, capy?.status]);

  const retired = capy?.status === 'retired' || !!capy?.retiredAt;
  const request = retired ? undefined : history?.pending[0];
  const waitingTool =
    request?.kind === 'permission' ? request.toolCallId : undefined;

  return (
    <Drawer
      anchor="right"
      open={!!capy}
      onClose={onClose}
      classes={{ paper: classes.paper }}
    >
      {capy && (
        <>
          <div className={classes.header}>
            <CapyAvatar status={capy.status} size={36} />
            <div className={classes.title}>
              <h2 className={classes.name}>
                {capy.name}
                {capy.role && <RoleTag value={capy.role} />}
              </h2>
              {capy.taskId && (
                <div className={classes.task}>
                  <Link
                    to={`/capy?tab=tasks&task=${encodeURIComponent(
                      capy.taskId,
                    )}`}
                  >
                    {capy.taskTitle ?? capy.taskId}
                  </Link>
                  {capy.herd && ` · ${capy.herd}`}
                </div>
              )}
            </div>
            <StatusLabel status={capy.status} />
            <Tooltip title="Refresh">
              <span>
                <IconButton
                  size="small"
                  aria-label="Refresh"
                  onClick={load}
                  disabled={loading}
                >
                  {loading ? <CircularProgress size={20} /> : <RefreshIcon />}
                </IconButton>
              </span>
            </Tooltip>
            <IconButton size="small" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </IconButton>
          </div>
          <div className={classes.body}>
            <div className={classes.log}>
              {retired && (
                <Alert severity="info" className={classes.notice}>
                  This Capy is retired
                  {capy.retiredAt ? ` ${formatTimestamp(capy.retiredAt)}` : ''}.
                  History is read-only.
                </Alert>
              )}
              {error && (
                <Alert severity="warning" className={classes.notice}>
                  History unavailable: {error}
                </Alert>
              )}
              {!history && !error && loading && (
                <Typography
                  variant="body2"
                  color="textSecondary"
                  className={classes.notice}
                >
                  Loading history…
                </Typography>
              )}
              {history?.truncated && (
                <Typography
                  variant="caption"
                  color="textSecondary"
                  className={classes.notice}
                >
                  Older entries are not shown.
                </Typography>
              )}
              {history && (
                <SessionTranscript
                  history={history}
                  waitingTool={waitingTool}
                />
              )}
              {history && history.entries.length === 0 && (
                <Typography
                  variant="body2"
                  color="textSecondary"
                  className={classes.notice}
                >
                  The session has no messages yet.
                </Typography>
              )}
            </div>
          </div>
          <Escalations
            key={capy.capyId}
            className={classes.pending}
            capyId={capy.capyId}
            onAnswered={load}
          />
        </>
      )}
    </Drawer>
  );
}
