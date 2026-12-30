import { useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TableKit } from '@tiptap/extension-table';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from '@material-ui/core';
import FormatBold from '@material-ui/icons/FormatBold';
import FormatItalic from '@material-ui/icons/FormatItalic';
import FormatListBulleted from '@material-ui/icons/FormatListBulleted';
import FormatListNumbered from '@material-ui/icons/FormatListNumbered';
import FormatQuote from '@material-ui/icons/FormatQuote';
import InsertLink from '@material-ui/icons/InsertLink';
import Undo from '@material-ui/icons/Undo';
import Redo from '@material-ui/icons/Redo';
import TableChart from '@material-ui/icons/TableChart';
import Code from '@material-ui/icons/Code';
import { useStyles } from './ui';

const levels = [1, 2, 3, 4, 5, 6] as const;
export function VisualEditor({
  value,
  onChange,
  busy,
}: {
  value: string;
  onChange: (text: string) => void;
  busy: boolean;
}) {
  const classes = useStyles();
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: false },
        underline: false,
      }),
      TableKit,
      Markdown,
    ],
    content: value,
    contentType: 'markdown',
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': 'Document content',
        'aria-multiline': 'true',
      },
    },
    onUpdate: ({ editor: current }) => onChange(current.getMarkdown()),
  });
  useEffect(() => {
    editor?.setEditable(!busy, false);
  }, [editor, busy]);
  if (!editor) return null;
  const chain = () => editor.chain().focus();
  const level = levels.find(l => editor.isActive('heading', { level: l }));
  const controls = [
    {
      name: 'Bold',
      icon: FormatBold,
      mark: 'bold',
      run: () => chain().toggleBold().run(),
    },
    {
      name: 'Italic',
      icon: FormatItalic,
      mark: 'italic',
      run: () => chain().toggleItalic().run(),
    },
    {
      name: 'Bullet list',
      icon: FormatListBulleted,
      mark: 'bulletList',
      run: () => chain().toggleBulletList().run(),
    },
    {
      name: 'Numbered list',
      icon: FormatListNumbered,
      mark: 'orderedList',
      run: () => chain().toggleOrderedList().run(),
    },
    {
      name: 'Quote',
      icon: FormatQuote,
      mark: 'blockquote',
      run: () => chain().toggleBlockquote().run(),
    },
    {
      name: 'Inline code',
      icon: Code,
      mark: 'code',
      run: () => chain().toggleCode().run(),
    },
    {
      name: 'Link',
      icon: InsertLink,
      mark: 'link',
      run: () => {
        setLinkUrl(editor.getAttributes('link').href ?? '');
        setLinkOpen(true);
      },
    },
    {
      name: 'Insert table',
      icon: TableChart,
      disabled: editor.isActive('table'),
      run: () =>
        chain().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(),
    },
    {
      name: 'Undo',
      icon: Undo,
      disabled: !editor.can().undo(),
      run: () => chain().undo().run(),
    },
    {
      name: 'Redo',
      icon: Redo,
      disabled: !editor.can().redo(),
      run: () => chain().redo().run(),
    },
  ];
  return (
    <>
      <div className={classes.tools} role="group" aria-label="Formatting">
        <select
          aria-label="Text style"
          disabled={busy}
          value={level ?? 'paragraph'}
          onChange={event => {
            const next = levels.find(l => String(l) === event.target.value);
            if (next) chain().setHeading({ level: next }).run();
            else chain().setParagraph().run();
          }}
        >
          <option value="paragraph">Paragraph</option>
          {levels.map(l => (
            <option key={l} value={l}>
              Heading {l}
            </option>
          ))}
        </select>
        {controls.map(({ name, icon: Icon, mark, run, disabled }) => (
          <Button
            key={name}
            title={name}
            aria-label={name}
            aria-pressed={mark ? editor.isActive(mark) : undefined}
            disabled={busy || disabled}
            onMouseDown={e => e.preventDefault()}
            onClick={run}
          >
            <Icon fontSize="small" />
          </Button>
        ))}
        {editor.isActive('table') && (
          <>
            <Button disabled={busy} onClick={() => chain().addRowAfter().run()}>
              + Row
            </Button>
            <Button
              disabled={busy}
              onClick={() => chain().addColumnAfter().run()}
            >
              + Column
            </Button>
            <Button disabled={busy} onClick={() => chain().deleteTable().run()}>
              Remove table
            </Button>
          </>
        )}
      </div>
      <EditorContent editor={editor} className={classes.article} />
      <Dialog
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        aria-labelledby="edit-link-title"
      >
        <form
          onSubmit={event => {
            event.preventDefault();
            const href = linkUrl.trim();
            const selection = chain().extendMarkRange('link');
            if (!href) selection.unsetLink().run();
            else if (editor.state.selection.empty && !editor.isActive('link')) {
              selection
                .insertContent({
                  type: 'text',
                  text: href,
                  marks: [{ type: 'link', attrs: { href } }],
                })
                .run();
            } else selection.setLink({ href }).run();
            setLinkOpen(false);
          }}
        >
          <DialogTitle id="edit-link-title">Edit link</DialogTitle>
          <DialogContent>
            <TextField
              id="capy-specs-link-address"
              fullWidth
              label="Link address"
              value={linkUrl}
              helperText="Leave empty to remove the link"
              onChange={event => setLinkUrl(event.target.value)}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setLinkOpen(false)}>Cancel</Button>
            <Button type="submit" color="primary">
              Apply
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}
