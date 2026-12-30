import {
  getContrastRatio,
  getLuminance,
} from '@material-ui/core/styles/colorManipulator';
import { createTheme } from '@material-ui/core/styles';
import { previewPalette } from '@letsdev-it/capy-react';

for (const type of ['light', 'dark'] as const) {
  const theme = createTheme({ palette: { type } });
  it(`inherits the ${type} Backstage palette for Backstage and Outline`, () => {
    expect(previewPalette(theme, 'backstage')).toBe(theme.palette);
    expect(previewPalette(theme, 'outline')).toBe(theme.palette);
  });
  for (const id of ['slate', 'lagoon', 'woodland', 'dusk'] as const) {
    it(`uses ${type} surfaces and readable text for ${id}`, () => {
      const p = previewPalette(theme, id);
      expect(p.type).toBe(type);
      for (const bg of [p.background.default, p.background.paper]) {
        expect(getLuminance(bg) > 0.5).toBe(type === 'light');
        for (const fg of [p.text.primary, p.text.secondary, p.primary.main]) {
          expect(getContrastRatio(bg, fg)).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }
}
