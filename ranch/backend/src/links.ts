const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/;

/**
 * Addresses of items of the board for other systems. One that only this
 * computer knows is of no use to the people there.
 */
export const linkTo =
  (baseUrl: string | undefined) =>
  (kind: 'goal' | 'task', id: string): string | undefined => {
    if (!baseUrl || LOCAL.test(new URL(baseUrl).hostname)) return undefined;
    const query = new URLSearchParams({ tab: `${kind}s`, [kind]: id });
    return `${baseUrl.replace(/\/+$/, '')}/capy?${query}`;
  };
