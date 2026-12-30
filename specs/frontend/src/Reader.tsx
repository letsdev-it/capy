import type { ReactNode } from 'react';
import Markdown from 'markdown-to-jsx';
import { useStyles } from './ui';

export type Navigation = {
  files: string[];
  select: (path: string) => void;
  setDirty: (value: boolean) => void;
};

export function Reader({
  path,
  text,
  navigation,
}: {
  path: string;
  text: string;
  navigation: Navigation;
}) {
  const classes = useStyles();
  function Anchor({ href, children }: { href?: string; children: ReactNode }) {
    if (!href) return <span>{children}</span>;
    if (/^(https?:\/\/|mailto:)/i.test(href))
      return (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    if (href.startsWith('#')) return <a href={href}>{children}</a>;
    let file;
    try {
      const url = new URL(href, new URL(path, 'https://specs.invalid/'));
      if (url.origin === 'https://specs.invalid')
        file = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return <span>{children}</span>;
    }
    const target = file;
    if (!target || !navigation.files.includes(target))
      return <span>{children}</span>;
    return (
      <a
        href={href}
        onClick={e => {
          e.preventDefault();
          navigation.select(target);
        }}
      >
        {children}
      </a>
    );
  }
  return (
    <article className={classes.article}>
      <Markdown
        options={{
          disableParsingRawHTML: true,
          forceBlock: true,
          overrides: {
            a: Anchor,
            img: ({ alt }: { alt: string }) => <span>{alt}</span>,
          },
        }}
      >
        {text}
      </Markdown>
    </article>
  );
}
