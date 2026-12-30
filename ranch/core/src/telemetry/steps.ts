import { Observation } from './observation';

/** Measures calls to an integration, to be shown below a Ranch Foreman operation. */
export class Steps {
  readonly all: Observation[] = [];

  async run<T>(
    name: string,
    input: unknown,
    work: () => Promise<T>,
  ): Promise<T> {
    const start = Date.now();
    const add = (output: unknown, status?: 'error', error?: unknown) =>
      this.all.push({
        id: `${name}:${this.all.length}`,
        kind: 'span',
        name,
        start,
        end: Date.now(),
        input,
        output,
        ...(status
          ? {
              status,
              error: error instanceof Error ? error.message : String(error),
              attributes: {
                error_type: error instanceof Error ? error.name : 'Error',
              },
            }
          : {}),
      });
    try {
      const result = await work();
      add(result);
      return result;
    } catch (error) {
      add(undefined, 'error', error);
      throw error;
    }
  }
}
