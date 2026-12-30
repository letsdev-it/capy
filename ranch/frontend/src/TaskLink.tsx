import { Link } from 'react-router-dom';
import { useCenterStyles } from '@letsdev-it/capy-react';

export function TaskLink({ id, title }: { id: string; title?: string | null }) {
  const c = useCenterStyles();
  const short = id.slice(0, 8);
  const named = !!title && title !== id;
  return (
    <div className={c.task}>
      <Link to={`/capy?tab=tasks&task=${encodeURIComponent(id)}`}>
        {named ? title : short}
      </Link>
      {named && (
        <span
          className={`${c.muted} ${c.mono}`}
          style={{ marginLeft: 8, whiteSpace: 'nowrap' }}
        >
          {short}
        </span>
      )}
    </div>
  );
}
