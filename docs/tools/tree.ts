import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const skip = new Set(['.git', 'node_modules', 'build', 'dist', 'coverage', 'var'])

function printTree(dir: string, indent = '') {
  const entries = readdirSync(dir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && !skip.has(entry.name)) {
      console.log(`${indent}${entry.name}/`)
      printTree(path, indent + '  ')
    } else if (entry.isFile()) {
      console.log(`${indent}${entry.name} (${statSync(path).size} bytes)`)
    }
  }
}

const [root = 'docs', extra] = process.argv.slice(2)
if (extra !== undefined || root === '--help') {
  console.log('Usage: node docs/tools/tree.ts [directory]')
  process.exit(extra === undefined ? 0 : 1)
}
try {
  console.log(root.replace(/\/?$/, '/'))
  printTree(root, '  ')
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
