/**
 * Safe AST-based calculation formula parser, validator, and evaluator.
 * Mirrors backend `formula_engine.py` with zero eval/Function calls.
 */

export type FormulaValue = number | string | boolean | null | undefined | FormulaValue[];

export interface FormulaValidationResult {
  valid: boolean;
  error?: string;
  dependencies: string[];
}

interface Token {
  kind: 'NUM' | 'STR' | 'BOOL' | 'IDENT' | 'OP' | 'LPAREN' | 'RPAREN' | 'COMMA' | 'EOF';
  value: string | number | boolean | null;
  pos: number;
}

type AstNode =
  | { type: 'LIT'; value: string | number | boolean }
  | { type: 'VAR'; name: string }
  | { type: 'UNARY'; op: string; operand: AstNode }
  | { type: 'BINARY'; op: string; left: AstNode; right: AstNode }
  | { type: 'CALL'; func: string; args: AstNode[] };

const WORD_OPS: Record<string, string> = { AND: '&&', OR: '||', NOT: '!' };
const BOOL_WORDS: Record<string, boolean> = { TRUE: true, FALSE: false };
const KNOWN_FUNCTIONS = new Set([
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'ABS',
  'ROUND',
  'CEIL',
  'FLOOR',
  'PCT',
  'PCT_OF',
  'IF',
  'AND',
  'OR',
  'NOT',
  'COALESCE',
  'COUNT',
  'ARRAY_COUNT',
  'ARRAY_SUM',
  'HOURS_BETWEEN',
  'MINUTES_BETWEEN',
]);

const TOKEN_RE =
  /(\s+)|(==|!=|>=|<=|&&|\|\|)|((?:\d+(?:\.\d+)?|\.\d+)%)|((?:\d+(?:\.\d+)?|\.\d+))|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\{\{[A-Za-z_][A-Za-z0-9_.\[\]]*\}\}|[A-Za-z_][A-Za-z0-9_]*(?:\[\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\])?)*)|([+\-*/%^<>!])|(\()|(\))|(,)/y;

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < expr.length) {
    TOKEN_RE.lastIndex = pos;
    const match = TOKEN_RE.exec(expr);
    if (!match) {
      throw new Error(`Unexpected character '${expr[pos]}' at position ${pos + 1}`);
    }
    const start = pos;
    pos = TOKEN_RE.lastIndex;
    if (match[1]) continue;
    if (match[2]) tokens.push({ kind: 'OP', value: match[2], pos: start });
    else if (match[3]) tokens.push({ kind: 'NUM', value: parseFloat(match[3].slice(0, -1)) / 100, pos: start });
    else if (match[4]) tokens.push({ kind: 'NUM', value: parseFloat(match[4]), pos: start });
    else if (match[5]) {
      const inner = match[5].slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
      tokens.push({ kind: 'STR', value: inner, pos: start });
    } else if (match[6]) {
      const raw = match[6];
      const ident = raw.startsWith('{{') && raw.endsWith('}}') ? raw.slice(2, -2).trim() : raw;
      const upper = ident.toUpperCase();
      if (!ident.includes('.') && upper in BOOL_WORDS) {
        tokens.push({ kind: 'BOOL', value: BOOL_WORDS[upper], pos: start });
      } else if (!ident.includes('.') && upper in WORD_OPS) {
        tokens.push({ kind: 'OP', value: WORD_OPS[upper], pos: start });
      } else {
        tokens.push({ kind: 'IDENT', value: ident, pos: start });
      }
    } else if (match[7]) tokens.push({ kind: 'OP', value: match[7], pos: start });
    else if (match[8]) tokens.push({ kind: 'LPAREN', value: '(', pos: start });
    else if (match[9]) tokens.push({ kind: 'RPAREN', value: ')', pos: start });
    else if (match[10]) tokens.push({ kind: 'COMMA', value: ',', pos: start });
  }
  tokens.push({ kind: 'EOF', value: null, pos });
  return tokens;
}

