/** The shapes of the Capy API reads (`/overview`, `/herds`, `/capies`) as JSON. */

export type Host = {
  name: string;
  enabled: boolean;
  online: boolean;
  lastHeartbeatAt: string | null;
  registeredAt: string;
  registration: {
    type: 'workstation' | 'server';
    os: string;
    gui: boolean;
    capabilities: string[];
    tags?: string[];
    description?: string;
  };
};

export type Herd = {
  runnerEnabled?: boolean;
  name: string;
  enabled: boolean;
  host: string;
  tool: string;
  model: string | null;
  capabilities?: string[];
  tags?: string[];
  ownTags?: string[];
  inheritedTags?: string[];
  role: string;
  maxCapies: number;
  maxConcurrency: number;
  withdrawnAt: string | null;
  activeCapies: number;
  busyCapies: number;
};

export type HerdsData = { hosts: Host[]; herds: Herd[] };

export type CapyRow = {
  capyId: string;
  name: string;
  status: string;
  waitingFor: string | null;
  host: string;
  herd: string;
  role: string | null;
  taskId: string | null;
  taskTitle: string | null;
  goalId: string | null;
  statusChangedAt: string;
  assignmentStartedAt: string | null;
  assignmentEndedAt: string | null;
  retiredAt: string | null;
};

export type CapiesData = { capies: CapyRow[] };

export type OverviewData = {
  capacity: HerdsData;
  activity: {
    id: string;
    title: string;
    status: string;
    repo?: string | null;
    updatedAt: string;
  }[];
  hosts: { online: number; total: number };
  herds: { active: number; withdrawn: number };
  capies: Record<string, number>;
  tasks: Record<string, number>;
};
