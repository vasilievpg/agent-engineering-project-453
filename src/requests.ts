import { posix } from 'node:path';
import * as ts from 'typescript/ast';

export function binding(path: string, name: string) {
  return `${path.replace(/\.[cm]?[jt]sx?$/, '')}:${name}`;
}

export function* imports(path: string, node: ts.ImportDeclaration) {
  const names = node.importClause?.namedBindings;
  if (!names || !ts.isNamedImports(names) || !ts.isStringLiteral(node.moduleSpecifier)) return;
  if (!node.moduleSpecifier.text.startsWith('.')) return;
  const imported = posix.join(posix.dirname(path), node.moduleSpecifier.text);
  for (const item of names.elements) {
    yield [binding(path, item.name.text), binding(imported, (item.propertyName ?? item.name).text)] as const;
  }
}

type Address = { literal: string } | { binding: string };

function address(path: string, node: ts.Node): Address | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { literal: node.text };
  if (ts.isTemplateExpression(node)) {
    // Preserve all parameter names. A dynamic path or key does not identify a request.
    let literal = node.head.text;
    for (const span of node.templateSpans) {
      if (!/[?&][^?&#=]+=[^&#]*$/.test(literal)) return;
      literal += `value${span.literal.text}`;
    }
    return { literal };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = address(path, node.left);
    if (!left || !('literal' in left)) return;
    if (ts.isStringLiteral(node.right)) return { literal: left.literal + node.right.text };
    if (left.literal.endsWith('=')) return left;
    return;
  }
  if (ts.isCallExpression(node)) node = node.expression;
  if (ts.isIdentifier(node)) return { binding: binding(path, node.text) };
}

// Follow the argument of a request, not every URL found in the cited files.
export class Requests {
  private definitions = new Map<string, Address>();
  private calls: Address[] = [];
  private wrappers = new Map<string, number>();
  private arguments = new Map<string, (Address | undefined)[][]>();

  // A wrapper only forwards the parameter actually passed to fetch.
  private recordFetch(path: string, call: ts.CallExpression, target: ts.Expression) {
    let owner = call.parent;
    while (owner && !ts.isFunctionLikeDeclaration(owner)) owner = owner.parent;
    if (owner && ts.isFunctionLikeDeclaration(owner) && ts.isIdentifier(target)) {
      const index = owner.parameters.findIndex(p => p.name.getText() === target.text);
      if (index >= 0) {
        const name = ts.isVariableDeclaration(owner.parent) ? owner.parent.name : ts.isFunctionDeclaration(owner) ? owner.name : undefined;
        if (name && ts.isIdentifier(name)) this.wrappers.set(binding(path, name.text), index);
        return;
      }
    }
    const url = address(path, target);
    if (url) this.calls.push(url);
  }

  record(path: string, node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      for (const [name, target] of imports(path, node)) this.definitions.set(name, { binding: target });
    }
    if (ts.isCallExpression(node) && ['fetch', 'window.fetch', 'globalThis.fetch'].includes(node.expression.getText()) && node.arguments[0]) {
      this.recordFetch(path, node, node.arguments[0]);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = binding(path, node.expression.text);
      const calls = this.arguments.get(name) ?? [];
      calls.push(node.arguments.map(arg => address(path, arg)));
      this.arguments.set(name, calls);
    }
    if (!(ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) || !node.name || !ts.isIdentifier(node.name)) return;
    let value = ts.isVariableDeclaration(node) ? node.initializer : node.body;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) value = value.body;
    if (value && ts.isBlock(value)) value = value.statements.find(ts.isReturnStatement)?.expression;
    const url = value && address(path, value);
    if (url) this.definitions.set(binding(path, node.name.text), url);
  }

  private *targets() {
    yield* this.calls;
    for (const [name, index] of this.wrappers) {
      for (const args of this.arguments.get(name) ?? []) {
        const url = args[index];
        if (url) yield url;
      }
    }
  }

  omits(route: string, field: string) {
    return [...this.targets()].some(call => {
      let url: Address | undefined = call;
      const seen = new Set<string>();
      while (url && 'binding' in url && !seen.has(url.binding)) {
        seen.add(url.binding);
        url = this.definitions.get(url.binding);
      }
      if (!url || !('literal' in url)) return false;
      const target = URL.parse(url.literal, 'https://shop.invalid');
      return target?.origin === 'https://shop.invalid' && target.pathname === route && !target.searchParams.has(field);
    });
  }
}
