import express from 'express';
import Router from 'express-promise-router';
import { receiveSignal } from '../domain';
import type { ForemanInbox } from '../application/foremanInbox';
import type { Logger } from '@letsdev-it/capy-core';

const STATUS: Record<string, number> = {
  unknown_signal: 404,
  invalid_signal: 400,
  signal_taken: 409,
  signal_late: 410,
};

/**
 * Where other systems send signals. They have no account here: the
 * address itself says that they may, for one block of one run and one time.
 */
export function createSignalRouter({
  inbox,
  logger,
  afterSignal,
}: {
  inbox: ForemanInbox;
  logger: Logger;
  /** Sends on what the signal made ready. */
  afterSignal: () => Promise<void>;
}): express.Router {
  const router = Router();
  router.post(
    '/signals/:run/:block/:round/:token',
    express.json({ limit: '64kb', strict: false }),
    async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const empty =
        !Number(req.headers['content-length'] ?? 0) &&
        !req.headers['transfer-encoding'];
      if (!empty && !req.is('json')) {
        res.status(415).json({ error: 'the signal has to be JSON' });
        return;
      }
      const { run, block, round, token } = req.params;
      const result = await inbox.submit(board =>
        receiveSignal(board, {
          runId: run,
          block,
          round: Number(round),
          token,
          body: empty ? undefined : req.body,
        }),
      );
      if (!result.ok) {
        const [{ code, message }] = result.rejections;
        // Never the address: whoever reads the log could use it.
        logger.info(`Signal refused: ${code}`);
        res.status(STATUS[code] ?? 400).json({ error: message });
        return;
      }
      logger.info(
        `Signal for ${block} ${result.repeated ? 'repeated' : 'accepted'}`,
      );
      res.status(202).json({ accepted: true, repeated: result.repeated });
      if (!result.repeated) await afterSignal();
    },
  );
  return router;
}
