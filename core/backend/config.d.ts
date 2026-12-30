export interface Config {
  capy?: {
    modules?: {
      ranch?: {
        /** @visibility frontend */
        enabled?: boolean;
      };
      specs?: {
        /** @visibility frontend */
        enabled?: boolean;
        releaseOperators?: string[];
        releaseReporters?: string[];
        sources?: Array<{
          entityRef: string;
          host: string;
          repo: string;
          directory: string;
          branch?: string;
          connection?: string;
          readers?: string[];
          writers?: string[];
          planners?: string[];
          related?: string[];
          workflow?: string;
        }>;
      };
    };
    /** Seconds without a heartbeat after which a host is offline. Default 120. */
    heartbeatTimeoutSeconds?: number;
    /** PATH executable basenames to check on runners. An empty list disables checks. */
    capabilityChecks?: Array<{ name: string; command: string }>;
    /** Optional allowlist of Backstage user entity references allowed to manage Settings. */
    settingsOperators?: string[];
    workflows?: {
      /**
       * How many runs of a workflow may go on at once, by the id of the
       * workflow. `default` is for the others. Default 5.
       */
      maxParallel?: { [workflow: string]: number };
    };
    /** Backend-only credentials available to Settings by ID. */
    credentials?: {
      linear?: Array<{
        id: string;
        /** @visibility secret */
        token?: string;
        tokenType?: 'oauth' | 'apiKey';
        clientId?: string;
        /** @visibility secret */
        clientSecret?: string;
        scopes?: string[];
        tokenUrl?: string;
        url?: string;
      }>;
      /** For HTTP connections of workflows. */
      http?: Array<{
        id: string;
        /** The only place the token may be sent to, e.g. https://ci.example.com. */
        origin: string;
        /** @visibility secret */
        token: string;
        /** Default `authorization`. */
        header?: string;
        /** Before the token; default `Bearer` for `authorization`. */
        scheme?: string;
      }>;
      github?: Array<{
        id: string;
        role: 'centrala' | 'developer' | 'reviewer';
        appId: number;
        clientId: string;
        /** @visibility secret */
        privateKeyPath: string;
      }>;
    };
    github?: {
      /** @deprecated Ignored; monitoring reads as the centrala GitHub App. */
      token?: string;
      /** GitHub App identities by role: centrala, developer, reviewer. */
      apps?: {
        [role: string]: {
          appId: number;
          clientId: string;
          /** Path to the PEM private key; relative paths start at the backend's working directory. */
          privateKeyPath: string;
        };
      };
    };
    /** Telemetry of the work on tasks. Without it nothing is collected. */
    telemetry?: {
      langfuse?: {
        /** Default true. */
        enabled?: boolean;
        /** For example http://localhost:3030. */
        baseUrl: string;
        publicKey: string;
        /** @visibility secret */
        secretKey: string;
        /** Langfuse environment, for example `local`. Default `default`. */
        environment?: string;
      };
    };
    /** Host ↔ runner identity bindings. */
    runners?: Array<{
      host: string;
      /** Subject of the host's backend.auth.externalAccess token. */
      subject: string;
    }>;
  };
}
