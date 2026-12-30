import { useEntity } from '@backstage/plugin-catalog-react';
import { Capies } from './Capies';
import { CapyTheme } from '@letsdev-it/capy-react';

/** Capies assigned to the catalog host or herd, using the Core Capy API. */
export function CatalogCapies() {
  const { entity } = useEntity();
  const field = entity.kind === 'AgentHost' ? 'host' : 'herd';
  return (
    <CapyTheme>
      <Capies
        key={`${field}:${entity.metadata.name}`}
        scope={{ field, name: entity.metadata.name }}
      />
    </CapyTheme>
  );
}
