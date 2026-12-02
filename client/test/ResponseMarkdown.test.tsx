import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ResponseMarkdown from '../src/components/ResponseMarkdown'

const render = (content: string) => renderToStaticMarkup(createElement(ResponseMarkdown, { content }))

test('Markdown renderuje nagłówki, listy, tabelę, kod i wzory', () => {
  const html = render([
    '# Wynik', '', '- **Pierwszy**', '- **Drugi**', '',
    '| x | y |', '| - | - |', '| 2 | 4 |', '',
    '~~~ts', 'const literal = "$math$"', '~~~', '',
    'Pole $a^2$.', '', '$$', '\\frac{1}{2}', '$$',
  ].join('\n'))
  for (const fragment of ['<h1>Wynik</h1>', '<ul>', '<strong>Pierwszy</strong>', '<table>',
    '<pre', 'language-ts', '$math$', 'class="katex"', 'class="katex-display"', '<math']) {
    assert(html.includes(fragment), fragment)
  }
})

test('surowy HTML i adres obrazu są usuwane, bezpieczne linki działają', () => {
  const html = render([
    '<iframe src="https://example.test/embedded"></iframe>', '',
    '![Opis obrazu](https://example.test/image.png)', '',
    '[Adres pliku](file:///example)', '[Dokument](https://example.test/document)', '',
    '$\\includegraphics{https://example.test/math-image.png}$',
  ].join('\n'))
  assert.doesNotMatch(html, /<iframe|<img|<script|\ssrc=|href="file:/)
  assert.match(html, /Opis obrazu/)
  assert.match(html, /href="https:\/\/example\.test\/document"/)
  assert.match(html, /rel="noopener noreferrer"/)
})

test('niepoprawny LaTeX i niedomknięty kod zachowują czytelną treść', () => {
  const html = render('Początek. $\\frac{$\n\n~~~text\n<p>Przykład</p>')
  assert.match(html, /Początek/)
  assert.match(html, /katex-error/)
  assert.match(html, /&lt;p&gt;Przykład&lt;\/p&gt;/)
})

test('delimitery LaTeX ze znakiem ukośnika działają poza kodem', () => {
  const html = render('Wzór \\(x^2\\).\n\n\\[\n\\frac{1}{2}\n\\]\n\n`\\(x^2\\)`')
  assert.match(html, /class="katex"/)
  assert.match(html, /class="katex-display"/)
  assert(html.includes('<code>\\(x^2\\)</code>'))
})
