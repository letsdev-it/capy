import { WorkspaceFrame, ExpandButton } from './WorkspaceFrame';
import reading from './capy-reading.png';
import writing from './capy-writing.png';
import FolderOpen from '@material-ui/icons/FolderOpen';
import { DraftPanel } from './DraftPanel';
import { FileTree } from './FileTree';
import MenuOpen from '@material-ui/icons/MenuOpen';
import DescriptionOutlined from '@material-ui/icons/DescriptionOutlined';
import History from '@material-ui/icons/History';
import CallSplit from '@material-ui/icons/CallSplit';
import FlagOutlined from '@material-ui/icons/FlagOutlined';
import LockOutlined from '@material-ui/icons/LockOutlined';
import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { Progress } from '@backstage/core-components';
import { useEntity } from '@backstage/plugin-catalog-react';
import {
  Button,
  Typography,
  Dialog,
  DialogTitle,
  DialogActions,
} from '@material-ui/core';
import { goalUrl, useSpecsApi } from './api';
import type { Pull, Source, SpecsApi } from './api';
import { DocumentEditor } from './DocumentEditor';
import { GoalDialog } from './GoalDialog';
import type { GoalContext } from './GoalDialog';
import { Section, SpecsError, useRead, useStyles } from './ui';

export function SpecsPage({ ranchEnabled = true }: { ranchEnabled?: boolean }) {
  const { entity } = useEntity();
  const entityRef = stringifyEntityRef(entity);
  return (
    <EntitySpecs
      key={entityRef}
      entityRef={entityRef}
      ranchEnabled={ranchEnabled}
    />
  );
}

function EntitySpecs({
  entityRef,
  ranchEnabled,
}: {
  entityRef: string;
  ranchEnabled: boolean;
}) {
  const classes = useStyles();
  const api = useSpecsApi(entityRef);
  const { value: source, error } = useRead(api.source);
  return (
    <div className={classes.content}>
      {error && <SpecsError error={error} />}
      {!source && !error && <Progress />}
      {source && (
        <WorkspaceFrame>
          <Branches api={api} base={source} ranchEnabled={ranchEnabled} />
        </WorkspaceFrame>
      )}
    </div>
  );
}

function Branches({
  api,
  base,
  ranchEnabled,
}: {
  api: SpecsApi;
  base: Source;
  ranchEnabled: boolean;
}) {
  const classes = useStyles();
  const tabKey = `capy-specs:active:${base.storageKey}`;
  const [target, setTarget] = useState<{
    draft?: Pull;
    file?: string;
    version: number;
    resume?: number;
  }>(() => {
    try {
      const resume =
        base.writable &&
        base.draftsEnabled &&
        Number(sessionStorage.getItem(tabKey));
      if (resume && Number.isSafeInteger(resume) && resume > 0)
        return { resume, version: 1 };
    } catch {
      /* Storage can be disabled. */
    }
    return { version: 0 };
  });
  const [last, setLast] = useState<Pull>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const draft = target.resume
        ? (await api.drafts(signal)).pulls.find(p => p.number === target.resume)
        : target.draft;
      const source = target.version
        ? await api.source(signal, draft?.number)
        : base;
      return { source, draft };
    },
    [api, base, target],
  );
  const { value, error } = useRead(load);
  const switchTo = (draft?: Pull, file?: string) => {
    try {
      if (draft) sessionStorage.setItem(tabKey, String(draft.number));
      else sessionStorage.removeItem(tabKey);
    } catch {
      /* Switching still works without session storage. */
    }
    setTarget(old => ({ draft, file, version: old.version + 1 }));
  };
  if (error)
    return (
      <>
        <ExpandButton />
        <SpecsError error={error} />
        <Button className={classes.button} onClick={() => switchTo()}>
          Return to {base.branch}
        </Button>
        <Button
          onClick={() =>
            setTarget(old => ({ ...old, version: old.version + 1 }))
          }
        >
          Retry
        </Button>
      </>
    );
  if (!value)
    return (
      <>
        <ExpandButton />
        <Progress />
      </>
    );
  return (
    <Workspace
      key={target.version}
      api={api}
      source={value.source}
      selected={value.draft}
      file={target.file}
      switchTo={switchTo}
      onPublished={setLast}
      last={last}
      ranchEnabled={ranchEnabled}
    />
  );
}

