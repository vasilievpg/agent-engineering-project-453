import { readDocument } from './markdown.ts'

const [file, extra] = process.argv.slice(2)
if (!file || extra !== undefined || file === '--help') {
  console.log('Usage: node docs/tools/outline.ts FILE')
  process.exit(file === '--help' ? 0 : 1)
}
const { headings, lines } = readDocument(file)
console.log(`${file} (${lines.length} lines)`)
if (!headings.length) console.log('No headings found.')
for (const heading of headings) {
  console.log(`${heading.start}-${heading.end}  ${heading.path}`)
}