class Parser {
  private idx = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.idx];
  }

  private consume(kind?: Token['kind']): Token {
    const tok = this.peek();
    if (kind && tok.kind !== kind) {
      throw new Error(`Expected ${kind}, got '${String(tok.value ?? tok.kind)}' at position ${tok.pos + 1}`);
    }
    this.idx++;
    return tok;
  }

  parse(): AstNode {
    const node = this.parseOr();
    if (this.peek().kind !== 'EOF') {
      const tok = this.peek();
      throw new Error(`Unexpected token '${String(tok.value)}' at position ${tok.pos + 1}`);
    }
    return node;
  }

  private parseOr(): AstNode {
    let node = this.parseAnd();
    while (this.peek().kind === 'OP' && this.peek().value === '||') {
      const op = String(this.consume().value);
      node = { type: 'BINARY', op, left: node, right: this.parseAnd() };
    }
    return node;
  }

  private parseAnd(): AstNode {
    let node = this.parseCmp();
    while (this.peek().kind === 'OP' && this.peek().value === '&&') {
      const op = String(this.consume().value);
      node = { type: 'BINARY', op, left: node, right: this.parseCmp() };
    }
    return node;
  }

  private parseCmp(): AstNode {
    let node = this.parseAdd();
    const ops = new Set(['==', '!=', '>', '>=', '<', '<=']);
    while (this.peek().kind === 'OP' && ops.has(String(this.peek().value))) {
      const op = String(this.consume().value);
      node = { type: 'BINARY', op, left: node, right: this.parseAdd() };
    }
    return node;
  }

  private parseAdd(): AstNode {
    let node = this.parseMul();
    while (this.peek().kind === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = String(this.consume().value);
      node = { type: 'BINARY', op, left: node, right: this.parseMul() };
    }
    return node;
  }

  private parseMul(): AstNode {
    let node = this.parsePow();
    const ops = new Set(['*', '/', '%']);
    while (this.peek().kind === 'OP' && ops.has(String(this.peek().value))) {
      const op = String(this.consume().value);
      node = { type: 'BINARY', op, left: node, right: this.parsePow() };
    }
    return node;
  }

  private parsePow(): AstNode {
    const node = this.parseUnary();
    if (this.peek().kind === 'OP' && this.peek().value === '^') {
      this.consume();
      return { type: 'BINARY', op: '^', left: node, right: this.parsePow() };
    }
    return node;
  }

  private parseUnary(): AstNode {
    const tok = this.peek();
    if (tok.kind === 'OP' && (tok.value === '+' || tok.value === '-' || tok.value === '!')) {
      const op = String(this.consume().value);
      return { type: 'UNARY', op, operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): AstNode {
    const tok = this.peek();
    if (tok.kind === 'NUM' || tok.kind === 'STR' || tok.kind === 'BOOL') {
      this.consume();
      return { type: 'LIT', value: tok.value as string | number | boolean };
    }
    if (tok.kind === 'IDENT') {
      const ident = String(this.consume().value);
      if (this.peek().kind === 'LPAREN') {
        const fnName = ident.toUpperCase();
        if (!KNOWN_FUNCTIONS.has(fnName)) {
          throw new Error(`Unknown function '${ident}' at position ${tok.pos + 1}`);
        }
        this.consume('LPAREN');
        const args: AstNode[] = [];
        if (this.peek().kind !== 'RPAREN') {
          args.push(this.parseOr());
          while (this.peek().kind === 'COMMA') {
            this.consume('COMMA');
            args.push(this.parseOr());
          }
        }
        this.consume('RPAREN');
        return { type: 'CALL', func: fnName, args };
      }
      return { type: 'VAR', name: ident };
    }
    if (tok.kind === 'LPAREN') {
      this.consume('LPAREN');
      const expr = this.parseOr();
      this.consume('RPAREN');
      return expr;
    }
    throw new Error(`Unexpected token '${String(tok.value ?? tok.kind)}' at position ${tok.pos + 1}`);
  }
}

function collectVars(node: AstNode, out: Set<string>): void {
  if (node.type === 'VAR') out.add(node.name);
  else if (node.type === 'UNARY') collectVars(node.operand, out);
  else if (node.type === 'BINARY') {
    collectVars(node.left, out);
    collectVars(node.right, out);
  } else if (node.type === 'CALL') {
    node.args.forEach((arg) => collectVars(arg, out));
  }
}

export function validateFormulaExpression(expression: string): FormulaValidationResult {
  const trimmed = expression.trim();
  if (!trimmed) {
    return { valid: false, error: 'Formula expression cannot be empty.', dependencies: [] };
  }
  try {
    const tree = new Parser(tokenize(trimmed)).parse();
    const deps = new Set<string>();
    collectVars(tree, deps);
    return { valid: true, dependencies: [...deps] };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : 'Invalid formula syntax.', dependencies: [] };
  }
}

