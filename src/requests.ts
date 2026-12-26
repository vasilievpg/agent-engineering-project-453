import { posix } from 'node:path';
import * as ts from 'typescript/ast';

function binding(path: string, name: string) {
  return `${path.replace(/\.[cm]?[jt]sx?$/, '')}:${name}`;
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

  record(path: string, node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names = node.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) return;
      const imported = posix.join(posix.dirname(path), node.moduleSpecifier.text);
      for (const item of names.elements) {
        this.definitions.set(binding(path, item.name.text), { binding: binding(imported, (item.propertyName ?? item.name).text) });
      }
    }
    if (ts.isCallExpression(node) && ['fetch', 'window.fetch', 'globalThis.fetch'].includes(node.expression.getText()) && node.arguments[0]) {
      const url = address(path, node.arguments[0]);
      if (url) this.calls.push(url);
    }
    if (!(ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) || !node.name || !ts.isIdentifier(node.name)) return;
    let value = ts.isVariableDeclaration(node) ? node.initializer : node.body;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) value = value.body;
    if (value && ts.isBlock(value)) value = value.statements.find(ts.isReturnStatement)?.expression;
    const url = value && address(path, value);
    if (url) this.definitions.set(binding(path, node.name.text), url);
  }

  omits(route: string, field: string) {
    return this.calls.some(call => {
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
