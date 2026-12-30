import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import Fullscreen from '@material-ui/icons/Fullscreen';
import FullscreenExit from '@material-ui/icons/FullscreenExit';
import { useStyles } from './ui';

const FrameContext = createContext({ expanded: false, toggle: () => {} });
export function ExpandButton() {
  const { expanded, toggle } = useContext(FrameContext);
  const classes = useStyles();
  const label = expanded ? 'Exit full screen' : 'Full screen';
  return (
    <button
      type="button"
      className={classes.expandButton}
      aria-label={label}
      title={expanded ? 'Exit full screen (Esc)' : label}
      aria-pressed={expanded}
      onMouseDown={event => event.preventDefault()}
      onClick={toggle}
    >
      {expanded ? <FullscreenExit /> : <Fullscreen />}
    </button>
  );
}

// Keep the same editor DOM, selection and undo stack when opening the overlay.
// Dialogs mounted into document.body afterwards (links, conflicts) stay interactive.
export function WorkspaceFrame({ children }: { children: ReactNode }) {
  const classes = useStyles();
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!expanded || !frame) return undefined;
    const doc = frame.ownerDocument;
    const active = doc.activeElement;
    const siblings: Element[] = [];
    const previous = doc.body.style.overflow;
    doc.body.style.overflow = 'hidden';
    for (
      let node: Element | null = frame;
      node && node !== doc.body;
      node = node.parentElement
    ) {
      for (const sibling of Array.from(node.parentElement?.children ?? [])) {
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '');
          siblings.push(sibling);
        }
      }
    }
    if (!frame.contains(active)) frame.focus({ preventScroll: true });
    return () => {
      siblings.forEach(el => el.removeAttribute('inert'));
      doc.body.style.overflow = previous;
      if (
        active instanceof HTMLElement &&
        active.isConnected &&
        !frame.contains(doc.activeElement)
      )
        active.focus({ preventScroll: true });
    };
  }, [expanded]);
  return (
    <FrameContext.Provider
      value={{ expanded, toggle: () => setExpanded(old => !old) }}
    >
      <div
        ref={ref}
        className={expanded ? classes.overlay : undefined}
        role={expanded ? 'dialog' : undefined}
        aria-modal={expanded || undefined}
        aria-label={expanded ? 'Capy Specs' : undefined}
        tabIndex={expanded ? -1 : undefined}
        onKeyDown={event => {
          if (
            expanded &&
            event.key === 'Escape' &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            event.currentTarget.contains(event.target as Node)
          ) {
            event.stopPropagation();
            setExpanded(false);
          }
        }}
      >
        {children}
      </div>
    </FrameContext.Provider>
  );
}
