import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';
import type { ReadEvidence, ShopEvent } from './evidence.ts';
import { Routes } from './routes.ts';
import { binding, Requests } from './requests.ts';
import type { Report } from './report.ts';

// Parse adjacent citations together. Never fill gaps from the checkout or uncited reads.
function* excerpts(report: Report, evidence: ReadEvidence[]) {
  const refs = new Set(report.facts.flatMap(fact => fact.refs));
  const ranges = evidence.flatMap(item => item.kind === 'source' && refs.has(item.id) ? [item.value] : []);
  for (const [path, parts] of Map.groupBy(ranges, range => range.path)) {
    if (!/^(src|public)\/.*\.[cm]?[jt]sx?$/.test(path)) continue;
    let from = 0;
    let lines: string[] = [];
    for (const part of parts.sort((a, b) => a.from - b.from)) {
      if (part.from > from + lines.length) {
        if (lines.length) yield { path, from, lines };
        from = part.from;
        lines = [];
      }
      lines.push(...part.lines.slice(from + lines.length - part.from));
    }
    if (lines.length) yield { path, from, lines };
  }
}

// Follow the value tested by the failing guard. An unrelated input read in the
// same handler does not make a server failure a caller defect.
function guardedInput(statement: ts.ThrowStatement) {
  const parent = ts.isBlock(statement.parent) ? statement.parent.parent : statement.parent;
  if (!ts.isIfStatement(parent)) return;
  const test = parent.expression;
  if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken) return test.operand;
  if (!ts.isBinaryExpression(test)) return;
  const operator = test.operatorToken.kind;
  if (operator !== ts.SyntaxKind.EqualsEqualsEqualsToken && operator !== ts.SyntaxKind.EqualsEqualsToken) return;
  if (['null', 'undefined'].includes(test.right.getText())) return test.left;
  if (['null', 'undefined'].includes(test.left.getText())) return test.right;
}

function queryField(value: ts.Expression) {
  if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)) {
    const { expression, name } = value.expression;
    const params = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
    if (name.text === 'get' && ts.isIdentifier(params) && /^(search)?params$/i.test(params.text)) {
      const key = value.arguments[0];
      if (key && ts.isStringLiteral(key)) return key.text;
    }
  }
  if (ts.isPropertyAccessExpression(value) && ts.isPropertyAccessExpression(value.expression)
    && value.expression.name.text === 'query') return value.name.text;
}

type Source = Extract<ReadEvidence, { kind: 'source' }>['value'];

function overlaps(file: ts.SourceFile, from: number, node: ts.Node, line?: number) {
  return !line || (from + file.getLineAndCharacterOfPosition(node.getStart()).line <= line &&
    from + file.getLineAndCharacterOfPosition(node.end).line >= line);
}

export function needsCaller({ path, from, lines }: Source, line?: number) {
  using parser = new API();
  using source = parser.createSourceFile(path, lines.join('\n'));
  const variables = new Map<string, ts.Expression>();
  let caller = false;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer) variables.set(node.name.getText(), node.initializer);
    if (ts.isThrowStatement(node) && overlaps(source.sourceFile, from, node, line)) {
      const guard = guardedInput(node);
      const input = guard && ts.isIdentifier(guard) ? variables.get(guard.text) : guard;
      if (input && queryField(input)) caller = true;
    }
    node.forEachChild(visit);
  }
  visit(source.sourceFile);
  return caller;
}

export function diagnosisGap(report: Report, evidence: ReadEvidence[], event: ShopEvent) {
  if (report.decision === 'needs_context') {
    if (!report.questions.some(question => question.trim())) return 'Ask a specific question about the missing evidence.';
    return;
  }
  const frame = event.exception.values.at(-1)?.stacktrace?.frames.findLast(f => f.in_app);
  const filename = frame?.filename?.replaceAll('\\', '/');
  const requests = new Requests();
  const variables = new Map<string, ts.Expression>();
  const properties = new Set<string>();
  const parameters = new Map<string, string>();
  let operation = false;
  let guard: ts.Expression | undefined;
  let receiver: ts.PropertyAccessExpression | undefined;
  const routes = new Routes();
  let handlerPath = '';
  let owner: ts.FunctionDeclaration | undefined;
  using parser = new API();
  using sources = new DisposableStack();
  for (const { path, from, lines } of excerpts(report, evidence)) {
    const handler = !filename || filename === path || filename.endsWith(`/${path}`);
    const file = sources.use(parser.createSourceFile(path, lines.join('\n'))).sourceFile;
    function visit(node: ts.Node) {
      requests.record(path, node);
      if (ts.isPropertySignatureDeclaration(node)) {
        const owner = ts.isTypeLiteralNode(node.parent) ? node.parent.parent : node.parent;
        if (ts.isTypeAliasDeclaration(owner) || ts.isInterfaceDeclaration(owner)) {
          properties.add(`${owner.name.text}.${node.name.getText()}`);
        }
      }
      routes.record(path, node, event.tags.route);
      if (handler) {
        if (ts.isVariableDeclaration(node) && node.initializer) variables.set(node.name.getText(), node.initializer);
        if (ts.isParameterDeclaration(node) && node.type) parameters.set(node.name.getText(), node.type.getText());
        const line = frame?.lineno;
        if (overlaps(file, from, node, line)) {
          if (ts.isThrowStatement(node)) {
            guard = guardedInput(node);
            handlerPath = path;
            for (let parent = node.parent; parent; parent = parent.parent) {
              if (ts.isFunctionDeclaration(parent)) { owner = parent; break; }
            }
          }
          if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) operation = true;
          if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && ts.isPropertyAccessExpression(node.expression.expression)) receiver = node.expression.expression;
        }
      }
      node.forEachChild(visit);
    }
    visit(file);
  }
  if (guard) {
    const input = ts.isIdentifier(guard) ? variables.get(guard.text) : guard;
    if (!input) return 'Cite the input read and the condition that causes the failure.';
    const field = queryField(input);
    const parameter = input.getText().split('.')[0];
    const index = owner?.parameters.findIndex(p => p.name.getText() === parameter) ?? -1;
    const name = owner?.name?.text ?? frame?.function;
    if (field && (!name || !routes.passes(binding(handlerPath, name), index) || !requests.omits(event.tags.route, field))) {
      return 'Trace the missing input. Cite the caller, imports, URL construction and route binding as facts.';
    }
  } else if (!operation) {
    return 'Cite the failing operation and its cause in the application frame, not just the error text.';
  } else if (receiver && ts.isIdentifier(receiver.expression)) {
    const type = parameters.get(receiver.expression.text);
    if ((!type && !variables.has(receiver.expression.text)) || (type && !properties.has(`${type}.${receiver.name.text}`))) {
      return 'Cite the field declaration and the operation that uses it.';
    }
  }
}
