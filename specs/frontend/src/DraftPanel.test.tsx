import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DraftPanel } from './DraftPanel';
import type { Pull, Source, SpecsApi } from './api';

jest.mock('./DocumentEditor', () => ({
  DocumentSurface: ({ path, draft, update, navigation, busy }: any) => (
    <div>
      <textarea
        aria-label={`Edit ${path}`}
        value={draft}
        disabled={busy}
        onChange={event => update(event.target.value)}
      />
      {navigation.files.map((file: string) => (
        <button key={file} onClick={() => navigation.select(file)}>
          {file}
        </button>
      ))}
    </div>
  ),
}));

const source: Source = {
  storageKey: 'test',
  branch: 'main',
  revision: 'r1',
  files: ['a.md', 'b.md'],
  repo: 'team/repo',
  directory: 'docs',
  writable: true,
  canPlan: true,
};
const pull: Pull = {
  number: 42,
  title: 'Working draft',
  url: 'https://example.com/42',
  revision: 'r1',
  state: 'open',
  branch: 'draft/42',
  draft: true,
};
const original = { 'a.md': 'First\nMiddle\nLast\n', 'b.md': 'Other\n' };

function makeApi(selected?: Pull) {
  return {
    source: jest.fn(async () => source),
    drafts: jest.fn(async () => ({ pulls: selected ? [selected] : [] })),
    document: jest.fn(async (path: keyof typeof original) => ({
      content: original[path],
    })),
    push: jest.fn(async () => pull),
    ready: jest.fn(async () => ({ ...pull, draft: false })),
  };
}
const noop = () => {};
function Harness({
  api,
  selected,
  onPull = noop,
  switchTo = noop,
}: {
  api: ReturnType<typeof makeApi>;
  selected?: Pull;
  onPull?: (pull: Pull) => void;
  switchTo?: (pull?: Pull, file?: string) => void;
}) {
  const [path, setPath] = useState('a.md');
  return (
    <DraftPanel
      api={api as unknown as SpecsApi}
      source={source}
      selected={selected}
      path={path}
      select={setPath}
      switchTo={switchTo}
      onPull={onPull}
      onDirty={noop}
      onFiles={noop}
    />
  );
}

beforeEach(() => localStorage.clear());
function expandChanges() {
  const bar = screen.getByRole('button', { name: 'Diff and commit' });
  expect(bar).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(bar);
}

it('autosaves edits and title across remounts', async () => {
  const api = makeApi();
  const view = render(<Harness api={api} />);
  const editor = await screen.findByRole('textbox', { name: 'Edit a.md' });
  fireEvent.change(editor, { target: { value: 'My draft\n' } });
  expandChanges();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Commit message & draft title' }),
    {
      target: { value: 'My title' },
    },
  );
  expect(screen.getByText(/Saved locally/)).toBeVisible();
  view.unmount();
  render(<Harness api={api} />);
  expect(await screen.findByRole('textbox', { name: 'Edit a.md' })).toHaveValue(
    'My draft\n',
  );
  expandChanges();
  expect(
    screen.getByRole('textbox', { name: 'Commit message & draft title' }),
  ).toHaveValue('My title');
});

it('pushes all changed files in one request', async () => {
  const api = makeApi();
  const onPull = jest.fn();
  const switchTo = jest.fn();
  render(<Harness api={api} onPull={onPull} switchTo={switchTo} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit a.md' }), {
    target: { value: 'Changed A\n' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'b.md' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit b.md' }), {
    target: { value: 'Changed B\n' },
  });
  expandChanges();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Commit message & draft title' }),
    {
      target: { value: 'Two files' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await waitFor(() => expect(api.push).toHaveBeenCalledTimes(1));
  expect(api.push).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: 'r1',
      title: 'Two files',
      files: [
        { path: 'a.md', content: 'Changed A\n' },
        { path: 'b.md', content: 'Changed B\n' },
      ],
      requestId: expect.any(String),
    }),
  );
  await waitFor(() => expect(onPull).toHaveBeenCalledWith(pull));
  expect(switchTo).toHaveBeenCalledWith(pull, 'b.md');
});

