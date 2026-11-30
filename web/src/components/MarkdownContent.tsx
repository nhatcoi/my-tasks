import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useI18n } from '../i18n';

function CodeBlock({ language, code }: { language?: string; code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="paseo-md-codeblock">
      <div className="paseo-md-codeblock-head">
        <span className="paseo-md-codeblock-lang">{language || 'code'}</span>
        <button
          type="button"
          className="paseo-md-codeblock-copy"
          onClick={handleCopy}
          aria-label={t('md.copyCodeAria')}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? t('common.copied') : t('common.copy')}</span>
        </button>
      </div>
      <pre className="paseo-code-fence paseo-md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownContent({ content }: { content: string }) {
  const { t } = useI18n();

  const components: Components = {
    a({ href, children, ...props }) {
      const safeHref =
        typeof href === 'string' && /^(https?:|mailto:|#)/i.test(href) ? href : undefined;
      return (
        <a
          {...props}
          href={safeHref}
          target={safeHref && !safeHref.startsWith('#') ? '_blank' : undefined}
          rel={safeHref && !safeHref.startsWith('#') ? 'noopener noreferrer' : undefined}
        >
          {children}
        </a>
      );
    },
    pre({ children }) {
      const child = React.Children.toArray(children)[0];
      if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(child)) {
        const cls = child.props.className || '';
        const langMatch = /language-([a-zA-Z0-9_+-]+)/.exec(cls);
        const raw = String(child.props.children ?? '').replace(/\n$/, '');
        return <CodeBlock language={langMatch?.[1]} code={raw} />;
      }
      return <pre className="paseo-code-fence">{children}</pre>;
    },
    table({ children }) {
      return (
        <div
          className="paseo-md-table-wrap"
          tabIndex={0}
          role="region"
          aria-label={t('md.tableRegionAria')}
        >
          <table className="paseo-md-table">{children}</table>
        </div>
      );
    },
  };

  return (
    <div className="paseo-md">
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </Markdown>
    </div>
  );
}
