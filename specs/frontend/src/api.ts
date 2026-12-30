import { useMemo } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';

export type Push = {
  number?: number;
  revision: string;
  files: { path: string; content: string; restore?: boolean }[];
  title: string;
  requestId: string;
};
export type Source = {
  draftsEnabled?: boolean;
  storageKey?: string;
  branch: string;
  revision: string;
  files: string[];
  repo: string;
  directory: string;
  writable: boolean;
  canPlan: boolean;
};

export type Pull = {
  number: number;
  title: string;
  url: string;
  revision: string;
  draft?: boolean;
  state: string;
  branch: string;
};

export type Commit = {
  revision: string;
  title: string;
  url: string;
  date: string;
  author?: string;
  backstageUser?: string;
};

export type Proposal = {
  path: string;
  revision: string;
  content: string;
  title: string;
  requestId: string;
};

export type GoalLink = {
  goalId: string;
  title: string;
  revision: string;
  pullNumber?: number;
  path: string;
  status: 'current' | 'changed' | 'unknown';
};

export const goalUrl = (goalId: string) =>
  `/capy?tab=goals&goal=${encodeURIComponent(goalId)}`;

export type GoalRequest = {
  title: string;
  description: string;
  requestId: string;
  path: string;
  revision: string;
  pullNumber?: number;
};

export class SpecsApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function useSpecsApi(entityRef: string) {
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);

  return useMemo(() => {
    async function request<T>(
      path: string,
      options: {
        query?: Record<string, string>;
        body?: object;
        signal?: AbortSignal;
      } = {},
    ): Promise<T> {
      const base = `${await discovery.getBaseUrl('capy')}/specs`;
      const { query, body, signal } = options;
      const params = new URLSearchParams({ entityRef, ...query });
      const response = await fetch(
        body ? `${base}${path}` : `${base}${path}?${params}`,
        {
          signal,
          ...(body && {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entityRef, ...body }),
          }),
        },
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => undefined);
        throw new SpecsApiError(
          response.status,
          payload?.error?.message ??
            `Capy Specs request failed (${response.status})`,
        );
      }
      return response.json();
    }

    return {
      source: (signal: AbortSignal, number?: number) =>
        request<Source>('/source', {
          signal,
          query: number ? { draftNumber: String(number) } : {},
        }),
      drafts: (signal: AbortSignal) =>
        request<{ pulls: Pull[] }>('/drafts', { signal }),
      push: (body: Push) => request<Pull>('/drafts/push', { body }),
      ready: (number: number, revision: string) =>
        request<Pull>('/drafts/ready', { body: { number, revision } }),
      document: (
        path: string,
        revision: string,
        signal: AbortSignal,
        number?: number,
      ) =>
        request<{ content: string }>('/document', {
          query: {
            path,
            revision,
            ...(number ? { draftNumber: String(number) } : {}),
          },
          signal,
        }),
      pulls: (signal: AbortSignal) =>
        request<{ pulls: Pull[] }>('/pulls', { signal }),
      history: (path: string, signal: AbortSignal, number?: number) =>
        request<{ commits: Commit[] }>('/history', {
          query: { path, ...(number ? { draftNumber: String(number) } : {}) },
          signal,
        }),
      links: (signal: AbortSignal) =>
        request<{ links: GoalLink[] }>('/links', { signal }),
      propose: (body: Proposal) => request<Pull>('/proposals', { body }),
      createGoal: (body: GoalRequest) =>
        request<{ goalId: string }>('/goals', { body }),
    };
  }, [discovery, entityRef, fetch]);
}

export type SpecsApi = ReturnType<typeof useSpecsApi>;
