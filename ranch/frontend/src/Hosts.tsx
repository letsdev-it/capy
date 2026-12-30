import { useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { Link } from '@backstage/core-components';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Switch,
  TextField,
  Typography,
} from '@material-ui/core';
import Alert from '@material-ui/lab/Alert';
import { StatusLabel } from '@letsdev-it/capy-react';
import {
  Empty,
  Panel,
  TableView,
  useCenterStyles,
} from '@letsdev-it/capy-react';
import { formatTimestamp } from './format';
import type { HerdsData } from './herdTypes';
import { useCapyData } from './useCapyData';
import { useSetEnabled } from './useSetEnabled';

type EnrolledHost = { host: string; revoked: boolean };
type RegistrationToken = { token: string; expiresAt: string };

function errorMessage(error: Error) {
  if (/^401\b/.test(error.message)) return 'Sign in to manage host enrollment.';
  if (/^403\b/.test(error.message))
    return 'You are not authorized to manage host enrollment.';
  return error.message;
}

/**
 * Hosts of the runners: liveness and assignments as Core knows them, joined
 * with the credentials of the enrollment, which need their own permission.
 */
export function Hosts() {
  const c = useCenterStyles();
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const { value, error, reload } = useCapyData<{ hosts: EnrolledHost[] }>(
    '/enrollment/hosts',
  );
  const {
    value: data,
    error: dataError,
    reload: reloadHosts,
  } = useCapyData<HerdsData>('/herds');
  const { saving, error: saveError, setEnabled } = useSetEnabled(reloadHosts);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [registration, setRegistration] = useState<RegistrationToken>();
  const [revokeTarget, setRevokeTarget] = useState<EnrolledHost>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const [copied, setCopied] = useState(false);
  const authorized = !!value && !error;

  const generate = async () => {
    setDialogOpen(true);
    setRegistration(undefined);
    setCopied(false);
    setFailure('');
    setPending(true);
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(`${base}/enrollment/tokens`, { method: 'POST' });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      setRegistration((await res.json()) as RegistrationToken);
    } catch (e) {
      setFailure(errorMessage(e as Error));
    } finally {
      setPending(false);
    }
  };

  const closeRegistration = () => {
    if (pending) return;
    setDialogOpen(false);
    setRegistration(undefined);
    setFailure('');
    setCopied(false);
  };

  const copy = async () => {
    if (!registration) return;
    try {
      await navigator.clipboard.writeText(registration.token);
      setCopied(true);
      setFailure('');
    } catch {
      setFailure(
        'Unable to access the clipboard. Select and copy the token manually.',
      );
    }
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    setPending(true);
    setFailure('');
    try {
      const base = await discovery.getBaseUrl('capy');
      const res = await fetch(
        `${base}/enrollment/hosts/${encodeURIComponent(revokeTarget.host)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      await reload();
      setRevokeTarget(undefined);
    } catch (e) {
      setFailure(errorMessage(e as Error));
    } finally {
      setPending(false);
    }
  };

  const enrolled = new Map((value?.hosts ?? []).map(h => [h.host, h]));
  const known = new Map((data?.hosts ?? []).map(h => [h.name, h]));
  // An enrolled host is listed before its runner first reports.
  const names = [...new Set([...known.keys(), ...enrolled.keys()])].sort();

  return (
    <>
      {[
        saveError,
        dataError && `Could not load the hosts (${dataError.message}).`,
        error && errorMessage(error),
      ].map(
        message =>
          message && (
            <Alert key={message} severity="error" style={{ marginBottom: 16 }}>
              {message}
            </Alert>
          ),
      )}
      <Panel
        title="Hosts"
        action={
          <Button
            size="small"
            color="primary"
            variant="outlined"
            onClick={generate}
            disabled={!authorized || pending}
          >
            Add host
          </Button>
        }
      >
        {!names.length && (
          <Empty>
            {!data && !dataError
              ? 'Loading…'
              : 'No hosts yet. Add one to give the herds a place to run.'}
          </Empty>
        )}
        {names.length > 0 && (
          <TableView
            columns={[
              'Host',
              'Herds',
              'Last heartbeat',
              'Status',
              'New assignments',
              'Access',
              '',
            ]}
          >
            {names.map(name => {
              const host = known.get(name);
              const access = enrolled.get(name);
              return (
                <tr key={name}>
                  <td>
                    <strong>
                      {host ? (
                        <Link
                          to={`/catalog/default/agenthost/${encodeURIComponent(
                            name,
                          )}`}
                        >
                          {name}
                        </Link>
                      ) : (
                        name
                      )}
                    </strong>
                    {host && (
                      <div className={c.muted}>
                        {host.registration.type}, {host.registration.os}
                        {!!host.registration.capabilities?.length && (
                          <div>
                            Capabilities:{' '}
                            {host.registration.capabilities.join(', ')}
                          </div>
                        )}
                        {!!host.registration.tags?.length && (
                          <div>Tags: {host.registration.tags.join(', ')}</div>
                        )}
                      </div>
                    )}
                  </td>
                  <td>
                    {data?.herds.filter(
                      herd => herd.host === name && !herd.withdrawnAt,
                    ).length ?? '—'}
                  </td>
                  <td>{formatTimestamp(host?.lastHeartbeatAt)}</td>
                  <td>
                    <StatusLabel status={host?.online ? 'online' : 'offline'} />
                  </td>
                  <td>
                    {host && (
                      <Switch
                        size="small"
                        color="primary"
                        checked={host.enabled !== false}
                        disabled={saving}
                        onChange={(_, checked) =>
                          setEnabled('hosts', name, checked)
                        }
                        inputProps={{
                          'aria-label': `New assignments for host ${name}`,
                        }}
                      />
                    )}
                  </td>
                  <td>
                    {access ? (
                      <StatusLabel
                        status={access.revoked ? 'revoked' : 'active'}
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {access && !access.revoked && (
                      <Button
                        size="small"
                        disabled={!authorized || pending}
                        color="secondary"
                        onClick={() => {
                          setFailure('');
                          setRevokeTarget(access);
                        }}
                      >
                        Revoke access
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </TableView>
        )}
      </Panel>
      <Typography variant="body2" color="textSecondary">
        Turning off new assignments pauses all herds of the host and keeps their
        own settings. Work in progress continues.
      </Typography>
      <Dialog
        open={dialogOpen}
        onClose={closeRegistration}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Registration token</DialogTitle>
        <DialogContent>
          {pending && <Typography>Generating token…</Typography>}
          {registration && (
            <>
              <Typography gutterBottom>
                Copy this token now. It will only be shown in this dialog and
                expires on {new Date(registration.expiresAt).toLocaleString()}.
              </Typography>
              <TextField
                label="One-time registration token"
                value={registration.token}
                fullWidth
                variant="outlined"
                margin="normal"
                InputProps={{ readOnly: true }}
                onFocus={event => event.target.select()}
              />
              <Typography gutterBottom>
                After installing and configuring the runner, start it in a
                terminal.
              </Typography>
              <pre>~/.capy/bin/capy.sh</pre>
              <Typography gutterBottom>
                On first start, paste the token at the{' '}
                <code>Registration token:</code> prompt and press Enter. Your
                input stays hidden. The runner saves its credentials for future
                starts.
              </Typography>
            </>
          )}
          {failure && <Alert severity="error">{failure}</Alert>}
        </DialogContent>
        <DialogActions>
          {registration && (
            <Button onClick={copy} color="primary">
              {copied ? 'Copied' : 'Copy token'}
            </Button>
          )}
          <Button onClick={closeRegistration} disabled={pending}>
            Close
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={!!revokeTarget}
        onClose={() => !pending && setRevokeTarget(undefined)}
      >
        <DialogTitle>Revoke host access?</DialogTitle>
        <DialogContent>
          <Typography>
            Revoke runner credentials for {revokeTarget?.host}?
          </Typography>
          {failure && <Alert severity="error">{failure}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRevokeTarget(undefined)} disabled={pending}>
            Cancel
          </Button>
          <Button
            onClick={revoke}
            disabled={pending || !authorized}
            color="secondary"
            variant="contained"
          >
            Revoke access
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
