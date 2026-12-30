import { render, screen } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@material-ui/core/styles';
import { ThemedSpecsPage } from './ThemedSpecsPage';

const mockApi = {
  fetch: jest.fn(),
  getBaseUrl: async () => '/api/user-settings',
};
jest.mock('@backstage/core-plugin-api', () => ({
  useApi: () => mockApi,
}));
jest.mock('./SpecsPage', () => ({
  SpecsPage: function Probe() {
    const { useTheme } = jest.requireActual('@material-ui/core/styles');
    const { palette } = useTheme();
    return (
      <span>
        {palette.background.paper} {palette.primary.main}
      </span>
    );
  },
}));

it('uses the account palette from Ranch in dark Specs', async () => {
  mockApi.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({ value: 'dusk' }),
  });
  render(
    <ThemeProvider theme={createTheme({ palette: { type: 'dark' } })}>
      <ThemedSpecsPage />
    </ThemeProvider>,
  );
  expect(await screen.findByText('#302b45 #c7acff')).toBeInTheDocument();
  expect(mockApi.fetch).toHaveBeenCalledWith(
    '/api/user-settings/buckets/capy/keys/palette',
  );
});
