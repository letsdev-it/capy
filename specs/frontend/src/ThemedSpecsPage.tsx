import { useMemo } from 'react';
import { ThemeProvider, useTheme, type Theme } from '@material-ui/core/styles';
import { previewPalette, useRanchPalette } from '@letsdev-it/capy-react';
import { SpecsPage } from './SpecsPage';

export function ThemedSpecsPage({
  ranchEnabled = true,
}: {
  ranchEnabled?: boolean;
}) {
  const { saved } = useRanchPalette();
  const host = useTheme<Theme>();
  const theme = useMemo(() => {
    const palette = previewPalette(host, saved);
    if (saved !== 'outline') return { ...host, palette };
    const dark = palette.type === 'dark';
    return {
      ...host,
      palette: {
        ...palette,
        divider: dark ? '#708d8b' : '#91b3ad',
        primary: {
          ...palette.primary,
          main: dark ? '#86c7bc' : '#247769',
          contrastText: dark ? '#182420' : '#fff',
        },
      },
    };
  }, [host, saved]);
  return (
    <ThemeProvider theme={theme}>
      <SpecsPage ranchEnabled={ranchEnabled} />
    </ThemeProvider>
  );
}
