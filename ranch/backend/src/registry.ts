import {
  createServiceFactory,
  createServiceRef,
} from '@backstage/backend-plugin-api';
import type { HostSnapshot } from '@letsdev-it/capy-ranch-core';

export type RegistrationHandler = (
  host: string,
  snapshot: HostSnapshot,
) => Promise<void>;

/**
 * Hands runner registrations from the capy plugin to the catalog module
 * that owns the entity provider. Root-scoped, so both plugins share one instance.
 */
export interface CapyRegistryService {
  attach(handler: RegistrationHandler): void;
  register(host: string, snapshot: HostSnapshot): Promise<void>;
}

export const capyRegistryServiceRef = createServiceRef<CapyRegistryService>({
  id: 'capy.registry',
  scope: 'root',
  defaultFactory: async service => {
    return createServiceFactory({
      service,
      deps: {},
      factory() {
        let handler: RegistrationHandler | undefined;
        return {
          attach(h) {
            handler = h;
          },
          async register(host, snapshot) {
            if (!handler) {
              throw new Error('Capy entity provider is not ready yet');
            }
            await handler(host, snapshot);
          },
        };
      },
    });
  },
});
