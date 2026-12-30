import type { TableColumn } from '@backstage/core-components';
import {
  CatalogTable,
  CatalogTableColumnsFunc,
  CatalogTableRow,
} from '@backstage/plugin-catalog';
import { EntityRefLink } from '@backstage/plugin-catalog-react';
import type { Entity } from '@backstage/catalog-model';
import { StatusLabel } from '@letsdev-it/capy-react';
import { Tag } from './RoleTag';
import { MONO } from '@letsdev-it/capy-react';
import { runtimeState, useRuntimeStatus } from './useRuntimeStatus';

function EntityRuntimeStatus({ entity }: { entity: Entity }) {
  const { status, error } = useRuntimeStatus(entity.kind, entity.metadata.name);
  if (error) return <StatusLabel status="unavailable" />;
  return status ? <StatusLabel status={runtimeState(status)} /> : null;
}

const statusColumn: TableColumn<CatalogTableRow> = {
  title: 'Status',
  sorting: false,
  render: ({ entity }) => <EntityRuntimeStatus entity={entity} />,
};

const hostColumn: TableColumn<CatalogTableRow> = {
  title: 'Host',
  field: 'entity.spec.host',
  render: ({ entity }) =>
    typeof entity.spec?.host === 'string' ? (
      <EntityRefLink
        entityRef={{
          kind: 'AgentHost',
          namespace: entity.metadata.namespace ?? 'default',
          name: entity.spec.host,
        }}
        hideIcon
      />
    ) : null,
};

const toolColumn: TableColumn<CatalogTableRow> = {
  title: 'Tool',
  field: 'entity.spec.tool',
  render: ({ entity }) =>
    typeof entity.spec?.tool === 'string' ? (
      <Tag>{entity.spec.tool}</Tag>
    ) : null,
};

const modelColumn: TableColumn<CatalogTableRow> = {
  title: 'Model',
  field: 'entity.spec.model',
  render: ({ entity }) =>
    typeof entity.spec?.model === 'string' ? (
      <span style={{ fontFamily: MONO, fontSize: 12 }}>
        {entity.spec.model}
      </span>
    ) : null,
};

const limitsColumn: TableColumn<CatalogTableRow> = {
  title: 'Capies / concurrency',
  sorting: false,
  render: ({ entity }) =>
    `${entity.spec?.maxCapies ?? '?'} / ${entity.spec?.maxConcurrency ?? '?'}`,
};

/**
 * Capy kinds (AgentHost, AgentHerd) get their own columns (no System, Owner or Lifecycle; herds show
 * their host instead of an owner). Every other kind keeps the default columns.
 */
export const capyCatalogColumns: CatalogTableColumnsFunc = context => {
  const kind = context.filters.kind?.value?.toLowerCase();
  const c = CatalogTable.columns;
  if (kind === 'agenthost') {
    return [
      c.createNameColumn({ defaultKind: kind }),
      c.createSpecTypeColumn(),
      statusColumn,
      c.createMetadataDescriptionColumn(),
      c.createTagsColumn(),
    ];
  }
  if (kind === 'agentherd') {
    return [
      c.createNameColumn({ defaultKind: kind }),
      hostColumn,
      toolColumn,
      modelColumn,
      limitsColumn,
      statusColumn,
      c.createMetadataDescriptionColumn(),
      c.createTagsColumn(),
    ];
  }
  return CatalogTable.defaultColumnsFunc(context);
};
