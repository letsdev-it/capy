import { capyHerdImage } from '@letsdev-it/capy-react';
import { RoleTag } from './RoleTag';
import { StructuredMetadataTable } from '@backstage/core-components';
import { EntityRefLink, useEntity } from '@backstage/plugin-catalog-react';
import { makeStyles } from '@material-ui/core/styles';
import { StatusLabel } from '@letsdev-it/capy-react';
import { Panel, useCenterStyles } from '@letsdev-it/capy-react';
import { CapyTheme } from '@letsdev-it/capy-react';
import { formatTimestamp } from './format';
import { runtimeState, useRuntimeStatus } from './useRuntimeStatus';

const useStyles = makeStyles({
  // Fixed-width label column, so values line up close to their labels.
  table: {
    '& table': { tableLayout: 'fixed' },
    '& tr > td:first-child': { width: 200 },
  },
  herdIcon: {
    display: 'block',
    width: 96,
    height: 64,
    imageRendering: 'pixelated',
    marginBottom: 8,
  },
});

function renderValue(key: string, value: unknown, namespace?: string) {
  if (key === 'host' && typeof value === 'string') {
    return (
      <EntityRefLink
        entityRef={{
          kind: 'AgentHost',
          namespace: namespace ?? 'default',
          name: value,
        }}
      />
    );
  }
  if (key === 'role' && typeof value === 'string') {
    return <RoleTag value={value} />;
  }
  if (typeof value === 'boolean') {
    return value ? 'yes' : 'no';
  }
  return value;
}

/** Shows every field of an AgentHost or AgentHerd spec, so new YAML fields appear without code changes. */
export function CapySpecCard() {
  return (
    <CapyTheme>
      <SpecCard />
    </CapyTheme>
  );
}

function SpecCard() {
  const c = useCenterStyles();
  const classes = useStyles();
  const { entity } = useEntity();
  const spec = (entity.spec ?? {}) as Record<string, unknown>;

  // Runtime state comes from Capy Core; the withdrawal is also published
  // with the entity, so it shows when Core is not reachable.
  const { status: state, error } = useRuntimeStatus(
    entity.kind,
    entity.metadata.name,
  );
  const withdrawnAt =
    entity.kind === 'AgentHerd'
      ? entity.metadata.annotations?.['fabric.io/withdrawn-at']
      : undefined;
  const runtime: Record<string, unknown> = {};
  if (error) runtime.status = `Unavailable (${error.message})`;
  if (state) {
    runtime.status = <StatusLabel status={runtimeState(state)} />;
    if (state.kind === 'AgentHost') {
      runtime.lastHeartbeat = formatTimestamp(state.host.lastHeartbeatAt);
    } else {
      runtime.capies = `${state.herd.activeCapies} (${state.herd.busyCapies} busy)`;
    }
  }
  const withdrawal =
    state?.kind === 'AgentHerd' ? state.herd.withdrawnAt : withdrawnAt;
  if (withdrawal) runtime.withdrawnAt = formatTimestamp(withdrawal);

  const metadata = {
    ...runtime,
    ...Object.fromEntries(
      Object.entries(spec).map(([key, value]) => [
        key,
        renderValue(key, value, entity.metadata.namespace),
      ]),
    ),
  };

  return (
    <Panel
      title={entity.kind === 'AgentHost' ? 'Host details' : 'Herd details'}
    >
      <div className={c.section} style={{ borderBottom: 0 }}>
        {entity.kind === 'AgentHerd' && (
          <img
            className={classes.herdIcon}
            src={capyHerdImage}
            alt="Pixel art herd of capybaras"
          />
        )}
        <div className={classes.table}>
          <StructuredMetadataTable metadata={metadata} />
        </div>
      </div>
    </Panel>
  );
}
