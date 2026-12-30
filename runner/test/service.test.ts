import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildLaunchAgent, buildSystemdUnit } from '../src/service.ts';

const input = {
  node: '/opt/node/bin/node',
  main: '/lib/runner/main.js',
  config: '/home/a & b/"config" $x%z.conf',
  path: '/opt/node/bin:/usr/bin',
};

describe('user service definitions', () => {
  it('escapes XML values and passes arguments separately to launchd', () => {
    const plist = buildLaunchAgent(input);
    assert.ok(
      plist.includes(
        '<string>/home/a &amp; b/&quot;config&quot; $x%z.conf</string>',
      ),
    );
    assert.ok(plist.includes('<string>--config</string>'));
    assert.ok(plist.includes('<key>KeepAlive</key><true/>'));
  });

  it('escapes systemd specifiers, variable expansion and quotes in arguments', () => {
    const unit = buildSystemdUnit(input);
    assert.ok(unit.includes('"/home/a & b/\\"config\\" $$x%%z.conf"'));
    assert.ok(unit.includes('Environment="PATH=/opt/node/bin:/usr/bin"'));
    assert.ok(unit.includes('WantedBy=default.target'));
  });

  it('rejects control characters in both formats', () => {
    for (const build of [buildLaunchAgent, buildSystemdUnit]) {
      assert.throws(
        () => build({ ...input, config: '/tmp/a\nb' }),
        /control characters/,
      );
    }
  });
});
