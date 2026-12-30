import { HttpAuthService } from '@backstage/backend-plugin-api';
import { NotAllowedError } from '@backstage/errors';
import type express from 'express';

export type RequireOperator = (req: express.Request) => Promise<string>;

/**
 * Resolves the signed-in user behind a request (a user principal only) and
 * returns its entity ref. The local PoC uses guest sign-in, which is accepted
 * from localhost only.
 */
export function createRequireOperator(
  httpAuth: HttpAuthService,
): RequireOperator {
  return async req => {
    const { principal } = await httpAuth.credentials(req, { allow: ['user'] });
    // Never expose guest host management over the LAN.
    if (
      principal.userEntityRef.toLowerCase() === 'user:default/guest' &&
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        req.socket.remoteAddress ?? '',
      )
    ) {
      throw new NotAllowedError('Guest management is local only');
    }
    return principal.userEntityRef;
  };
}

/**
 * Access to the integration settings: a signed-in user, who must also be
 * listed in `capy.settingsOperators` when that is configured.
 */
export function createRequireSettingsOperator(
  requireOperator: RequireOperator,
  settingsOperators?: string[],
) {
  return async (req: express.Request) => {
    const user = await requireOperator(req);
    if (settingsOperators && !settingsOperators.includes(user))
      throw new NotAllowedError('Capy settings operator access required');
  };
}
