export function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function exportJSON(filename: string, data: unknown) {
  downloadBlob(filename, JSON.stringify(data, null, 2), 'application/json')
}

export function exportCSV(filename: string, rows: Record<string, unknown>[], reversible = false) {
  if (rows.length === 0) {
    downloadBlob(filename, '', 'text/csv')
    return
  }
  const keys = Object.keys(rows[0])
  const escape = (v: unknown) => {
    const text = v == null ? '' : String(v)
    const needsPrefix = typeof v === 'string' &&
      (/^(?:[\t\r\n]|\s*[=+@-])/.test(text) || (reversible && text.startsWith("'")))
    const safeText = needsPrefix ? `'${text}` : text
    return /[",\r\n]/.test(safeText) ? `"${safeText.replace(/"/g, '""')}"` : safeText
  }
  const lines = [
    [...keys, ...(reversible ? ['csvEscape'] : [])].join(','),
    ...rows.map((row) => [...keys.map((k) => escape(row[k])), ...(reversible ? ['apostrophe-v1'] : [])].join(',')),
  ]
  downloadBlob(filename, lines.join('\n'), 'text/csv')
}
