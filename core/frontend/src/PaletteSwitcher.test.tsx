import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PaletteSwitcher } from './RanchPalette';

it('shows the selected palette and reports a new selection', () => {
  const onSelect = jest.fn();
  render(
    <MemoryRouter>
      <PaletteSwitcher value="slate" onSelect={onSelect} />
    </MemoryRouter>,
  );

  expect(screen.getAllByRole('button')).toHaveLength(6);
  expect(screen.getByRole('button', { name: 'Slate' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Lagoon' }));
  expect(onSelect).toHaveBeenCalledWith('lagoon');
});
