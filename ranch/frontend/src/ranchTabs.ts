import { Goals } from './Goals';
import { Herds } from './Herds';
import { Inbox } from './Inbox';
import { Overview } from './Overview';
import { Tasks } from './Tasks';
import { Workflows } from './Workflows';

export { useOpenCount } from './Inbox';

export const ranchTabs = [
  { id: 'overview', label: 'Overview', View: Overview },
  { id: 'inbox', label: 'Inbox', View: Inbox },
  { id: 'goals', label: 'Goals', View: Goals },
  { id: 'tasks', label: 'Tasks', View: Tasks },
  { id: 'workflows', label: 'Workflows', View: Workflows },
  { id: 'herds', label: 'Herds', View: Herds },
];
