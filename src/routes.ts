import * as ts from 'typescript/ast';
import { binding, imports } from './requests.ts';

// Only a positive comparison in the enclosing branch selects this route.
function matches(test: ts.Expression, route: string, url: string): boolean {
  if (ts.isParenthesizedExpression(test)) return matches(test.expression, route, url);
  if (!ts.isBinaryExpression(test)) return false;
  const { left, right, operatorToken } = test;
  if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return matches(left, route, url) || matches(right, route, url);
  }
  if (operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
  const equals = (path: ts.Expression, literal: ts.Expression) => ts.isStringLiteral(literal) && literal.text === route
    && ts.isPropertyAccessExpression(path) && path.name.text === 'pathname' && path.expression.getText() === url;
  return equals(left, right) || equals(right, left);
}

export class Routes {
  private imports = new Map<string, string>();
  private handlers = new Set<string>();
  private branches = new Map<string, Set<number>>();

  record(path: string, node: ts.Node, route: string) {
    if (ts.isImportDeclaration(node)) {
      for (const [name, target] of imports(path, node)) this.imports.set(name, target);
    }
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text === route) {
      this.handlers.add(binding(path, node.initializer.getText()));
    }
    if (!ts.isCallExpression(node)) return;
    const [first, ...rest] = node.arguments;
    if (first && ts.isStringLiteral(first) && first.text === route) {
      for (const arg of rest) this.handlers.add(binding(path, arg.getText()));
    }
    if (!ts.isIdentifier(node.expression)) return;
    const name = binding(path, node.expression.text);
    node.arguments.forEach((arg, index) => {
      if (!ts.isPropertyAccessExpression(arg) || arg.name.text !== 'searchParams') return;
      for (let child: ts.Node = node; child.parent; child = child.parent) {
        const parent = child.parent;
        if (ts.isIfStatement(parent) && parent.thenStatement === child && matches(parent.expression, route, arg.expression.getText())) {
          const indices = this.branches.get(name) ?? new Set<number>();
          this.branches.set(name, indices.add(index));
        }
      }
    });
  }

  passes(handler: string, index: number) {
    const resolves = (name: string) => (this.imports.get(name) ?? name) === handler;
    return [...this.handlers].some(resolves) || [...this.branches].some(([name, indices]) => resolves(name) && indices.has(index));
  }
}
