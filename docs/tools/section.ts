import { readDocument } from './markdown.ts'

const [file, query, extra] = process.argv.slice(2)
if (!file || !query || extra !== undefined || file === '--help') {
  console.log('Usage: node docs/tools/section.ts FILE "Title or Parent > Title"')
  process.exit(file === '--help' ? 0 : 1)
}
const { headings, lines } = readDocument(file)
const matches = headings.filter(h => h.title === query || h.path === query)
if (matches.length !== 1) {
  console.error(matches.length ? 'Ambiguous heading:' : `Heading not found: ${query}`)
  for (const match of matches) console.error(`${match.start}: ${match.path}`)
  process.exit(1)
}
const { start, end } = matches[0]
console.log(lines.slice(start - 1, end).join('\n'))
