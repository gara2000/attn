import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// The one place Markdown becomes a page: descriptions, asks, answers and docs all
// go through it. The text is written by agents, so it is untrusted. react-markdown
// builds React elements, never an HTML string: HTML written in the text is not
// parsed (no rehype-raw here, ever) and unsafe link addresses are dropped.
// Markdown.test.tsx proves both.

const components: Components = {
  // Every link leaves the page in a new tab, without a way back to this one.
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // A wide table scrolls by itself instead of widening the page.
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} />
    </div>
  ),
};

const plugins = [remarkGfm];

/** `text` rendered from Markdown (GitHub flavour: tables, task lists, strikethrough). Styled by `.markdown` in index.css. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
