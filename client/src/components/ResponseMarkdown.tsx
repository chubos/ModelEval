import { memo } from 'react'
import Markdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math-extended'

export default memo(function ResponseMarkdown({ content }: { content: string }) {
  return (
    <div className="response-markdown text-sm leading-relaxed text-arena-text/95">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 200, maxSize: 20 }]]}
        components={{
          a: ({ href, children }) => (
            href && /^https?:\/\//i.test(href)
              ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
              : <span>{children}</span>
          ),
          img: ({ alt }) => alt ? <span>{alt}</span> : null,
          table: ({ children }) => (
            <div className="response-table" role="region" aria-label="Tabela w odpowiedzi modelu" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
          pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
        }}
      >
        {content}
      </Markdown>
    </div>
  )
})