function toNumber(val: unknown): number {
  if (val == null || typeof val === 'boolean') return val === true ? 1 : 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const num = Number(String(val).trim());
  return Number.isFinite(num) ? num : 0;
}

function flattenNumbers(values: unknown[]): number[] {
  const out: number[] = [];
  for (const item of values) {
    if (Array.isArray(item)) out.push(...flattenNumbers(item));
    else if (item != null && item !== '') out.push(toNumber(item));
  }
  return out;
}

function resolvePath(ctx: Record<string, unknown>, path: string): unknown {
  if (path in ctx) return ctx[path];
  if (path.startsWith('custom_fields.')) {
    const leaf = path.slice('custom_fields.'.length);
    const cf = ctx.custom_fields;
    if (cf && typeof cf === 'object' && !Array.isArray(cf) && leaf in cf) {
      return (cf as Record<string, unknown>)[leaf];
    }
    if (leaf in ctx) return ctx[leaf];
  }
  const parts = path.split('.');
  let cur: unknown = ctx;
  for (let i = 0; i < parts.length; i++) {
    if (cur == null) return undefined;
    const part = parts[i];
    if (part.endsWith('[]')) {
      const arrKey = part.slice(0, -2);
      const arr = typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>)[arrKey] : undefined;
      if (!Array.isArray(arr)) return [];
      const rest = parts.slice(i + 1).join('.');
      if (!rest) return arr;
      return arr.map((item) =>
        item && typeof item === 'object' ? resolvePath(item as Record<string, unknown>, rest) : undefined
      );
    }
    if (typeof cur === 'object' && !Array.isArray(cur)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function evalNode(node: AstNode, ctx: Record<string, unknown>): unknown {
  if (node.type === 'LIT') return node.value;
  if (node.type === 'VAR') {
    const val = resolvePath(ctx, node.name);
    if (val === undefined && !node.name.includes('.') && ctx.custom_fields && typeof ctx.custom_fields === 'object') {
      return (ctx.custom_fields as Record<string, unknown>)[node.name];
    }
    return val;
  }
  if (node.type === 'UNARY') {
    const v = evalNode(node.operand, ctx);
    if (node.op === '-') return -toNumber(v);
    if (node.op === '+') return toNumber(v);
    return !Boolean(v);
  }
  if (node.type === 'BINARY') {
    if (node.op === '&&') return Boolean(evalNode(node.left, ctx)) && Boolean(evalNode(node.right, ctx));
    if (node.op === '||') return Boolean(evalNode(node.left, ctx)) || Boolean(evalNode(node.right, ctx));
    const lv = evalNode(node.left, ctx);
    const rv = evalNode(node.right, ctx);
    switch (node.op) {
      case '+': return toNumber(lv) + toNumber(rv);
      case '-': return toNumber(lv) - toNumber(rv);
      case '*': return toNumber(lv) * toNumber(rv);
      case '/': {
        const d = toNumber(rv);
        return d === 0 ? 0 : toNumber(lv) / d;
      }
      case '%': {
        const d = toNumber(rv);
        return d === 0 ? 0 : toNumber(lv) % d;
      }
      case '^': return Math.pow(toNumber(lv), toNumber(rv));
      case '==':
      case '!=': {
        const eq =
          typeof lv === 'number' || typeof rv === 'number'
            ? toNumber(lv) === toNumber(rv)
            : String(lv ?? '').trim().toLowerCase() === String(rv ?? '').trim().toLowerCase();
        return node.op === '==' ? eq : !eq;
      }
      case '>': return toNumber(lv) > toNumber(rv);
      case '>=': return toNumber(lv) >= toNumber(rv);
      case '<': return toNumber(lv) < toNumber(rv);
      case '<=': return toNumber(lv) <= toNumber(rv);
      default: return 0;
    }
  }
  if (node.type === 'CALL') {
    if (node.func === 'IF') {
      const cond = node.args[0] ? Boolean(evalNode(node.args[0], ctx)) : false;
      return cond
        ? (node.args[1] ? evalNode(node.args[1], ctx) : 0)
        : (node.args[2] ? evalNode(node.args[2], ctx) : 0);
    }
    const args = node.args.map((a) => evalNode(a, ctx));
    switch (node.func) {
      case 'SUM':
      case 'ARRAY_SUM':
        return flattenNumbers(args).reduce((acc, n) => acc + n, 0);
      case 'AVG': {
        const nums = flattenNumbers(args);
        return nums.length ? nums.reduce((acc, n) => acc + n, 0) / nums.length : 0;
      }
      case 'MIN': {
        const nums = flattenNumbers(args);
        return nums.length ? Math.min(...nums) : 0;
      }
      case 'MAX': {
        const nums = flattenNumbers(args);
        return nums.length ? Math.max(...nums) : 0;
      }
      case 'ABS': return Math.abs(toNumber(args[0]));
      case 'ROUND': {
        const v = toNumber(args[0]);
        const d = args.length > 1 ? Math.max(0, Math.min(6, Math.trunc(toNumber(args[1])))) : 0;
        const factor = Math.pow(10, d);
        return Math.round(v * factor) / factor;
      }
      case 'CEIL': return Math.ceil(toNumber(args[0]));
      case 'FLOOR': return Math.floor(toNumber(args[0]));
      case 'PCT': return (toNumber(args[0]) * toNumber(args[1])) / 100;
      case 'PCT_OF': {
        const total = toNumber(args[1]);
        return total === 0 ? 0 : (toNumber(args[0]) * 100) / total;
      }
      case 'AND': return args.every(Boolean);
      case 'OR': return args.some(Boolean);
      case 'NOT': return !Boolean(args[0]);
      case 'COALESCE': return args.find((a) => a != null && a !== '') ?? 0;
      case 'COUNT':
      case 'ARRAY_COUNT':
        return Array.isArray(args[0]) ? args[0].length : args.filter((a) => a != null && a !== '').length;
      case 'HOURS_BETWEEN':
      case 'MINUTES_BETWEEN': {
        const s = args[0] ? Date.parse(String(args[0])) : NaN;
        const e = args[1] ? Date.parse(String(args[1])) : NaN;
        if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
        const div = node.func === 'HOURS_BETWEEN' ? 3600_000 : 60_000;
        return Math.round(((e - s) / div) * 10000) / 10000;
      }
      default: return 0;
    }
  }
  return 0;
}

export function evaluateFormula(
  expression: string,
  context: Record<string, unknown>,
  decimalPlaces = 2,
  returnType: 'number' | 'text' | 'boolean' = 'number',
): number | string | boolean {
  const tree = new Parser(tokenize(expression.trim())).parse();
  const raw = evalNode(tree, context);
  if (returnType === 'text') return raw == null ? '' : String(raw);
  if (returnType === 'boolean') return Boolean(raw);
  const num = toNumber(raw);
  const factor = Math.pow(10, Math.max(0, Math.min(6, decimalPlaces)));
  return Math.round(num * factor) / factor;
}

export function evaluateFormulaSpecs(
  specs: Array<{ key: string; expression: string; decimalPlaces?: number; returnType?: 'number' | 'text' | 'boolean' }>,
  bookingData: Record<string, unknown>,
): Record<string, number | string | boolean> {
  if (!specs.length) return {};
  const depsByKey = new Map<string, string[]>();
  const specByKey = new Map(specs.map((s) => [s.key, s]));
  for (const s of specs) {
    const res = validateFormulaExpression(s.expression);
    if (!res.valid) continue;
    depsByKey.set(
      s.key,
      res.dependencies
        .map((d) => (d.startsWith('custom_fields.') ? d.slice('custom_fields.'.length) : d))
        .filter((d) => d !== s.key && specByKey.has(d)),
    );
  }
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (k: string, stack = new Set<string>()) => {
    if (visited.has(k) || stack.has(k)) return;
    stack.add(k);
    for (const dep of depsByKey.get(k) ?? []) visit(dep, stack);
    stack.delete(k);
    visited.add(k);
    order.push(k);
  };
  specs.forEach((s) => visit(s.key));

  const ctx: Record<string, unknown> = { ...bookingData };
  const cfCopy = {
    ...(bookingData.custom_fields && typeof bookingData.custom_fields === 'object'
      ? (bookingData.custom_fields as Record<string, unknown>)
      : {}),
  };
  ctx.custom_fields = cfCopy;
  Object.entries(cfCopy).forEach(([k, v]) => {
    if (!(k in ctx)) ctx[k] = v;
  });

  const out: Record<string, number | string | boolean> = {};
  for (const key of order) {
    const spec = specByKey.get(key);
    if (!spec) continue;
    try {
      const val = evaluateFormula(
        spec.expression,
        ctx,
        spec.decimalPlaces ?? 2,
        spec.returnType ?? 'number',
      );
      out[key] = val;
      cfCopy[key] = val;
      ctx[key] = val;
    } catch {
      // Skip invalid expression during live form preview.
    }
  }
  return out;
}
