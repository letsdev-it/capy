import { useEffect, useState } from 'react';
import {
  discoveryApiRef,
  fetchApiRef,
  useApi,
} from '@backstage/core-plugin-api';
import { Link, Typography } from '@material-ui/core';
import { capyHerdImage, Panel, useCenterStyles } from '@letsdev-it/capy-react';
import { version } from '../package.json';

const repo = 'https://github.com/letsdev-it/capy';
const external = { target: '_blank', rel: 'noopener noreferrer' };
type PackageInfo = { name: string; version?: string };

function versions(items: PackageInfo[]) {
  return items
    .map(m => [m.name, m.version].filter(Boolean).join(' '))
    .join(' · ');
}

export function About() {
  const c = useCenterStyles();
  const discovery = useApi(discoveryApiRef);
  const { fetch } = useApi(fetchApiRef);
  const [info, setInfo] = useState<{
    modules: PackageInfo[];
    connectors: PackageInfo[];
  }>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const base = await discovery.getBaseUrl('capy');
      const response = await fetch(`${base}/about`, {
        signal: controller.signal,
      });
      if (!response.ok) return;
      const data = await response.json();
      if (!controller.signal.aborted && Array.isArray(data.modules))
        setInfo({
          modules: data.modules,
          connectors: Array.isArray(data.connectors) ? data.connectors : [],
        });
    }
    // A disconnected backend must not hide support links or the frontend version.
    load().catch(() => undefined);
    return () => controller.abort();
  }, [discovery, fetch]);

  return (
    <footer aria-label="About Capy" style={{ marginTop: 24 }}>
      <Panel>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 16,
            padding: 20,
          }}
        >
          <img src={capyHerdImage} width={64} alt="" />
          <div style={{ flex: '1 1 270px', minWidth: 0 }}>
            <Typography
              component="h2"
              variant="subtitle1"
              style={{ fontWeight: 600 }}
            >
              Capy <span className={c.muted}>v{version}</span>
            </Typography>
            <div className={c.muted}>
              © 2026{' '}
              <Link {...external} href="https://letsdev.it">
                letsdev.it
              </Link>{' '}
              - Marcin Liszewski (
              <Link {...external} href="https://github.com/MarcinWorkDev">
                MarcinWorkDev
              </Link>
              )
            </div>
            {info && (
              <div
                className={c.muted}
                style={{ marginTop: 8, lineHeight: 1.65 }}
              >
                <div>
                  <strong>Modules</strong> · {versions(info.modules)}
                </div>
                {info.connectors.length > 0 && (
                  <div>
                    <strong>Connectors</strong> · {versions(info.connectors)}
                  </div>
                )}
              </div>
            )}
          </div>
          <div
            className={c.row}
            style={{ gap: 16, flexWrap: 'wrap', fontSize: 14 }}
          >
            <Link {...external} href={repo}>
              GitHub
            </Link>
            <Link {...external} href={`${repo}/issues/new/choose`}>
              Report an issue
            </Link>
            <Link {...external} href={`${repo}/blob/main/LICENSE`}>
              MIT License
            </Link>
          </div>
        </div>
      </Panel>
    </footer>
  );
}
