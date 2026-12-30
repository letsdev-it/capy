import type { ConfigApi } from '@backstage/frontend-plugin-api';

export const ranchEnabled = (config?: ConfigApi) =>
  config?.getOptionalBoolean('capy.modules.ranch.enabled') ?? true;