it('rebases non-overlapping changes on the latest revision', async () => {
  const api = makeApi();
  api.source.mockResolvedValue({ ...source, revision: 'r2' });
  api.document.mockImplementation(async (path, ...args: any[]) => {
    // The initial document uses r1 and the latest document uses r2.
    return {
      content:
        path === 'a.md' && args[0] === 'r2'
          ? 'First\nMiddle\nRemote\n'
          : original[path],
    };
  });
  render(<Harness api={api} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit a.md' }), {
    target: { value: 'Local\nMiddle\nLast\n' },
  });
  expandChanges();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Commit message & draft title' }),
    {
      target: { value: 'Rebase' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await waitFor(() =>
    expect(api.push).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 'r2',
        files: [{ path: 'a.md', content: 'Local\nMiddle\nRemote\n' }],
      }),
    ),
  );
});

it('opens conflict resolution without posting overlapping edits', async () => {
  const api = makeApi();
  api.source.mockResolvedValue({ ...source, revision: 'r2' });
  api.document.mockImplementation(async (path, ...args: any[]) => ({
    content:
      path === 'a.md' && args[0] === 'r2'
        ? 'Remote\nMiddle\nLast\n'
        : original[path],
  }));
  render(<Harness api={api} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit a.md' }), {
    target: { value: 'Local\nMiddle\nLast\n' },
  });
  expandChanges();
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Commit message & draft title' }),
    {
      target: { value: 'Conflict' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  expect(
    await screen.findByRole('dialog', { name: 'Resolve document conflicts' }),
  ).toBeVisible();
  expect(api.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply resolution' }));
  expect(
    screen.getByText('Decision saved locally. Push checks Git again.'),
  ).toBeVisible();
  expect(api.push).not.toHaveBeenCalled();
});

it('submits an existing clean draft for review', async () => {
  const api = makeApi(pull);
  const onPull = jest.fn();
  const switchTo = jest.fn();
  render(
    <Harness api={api} selected={pull} onPull={onPull} switchTo={switchTo} />,
  );
  await screen.findByRole('textbox', { name: 'Edit a.md' });
  fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
  await waitFor(() => expect(api.ready).toHaveBeenCalledWith(42, 'r1'));
  await waitFor(() =>
    expect(onPull).toHaveBeenCalledWith({ ...pull, draft: false }),
  );
  expect(switchTo).toHaveBeenCalledWith(undefined, 'a.md');
});

it('rechecks the remote revision after resolving a conflict on an existing draft', async () => {
  const api = makeApi(pull);
  api.source.mockResolvedValue({ ...source, revision: 'r2' });
  api.document.mockImplementation(async (path, ...args: any[]) => ({
    content: args[0] === 'r1' ? original[path] : `${args[0]}\nMiddle\nLast\n`,
  }));
  render(<Harness api={api} selected={pull} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit a.md' }), {
    target: { value: 'Local\nMiddle\nLast\n' },
  });
  expandChanges();
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Keep mine' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply resolution' }));
  api.source.mockResolvedValue({ ...source, revision: 'r3' });
  expandChanges();
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await screen.findByText('r3');
  expect(api.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply resolution' }));
  expandChanges();
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await waitFor(() =>
    expect(api.push).toHaveBeenCalledWith(
      expect.objectContaining({
        number: 42,
        revision: 'r3',
        files: [{ path: 'a.md', content: 'Local\nMiddle\nLast\n' }],
      }),
    ),
  );
});

it('requires an explicit choice to restore a document deleted in Git', async () => {
  const api = makeApi(pull);
  api.source.mockResolvedValue({ ...source, revision: 'r2', files: ['b.md'] });
  render(<Harness api={api} selected={pull} />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Edit a.md' }), {
    target: { value: 'Restore me' },
  });
  expandChanges();
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await screen.findByText(/Deleted in Git/);
  expect(api.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep my version' }));
  expandChanges();
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  await waitFor(() =>
    expect(api.push).toHaveBeenCalledWith(
      expect.objectContaining({
        number: 42,
        revision: 'r2',
        files: [{ path: 'a.md', content: 'Restore me', restore: true }],
      }),
    ),
  );
});
