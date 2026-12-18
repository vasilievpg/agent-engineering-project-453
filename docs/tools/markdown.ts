import { readFileSync } from 'node:fs'

type Heading = {
  title: string
  path: string
  level: number
  start: number
  end: number
}

export function readDocument(file: string) {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const headings: Heading[] = []
  const parents: Heading[] = []
  let fence = ''

  for (const [index, line] of lines.entries()) {
    if (fence) {
      const close = /^ {0,3}(`+|~+)\s*$/.exec(line)
      if (close?.[1].startsWith(fence)) fence = ''
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      fence = open[1]
      continue
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line)
    if (!heading) continue
    const title = heading[2].replace(/\s+#+\s*$/, '').trim()
    const level = heading[1].length
    // A heading closes its peers and their children, but not its ancestors.
    while (parents.length && parents.at(-1)!.level >= level) {
      parents.pop()!.end = index
    }
    const path = [...parents.map(parent => parent.title), title].join(' > ')
    const current = { title, path, level, start: index + 1, end: lines.length }
    headings.push(current)
    parents.push(current)
  }
  return { lines, headings }
}
