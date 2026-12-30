import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

/** Keep terminal editing and raw-mode cleanup, but discard readline's echo. */
export async function promptRegistrationToken(): Promise<string> {
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
  try {
    process.stderr.write('Registration token: ');
    return await new Promise<string>((resolve, reject) => {
      reader.once('line', resolve);
      reader.once('SIGINT', () => reader.close());
      reader.once('close', () => reject(new Error('Registration cancelled')));
    });
  } finally {
    reader.close();
    process.stderr.write('\n');
  }
}
