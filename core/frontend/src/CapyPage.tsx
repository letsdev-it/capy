import { useTheme, type Theme } from '@material-ui/core/styles';
import { PaletteSwitcher } from './RanchPalette';
import {
  CapyTheme,
  capyHerdImage,
  paletteName,
  StatusLabel,
  useCenterStyles,
  useRanchPalette,
  type RanchPalette,
} from '@letsdev-it/capy-react';
import { useState } from 'react';
import { IconButton } from '@material-ui/core';
import Refresh from '@material-ui/icons/Refresh';
import { useSearchParams } from 'react-router-dom';
import { Content } from '@backstage/core-components';
import { Tab, Tabs, Typography } from '@material-ui/core';
import { Settings } from './Settings';
import {
  ranchTabs,
  RefreshContext,
  useOpenCount,
} from '@letsdev-it/capy-ranch';

function CapyTabs({
  value,
  onChange,
  ranchEnabled,
}: {
  value: string;
  onChange: (tab: string) => void;
  ranchEnabled: boolean;
}) {
  const c = useCenterStyles();
  const open = useOpenCount(ranchEnabled);
  const settings = { id: 'settings', label: 'Settings' };
  const tabs = ranchEnabled ? [...ranchTabs, settings] : [settings];
  return (
    <Tabs
      value={value}
      onChange={(_, v) => onChange(v)}
      className={c.tabs}
      indicatorColor="primary"
      textColor="primary"
      variant="scrollable"
      scrollButtons="auto"
      aria-label="Capy"
    >
      {tabs.map(({ id, label }) => (
        <Tab
          value={id}
          key={id}
          label={id === 'inbox' && open ? `Inbox (${open})` : label}
        />
      ))}
    </Tabs>
  );
}

function CapyCenter({
  baseTheme,
  preview,
  preference,
  ranchEnabled,
}: {
  preview?: RanchPalette;
  baseTheme: Theme;
  preference: ReturnType<typeof useRanchPalette>;
  ranchEnabled: boolean;
}) {
  const [tick, refresh] = useState(0);
  const [status, report] = useState('Connecting');
  const c = useCenterStyles();
  const [params, setParams] = useSearchParams();
  const paletteMessage = preview
    ? 'Preview only. Select a palette to save it.'
    : preference.message;
  const palette = preview ?? preference.saved;
  const requestedTab = params.get('tab');
  const ranchTab = requestedTab === 'needs' ? 'goals' : requestedTab;
  const tab =
    !ranchEnabled || requestedTab === 'settings'
      ? 'settings'
      : ranchTabs.find(t => t.id === ranchTab)?.id ?? 'overview';
  const View = ranchTabs.find(t => t.id === tab)?.View;
  return (
    <Content
      data-palette={palette}
      className={palette !== 'backstage' ? c.preview : undefined}
    >
      <div className={c.root}>
        <div className={c.bar}>
          <div className={c.row}>
            <img className={c.avatar} src={capyHerdImage} alt="" />
            <Typography component="h1" variant="h5">
              Capy
            </Typography>
          </div>
          {preview && tab !== 'settings' && <PaletteSwitcher value={preview} />}
          {tab !== 'settings' && (
            <div className={c.row}>
              <StatusLabel status={status} />
              <span className={c.muted}>Refreshes every 15s</span>
              <IconButton
                aria-label="Refresh Capy Ranch"
                onClick={() => refresh(t => t + 1)}
                size="small"
              >
                <Refresh />
              </IconButton>
            </div>
          )}
        </div>
        <RefreshContext.Provider
          value={{ tick, report, refresh: () => refresh(t => t + 1) }}
        >
          <CapyTabs
            ranchEnabled={ranchEnabled}
            value={tab}
            onChange={value =>
              setParams(
                preview ? { tab: value, palette: preview } : { tab: value },
              )
            }
          />
          {View && <View />}
          {tab === 'settings' && (
            <Settings
              ranchEnabled={ranchEnabled}
              appearance={
                <div style={{ padding: 16 }}>
                  <PaletteSwitcher
                    baseTheme={baseTheme}
                    value={palette}
                    disabled={preference.busy}
                    onSelect={id => {
                      if (preview) {
                        const next = new URLSearchParams(params);
                        next.delete('palette');
                        setParams(next, { replace: true });
                      }
                      preference.save(id);
                    }}
                  />
                  <div className={c.bar} style={{ margin: '12px 0 0' }}>
                    <span className={c.muted}>
                      Ranch and Specs follow Backstage’s light or dark mode.
                      Guest users share one palette.
                    </span>
                    <span className={c.muted} role="status">
                      {preference.busy ? 'Updating…' : paletteMessage}
                    </span>
                  </div>
                </div>
              }
            />
          )}
        </RefreshContext.Provider>
      </div>
    </Content>
  );
}

export function CapyPage({ ranchEnabled = true }: { ranchEnabled?: boolean }) {
  const [params] = useSearchParams();
  const baseTheme = useTheme<Theme>();
  const preference = useRanchPalette();
  const preview = paletteName(params.get('palette'));
  return (
    <CapyTheme preview={preview ?? preference.saved}>
      <CapyCenter
        ranchEnabled={ranchEnabled}
        baseTheme={baseTheme}
        preview={preview}
        preference={preference}
      />
    </CapyTheme>
  );
}
