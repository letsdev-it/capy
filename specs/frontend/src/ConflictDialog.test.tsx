import { fireEvent, render, screen, within } from '@testing-library/react';
import { ConflictDialog } from './ConflictDialog';

const base = 'Heading\nOriginal\nSeparator\nSecond original\nEnd\n';
const local = 'Heading\nMine\nSeparator\nSecond mine\nEnd\n';
const remote = 'Heading\nLatest\nSeparator\nSecond latest\nEnd\n';

function open() {
  const onResolve = jest.fn();
  const onCancel = jest.fn();
  render(
    <ConflictDialog
      path="guide.md"
      base={base}
      local={local}
      remote={remote}
      onResolve={onResolve}
      onCancel={onCancel}
    />,
  );
  return { onResolve, onCancel };
}

it('requires a choice for each conflict and preserves nonconflicting text', () => {
  const { onResolve } = open();
  const apply = screen.getByRole('button', { name: 'Apply resolution' });
  expect(apply).toBeDisabled();
  const first = screen.getByText('Conflict 1').parentElement!;
  const second = screen.getByText('Conflict 2').parentElement!;
  fireEvent.click(within(first).getByRole('button', { name: 'Keep latest' }));
  expect(apply).toBeDisabled();
  fireEvent.click(within(second).getByRole('button', { name: 'Keep both' }));
  expect(
    screen.getByRole('textbox', { name: 'Combined document' }),
  ).toHaveValue(
    'Heading\nLatest\nSeparator\nSecond mine\nSecond latest\nEnd\n',
  );
  fireEvent.click(apply);
  expect(onResolve).toHaveBeenCalledWith(
    'Heading\nLatest\nSeparator\nSecond mine\nSecond latest\nEnd\n',
  );
});

it('preserves manual edits until the user explicitly discards them', () => {
  const { onResolve, onCancel } = open();
  const first = screen.getByText('Conflict 1').parentElement!;
  const second = screen.getByText('Conflict 2').parentElement!;
  fireEvent.click(within(first).getByRole('button', { name: 'Keep mine' }));
  fireEvent.click(within(second).getByRole('button', { name: 'Keep latest' }));
  const result = screen.getByRole('textbox', { name: 'Combined document' });
  fireEvent.change(result, { target: { value: 'My edited result' } });
  expect(
    within(first).getByRole('button', { name: 'Keep latest' }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Reset to choices' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect(result).toHaveValue('My edited result');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue resolving' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply resolution' }));
  expect(onResolve).toHaveBeenCalledWith('My edited result');
  fireEvent.click(screen.getByRole('button', { name: 'Reset to choices' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Discard edits and reset' }),
  );
  expect(result).toHaveValue('Heading\nMine\nSeparator\nSecond latest\nEnd\n');
});
