import { version } from '../package.json';

export { catalogModuleCapy } from './catalogModule';
export {
  capyRegistryServiceRef,
  type CapyRegistryService,
  type RegistrationHandler,
} from './registry';
export {
  startRanch,
  type RanchGoals,
  type StartRanchOptions,
} from './startRanch';

export const ranchVersion: string = version;