function Workspace({
  selected,
  file: initialFile,
  switchTo,
  onPublished,
  last,
  api,
  ranchEnabled,
  source: initialSource,
}: {
  api: SpecsApi;
  source: Source;
  ranchEnabled: boolean;
  selected?: Pull;
  file?: string;
  switchTo: (draft?: Pull, file?: string) => void;
  onPublished: (pull: Pull) => void;
  last?: Pull;
}) {
  const classes = useStyles();
  const [tab, setTab] = useState('Document');
  const pane = useRef<HTMLDivElement>(null);
  const [draftSlot, setDraftSlot] = useState<HTMLDivElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [source, setSource] = useState(initialSource);
  const canPlan = ranchEnabled && source.canPlan;
  const shared =
    !!source.storageKey && !!source.draftsEnabled && source.writable;
  const [localPaths, setLocalPaths] = useState<string[]>([]);
  const files = Array.from(new Set([...source.files, ...localPaths]));
  const [leaving, setLeaving] = useState<string>();
  const [path, setPath] = useState(() => {
    if (initialFile && source.files.includes(initialFile)) return initialFile;
    if (source.files.includes('index.md')) return 'index.md';
    return source.files.find(f => /^readme\.md$/i.test(f)) ?? source.files[0];
  });
  const [addedPulls, setAddedPulls] = useState<Pull[]>(last ? [last] : []);
  const [goal, setGoal] = useState<GoalContext>();
  const [linksVersion, setLinksVersion] = useState(0);
  const { value: pullData, error: pullsError } = useRead(api.pulls);
  const pulls = [
    ...addedPulls,
    ...(pullData?.pulls ?? []).filter(
      pull => !addedPulls.some(added => added.number === pull.number),
    ),
  ];

  function select(file: string, confirmed = false) {
    if (file !== path && dirty && !shared && !confirmed) {
      setLeaving(file);
      return;
    }
    if (!shared && file !== path) setDirty(false);
    if ((pane.current?.getBoundingClientRect().top ?? 0) < 0)
      pane.current?.scrollIntoView?.({ block: 'start' });
    setPath(file);
    setTab('Document');
  }
  return (
    <div className={classes.workspace}>
      {leaving && (
        <Dialog open onClose={() => setLeaving(undefined)}>
          <DialogTitle>Discard your changes and open another file?</DialogTitle>
          <DialogActions>
            <Button onClick={() => setLeaving(undefined)}>Cancel</Button>
            <Button
              onClick={() => {
                select(leaving, true);
                setLeaving(undefined);
              }}
            >
              Discard
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {!collapsed && (
        <aside className={classes.side}>
          <div className={classes.caption}>
            <img alt="" data-pose="read" src={reading} />
            <img alt="" data-pose="write" src={writing} />
            Capy Specs
          </div>
          <div className={classes.repo}>{source.repo}</div>
          <div className={classes.branch}>
            <CallSplit fontSize="small" />
            {selected ? `Draft #${selected.number}` : source.branch}
          </div>
          <div className={classes.folder}>
            <FolderOpen fontSize="small" />
            {source.directory || '/'}
          </div>
          <FileTree
            modified={localPaths}
            files={files}
            path={path}
            onSelect={select}
          />
          <div hidden={tab !== 'Document'} ref={setDraftSlot} />
        </aside>
      )}
      <div ref={pane} className={classes.main}>
        <div className={classes.tabs}>
          <button
            aria-label="Toggle explorer"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <MenuOpen fontSize="small" />
          </button>
          {Object.entries({
            Document: DescriptionOutlined,
            History,
            'Pull requests': CallSplit,
            ...(ranchEnabled ? { Goals: FlagOutlined } : {}),
          }).map(([name, Icon]) => (
            <button
              key={name}
              aria-pressed={tab === name}
              onClick={() => setTab(name)}
            >
              <Icon fontSize="small" />
              {name}
              {name === 'Document' && dirty ? ' •' : ''}
            </button>
          ))}
          <ExpandButton />
        </div>
        <div hidden={tab !== 'Document'}>
          {(!source.writable || (canPlan && !selected)) && (
            <div className={classes.crumb}>
              {!source.writable && (
                <span>
                  <LockOutlined style={{ fontSize: 14 }} /> Read only
                </span>
              )}
              {canPlan && !selected && path && (
                <Button
                  size="small"
                  className={classes.button}
                  onClick={() => setGoal({ path, revision: source.revision })}
                >
                  Create goal from description
                </Button>
              )}
            </div>
          )}
          {!path && <p>No Markdown documents found.</p>}
          {shared && (
            <DraftPanel
              slot={draftSlot}
              api={api}
              source={source}
              selected={selected}
              path={path}
              select={select}
              switchTo={switchTo}
              onPull={onPublished}
              onDirty={setDirty}
              onFiles={setLocalPaths}
            />
          )}
          {!shared && path && (
            <DocumentEditor
              key={path}
              path={path}
              navigation={{ files: source.files, select, setDirty }}
              initialRevision={source.revision}
              onSourceRefresh={setSource}
              canWrite={source.writable}
              api={api}
              onPull={pull =>
                setAddedPulls(previous => [
                  pull,
                  ...previous.filter(
                    existing => existing.number !== pull.number,
                  ),
                ])
              }
            />
          )}
        </div>
        <div hidden={tab !== 'Pull requests'}>
          <Section title="Pull requests">
            {pullsError && <SpecsError error={pullsError} />}
            {!pullData && !pullsError && <Progress />}
            {pullData && !pulls.length && (
              <Typography variant="body2">
                No pull requests for these TechDocs.
              </Typography>
            )}
            {pulls.length > 0 && (
              <ul className={classes.list}>
                {pulls.map(pull => (
                  <li key={pull.number} className={classes.row}>
                    <div>
                      <Typography variant="body2">
                        <a href={pull.url}>
                          #{pull.number} {pull.title}
                        </a>
                      </Typography>
                      <Typography color="textSecondary" variant="caption">
                        <span
                          className={classes.badge}
                          data-state={pull.draft ? 'draft' : pull.state}
                        >
                          {pull.draft ? 'Draft' : pull.state}
                        </span>{' '}
                        {pull.revision.slice(0, 10)}
                      </Typography>
                    </div>
                    {shared && pull.draft && (
                      <Button onClick={() => switchTo(pull, path)}>
                        Open draft
                      </Button>
                    )}
                    {canPlan && path && (
                      <Button
                        className={classes.button}
                        onClick={() =>
                          setGoal({ path, revision: pull.revision, pull })
                        }
                      >
                        Create goal from PR #{pull.number}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        {ranchEnabled && (
          <div hidden={tab !== 'Goals'}>
            <LinkedGoals key={linksVersion} api={api} />
          </div>
        )}
        <div hidden={tab !== 'History'}>
          {path && (
            <DocumentHistory number={selected?.number} path={path} api={api} />
          )}
        </div>
      </div>
      {ranchEnabled && goal && (
        <GoalDialog
          api={api}
          context={goal}
          close={() => setGoal(undefined)}
          onCreated={() => setLinksVersion(version => version + 1)}
        />
      )}
    </div>
  );
}

function DocumentHistory({
  path,
  api,
  number,
}: {
  path: string;
  api: SpecsApi;
  number?: number;
}) {
  const classes = useStyles();
  const load = useCallback(
    (signal: AbortSignal) => api.history(path, signal, number),
    [api, path, number],
  );
  const { value, error } = useRead(load);
  return (
    <Section title="Document history">
      {error && <SpecsError error={error} />}
      {!value && !error && <Progress />}
      {value && !value.commits.length && (
        <Typography variant="body2">No commits for this document.</Typography>
      )}
      {value && value.commits.length > 0 && (
        <ul className={classes.list}>
          {value.commits.map(commit => (
            <li key={commit.revision} className={classes.historyRow}>
              <Typography
                component="time"
                dateTime={commit.date}
                color="textSecondary"
                variant="caption"
              >
                {new Date(commit.date).toLocaleDateString()}
              </Typography>
              <Typography variant="caption" color="textSecondary">
                {commit.backstageUser ? (
                  <span title={commit.backstageUser}>
                    {commit.backstageUser.split('/').pop()}
                    <br />
                    {commit.author}
                  </span>
                ) : (
                  commit.author || '—'
                )}
              </Typography>
              <Typography variant="body2">
                <a href={commit.url}>{commit.title}</a>
              </Typography>
              <Typography color="textSecondary" variant="caption">
                <code className={classes.code}>
                  {commit.revision.slice(0, 12)}
                </code>
              </Typography>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function LinkedGoals({ api }: { api: SpecsApi }) {
  const classes = useStyles();
  const { value, error } = useRead(api.links);
  return (
    <Section title="Linked Ranch goals">
      {error && <SpecsError error={error} />}
      {!value && !error && <Progress />}
      {value && !value.links.length && (
        <Typography variant="body2">No linked goals.</Typography>
      )}
      {value && value.links.length > 0 && (
        <ul className={classes.list}>
          {value.links.map(goal => (
            <li key={goal.goalId} className={classes.row}>
              <div>
                <Typography variant="body2">
                  <Link to={goalUrl(goal.goalId)}>{goal.title}</Link>
                </Typography>
                <Typography color="textSecondary" variant="caption">
                  {goal.pullNumber ? `PR #${goal.pullNumber}` : goal.path}{' '}
                  <code className={classes.code}>
                    {goal.revision.slice(0, 10)}
                  </code>
                </Typography>
              </div>
              <Typography
                variant="body2"
                color={goal.status === 'changed' ? 'error' : 'textSecondary'}
              >
                {
                  {
                    changed: 'Source revision changed',
                    current: 'Source revision current',
                    unknown: 'Source revision unavailable',
                  }[goal.status]
                }
              </Typography>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
