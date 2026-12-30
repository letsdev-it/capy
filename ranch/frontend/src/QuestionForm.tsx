import { useState } from 'react';
import { Button, TextField } from '@material-ui/core';
import { Errors, usePost } from './boardApi';
import type { BoardTask, Question } from './boardTypes';
import { Section, useDetailsStyles } from './detailsUI';

type Answer = { exit: string; label: string; value: boolean | string | number };

/** The answers that are a button each; none when something has to be typed. */
function choices({ answer }: Question): Answer[] {
  if (answer.type === 'boolean') {
    return [
      { exit: 'yes', label: 'Yes', value: true },
      { exit: 'no', label: 'No', value: false },
    ];
  }
  return answer.type === 'choice'
    ? answer.options.map(({ id, label }) => ({ exit: id, label, value: id }))
    : [];
}

function typed({ answer }: Question, text: string): Answer | undefined {
  if (!text.trim()) return undefined;
  const value = answer.type === 'number' ? Number(text) : text.trim();
  return Number.isNaN(value)
    ? undefined
    : { exit: 'done', label: 'Send answer', value };
}

/** A question of the workflow with the form for its kind of answer. */
export function QuestionForm({
  task,
  stepId,
  question,
  reload,
}: {
  task: BoardTask;
  stepId: string;
  question: Question;
  reload: () => void;
}) {
  const c = useDetailsStyles();
  const post = usePost();
  const [text, setText] = useState('');
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const buttons = choices(question);
  const written = typed(question, text);

  const send = async ({ exit, value }: Answer) => {
    if (question.commentRequired.includes(exit) && !comment.trim()) {
      setMissing(true);
      return;
    }
    setBusy(true);
    const r = await post(`/board/tasks/${task.id}/answer`, {
      version: task.version,
      stepId,
      value,
      ...(comment.trim() ? { comment: comment.trim() } : {}),
    });
    setBusy(false);
    setMessages(r.messages);
    if (r.ok || r.stale) reload();
  };
  const needed = buttons
    .filter(b => question.commentRequired.includes(b.exit))
    .map(b => b.label);

  return (
    <Section title="Your answer">
      <div className={c.text}>{question.text}</div>
      {!buttons.length && (
        <TextField
          fullWidth
          variant="outlined"
          size="small"
          id="question-answer"
          label="Answer"
          type={question.answer.type === 'number' ? 'number' : 'text'}
          multiline={question.answer.type === 'text'}
          inputProps={question.answer.type === 'number' ? { step: 'any' } : {}}
          value={text}
          onChange={e => setText(e.target.value)}
          style={{ marginTop: 12 }}
        />
      )}
      {question.comment && (
        <TextField
          fullWidth
          multiline
          variant="outlined"
          size="small"
          id="question-comment"
          label="Comment"
          value={comment}
          error={missing}
          helperText={
            needed.length ? `Needed for: ${needed.join(', ')}` : undefined
          }
          onChange={e => {
            setComment(e.target.value);
            setMissing(false);
          }}
          style={{ marginTop: 12 }}
        />
      )}
      <div className={c.actions}>
        {buttons.map(button => (
          <Button
            key={button.exit}
            variant="outlined"
            color="primary"
            size="small"
            disabled={busy}
            onClick={() => send(button)}
          >
            {button.label}
          </Button>
        ))}
        {!buttons.length && (
          <Button
            variant="contained"
            color="primary"
            size="small"
            disabled={busy || !written}
            onClick={() => written && send(written)}
          >
            Send answer
          </Button>
        )}
      </div>
      <Errors messages={messages} />
    </Section>
  );
}
