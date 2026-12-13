import { MiravoError } from "./errors.ts";

/**
 * Safe arithmetic expression language for generators and `$param` coefficient fields.
 *
 * Hand-written tokenizer and recursive-descent parser. Nothing is ever passed to
 * `eval` or `Function`; the only things an expression can do are arithmetic on
 * numbers and named references resolved through an {@link ExpressionResolver}.
 *
 * Grammar (whitespace is optional between tokens):
 *
 *   expr    := term (("+" | "-") term)*
 *   term    := unary (("*" | "/") unary)*
 *   unary   := ("-" | "+") unary | primary
 *   primary := NUMBER | REF | CALL | "(" expr ")"
 *   REF     := "$param." NAME | "$port." NAME | "$prev." NAME | NAME
 *   CALL    := ("min" | "max") "(" expr ("," expr)+ ")" | "clamp" "(" expr "," expr "," expr ")"
 *            | "sqrt" "(" expr ")" | "floor" "(" expr ")" | "pow" "(" expr "," expr ")"
 *   NAME    := [A-Za-z_][A-Za-z0-9_]*
 */

export type ExpressionNode =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "member"; readonly name: string }
  | { readonly kind: "previous"; readonly name: string }
  | { readonly kind: "param"; readonly name: string }
  | { readonly kind: "port"; readonly name: string }
  | { readonly kind: "unary"; readonly op: "-" | "+"; readonly operand: ExpressionNode }
  | {
      readonly kind: "binary";
      readonly op: "+" | "-" | "*" | "/";
      readonly left: ExpressionNode;
      readonly right: ExpressionNode;
    }
  | {
      readonly kind: "call";
      readonly fn: ExpressionFunction;
      readonly args: readonly ExpressionNode[];
    };

export type ExpressionFunction = "min" | "max" | "clamp" | "sqrt" | "floor" | "pow";

/** Looks up each kind of reference as a number. Implementations throw on missing values. */
export interface ExpressionResolver {
  member(name: string): number;
  previous(name: string): number;
  param(name: string): number;
  port(name: string): number;
}

export interface ExpressionRefs {
  readonly members: ReadonlySet<string>;
  readonly previousMembers: ReadonlySet<string>;
  readonly params: ReadonlySet<string>;
  readonly ports: ReadonlySet<string>;
}

/** Thrown by {@link parseExpression} on malformed input. Includes the 1-based column. */
export class ExpressionSyntaxError extends MiravoError {
  readonly column: number;

  constructor(source: string, column: number, message: string, fix: string) {
    super(`Invalid expression "${source}" at column ${column}: ${message}`, fix);
    this.name = "ExpressionSyntaxError";
    this.column = column;
  }
}

const FUNCTION_ARITY: Readonly<
  Record<ExpressionFunction, { readonly min: number; readonly max: number; readonly usage: string }>
> = {
  min: {
    min: 2,
    max: Number.POSITIVE_INFINITY,
    usage: "min(a, b, ...) takes at least 2 arguments",
  },
  max: {
    min: 2,
    max: Number.POSITIVE_INFINITY,
    usage: "max(a, b, ...) takes at least 2 arguments",
  },
  clamp: { min: 3, max: 3, usage: "clamp(x, lo, hi) takes exactly 3 arguments" },
  sqrt: { min: 1, max: 1, usage: "sqrt(x) takes exactly 1 argument" },
  floor: { min: 1, max: 1, usage: "floor(x) takes exactly 1 argument" },
  pow: { min: 2, max: 2, usage: "pow(base, exponent) takes exactly 2 arguments" },
};

const REFERENCE_PREFIXES = ["param", "port", "prev"] as const;

type Token =
  | { readonly type: "number"; readonly value: number; readonly column: number }
  | { readonly type: "ident"; readonly value: string; readonly column: number }
  | {
      readonly type: "ref";
      readonly prefix: string;
      readonly value: string;
      readonly column: number;
    }
  | { readonly type: "punct"; readonly value: string; readonly column: number }
  | { readonly type: "end"; readonly column: number };

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;
const PUNCTUATION = new Set(["+", "-", "*", "/", "(", ")", ","]);

function isFunctionName(name: string): name is ExpressionFunction {
  return Object.hasOwn(FUNCTION_ARITY, name);
}

function readWhile(source: string, start: number, test: RegExp): number {
  let end = start;
  while (end < source.length && test.test(source.charAt(end))) end++;
  return end;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const column = i + 1;
    if (/\s/.test(ch)) {
      i++;
    } else if (DIGIT.test(ch) || (ch === "." && DIGIT.test(source.charAt(i + 1)))) {
      let end = readWhile(source, i, DIGIT);
      if (source.charAt(end) === ".") end = readWhile(source, end + 1, DIGIT);
      tokens.push({ type: "number", value: Number(source.slice(i, end)), column });
      i = end;
    } else if (IDENT_START.test(ch)) {
      const end = readWhile(source, i, IDENT_PART);
      tokens.push({ type: "ident", value: source.slice(i, end), column });
      i = end;
    } else if (ch === "$") {
      const prefixEnd = readWhile(source, i + 1, IDENT_PART);
      const prefix = source.slice(i + 1, prefixEnd);
      if (!(REFERENCE_PREFIXES as readonly string[]).includes(prefix)) {
        throw new ExpressionSyntaxError(
          source,
          column,
          `unknown reference prefix "$${prefix}".`,
          "Use $param.NAME, $port.NAME or $prev.NAME, or a bare member name for the current tick.",
        );
      }
      const nameStart = prefixEnd + 1;
      if (source.charAt(prefixEnd) !== "." || !IDENT_START.test(source.charAt(nameStart))) {
        throw new ExpressionSyntaxError(
          source,
          column,
          `"$${prefix}" must be followed by ".NAME".`,
          `Write $${prefix}.NAME with a name of letters, digits and underscores, e.g. $${prefix}.rated_rpm.`,
        );
      }
      const nameEnd = readWhile(source, nameStart, IDENT_PART);
      tokens.push({ type: "ref", prefix, value: source.slice(nameStart, nameEnd), column });
      i = nameEnd;
    } else if (PUNCTUATION.has(ch)) {
      tokens.push({ type: "punct", value: ch, column });
      i++;
    } else {
      throw new ExpressionSyntaxError(
        source,
        column,
        `unexpected character "${ch}".`,
        "Use only numbers, + - * /, parentheses, min/max/clamp/sqrt/floor/pow, and references ($param.X, $port.X, $prev.X, or a member name).",
      );
    }
  }
  tokens.push({ type: "end", column: source.length + 1 });
  return tokens;
}

class Parser {
  private pos = 0;
  private readonly source: string;
  private readonly tokens: readonly Token[];

  constructor(source: string, tokens: readonly Token[]) {
    this.source = source;
    this.tokens = tokens;
  }

  parse(): ExpressionNode {
    const node = this.parseExpr();
    const next = this.peek();
    if (next.type !== "end") {
      throw this.error(
        next,
        `unexpected ${describe(next)} after a complete expression.`,
        "Remove the trailing input, or join the parts with an operator (+ - * /).",
      );
    }
    return node;
  }

  private peek(): Token {
    return this.tokens[this.pos] as Token;
  }

  private next(): Token {
    const token = this.peek();
    if (token.type !== "end") this.pos++;
    return token;
  }

  private isPunct(value: string): boolean {
    const token = this.peek();
    return token.type === "punct" && token.value === value;
  }

  private error(token: Token, message: string, fix: string): ExpressionSyntaxError {
    return new ExpressionSyntaxError(this.source, token.column, message, fix);
  }

  private expect(value: string, fix: string): void {
    const token = this.peek();
    if (token.type === "punct" && token.value === value) {
      this.pos++;
      return;
    }
    throw this.error(token, `expected "${value}" but found ${describe(token)}.`, fix);
  }

  private parseExpr(): ExpressionNode {
    let left = this.parseTerm();
    while (this.isPunct("+") || this.isPunct("-")) {
      const op = (this.next() as { value: "+" | "-" }).value;
      left = { kind: "binary", op, left, right: this.parseTerm() };
    }
    return left;
  }

  private parseTerm(): ExpressionNode {
    let left = this.parseUnary();
    while (this.isPunct("*") || this.isPunct("/")) {
      const op = (this.next() as { value: "*" | "/" }).value;
      left = { kind: "binary", op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExpressionNode {
    if (this.isPunct("-") || this.isPunct("+")) {
      const op = (this.next() as { value: "-" | "+" }).value;
      return { kind: "unary", op, operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionNode {
    const token = this.next();
    switch (token.type) {
      case "number":
        return { kind: "number", value: token.value };
      case "ref":
        return this.referenceNode(token.prefix, token.value);
      case "ident":
        return this.isPunct("(") ? this.parseCall(token) : { kind: "member", name: token.value };
      case "punct":
        if (token.value === "(") {
          const inner = this.parseExpr();
          this.expect(")", "Add the missing closing parenthesis.");
          return inner;
        }
        throw this.error(
          token,
          `unexpected "${token.value}" where a value was expected.`,
          "Put a number, a reference, a function call or a parenthesized expression here.",
        );
      case "end":
        throw this.error(
          token,
          "expression ended where a value was expected.",
          "Complete the expression, e.g. remove the trailing operator.",
        );
      default: {
        const _exhaustive: never = token;
        return _exhaustive;
      }
    }
  }

  private referenceNode(prefix: string, name: string): ExpressionNode {
    switch (prefix) {
      case "param":
        return { kind: "param", name };
      case "port":
        return { kind: "port", name };
      default:
        return { kind: "previous", name };
    }
  }

  private parseCall(nameToken: Token & { type: "ident" }): ExpressionNode {
    const name = nameToken.value;
    if (!isFunctionName(name)) {
      throw this.error(
        nameToken,
        `unknown function "${name}".`,
        `Supported functions: ${Object.keys(FUNCTION_ARITY).join(", ")}. A member name cannot be followed by "(".`,
      );
    }
    this.next();
    const args: ExpressionNode[] = [this.parseExpr()];
    while (this.isPunct(",")) {
      this.next();
      args.push(this.parseExpr());
    }
    this.expect(")", `Close the ${name}(...) call with ")" and separate arguments with ",".`);
    const arity = FUNCTION_ARITY[name];
    if (args.length < arity.min || args.length > arity.max) {
      throw this.error(
        nameToken,
        `${name}() called with ${args.length} argument${args.length === 1 ? "" : "s"}.`,
        `${arity.usage}.`,
      );
    }
    return { kind: "call", fn: name, args };
  }
}

function describe(token: Token): string {
  switch (token.type) {
    case "number":
      return `number ${token.value}`;
    case "ident":
      return `name "${token.value}"`;
    case "ref":
      return `reference "$${token.prefix}.${token.value}"`;
    case "punct":
      return `"${token.value}"`;
    case "end":
      return "end of expression";
    default: {
      const _exhaustive: never = token;
      return String(_exhaustive);
    }
  }
}

/**
 * Parse an expression string into an AST.
 * @throws ExpressionSyntaxError with the column and an actionable fix on bad syntax.
 */
export function parseExpression(source: string): ExpressionNode {
  return new Parser(source, tokenize(source)).parse();
}

/** Evaluate a parsed expression. References are resolved through `resolver`. */
export function evaluateExpression(node: ExpressionNode, resolver: ExpressionResolver): number {
  switch (node.kind) {
    case "number":
      return node.value;
    case "member":
      return resolver.member(node.name);
    case "previous":
      return resolver.previous(node.name);
    case "param":
      return resolver.param(node.name);
    case "port":
      return resolver.port(node.name);
    case "unary": {
      const value = evaluateExpression(node.operand, resolver);
      return node.op === "-" ? -value : value;
    }
    case "binary": {
      const left = evaluateExpression(node.left, resolver);
      const right = evaluateExpression(node.right, resolver);
      const op = node.op;
      switch (op) {
        case "+":
          return left + right;
        case "-":
          return left - right;
        case "*":
          return left * right;
        case "/":
          return left / right;
        default: {
          const _exhaustive: never = op;
          return _exhaustive;
        }
      }
    }
    case "call": {
      const args = node.args.map((arg) => evaluateExpression(arg, resolver));
      const fn = node.fn;
      switch (fn) {
        case "min":
          return Math.min(...args);
        case "max":
          return Math.max(...args);
        case "clamp":
          return Math.min(Math.max(args[0] ?? 0, args[1] ?? 0), args[2] ?? 0);
        case "sqrt":
          return Math.sqrt(args[0] ?? 0);
        case "floor":
          return Math.floor(args[0] ?? 0);
        case "pow":
          return (args[0] ?? 0) ** (args[1] ?? 0);
        default: {
          const _exhaustive: never = fn;
          return _exhaustive;
        }
      }
    }
    default: {
      const _exhaustive: never = node;
      return _exhaustive;
    }
  }
}

/** Collect every distinct reference an expression reads, grouped by kind. */
export function collectExpressionRefs(node: ExpressionNode): ExpressionRefs {
  const members = new Set<string>();
  const previousMembers = new Set<string>();
  const params = new Set<string>();
  const ports = new Set<string>();

  const visit = (current: ExpressionNode): void => {
    switch (current.kind) {
      case "number":
        return;
      case "member":
        members.add(current.name);
        return;
      case "previous":
        previousMembers.add(current.name);
        return;
      case "param":
        params.add(current.name);
        return;
      case "port":
        ports.add(current.name);
        return;
      case "unary":
        visit(current.operand);
        return;
      case "binary":
        visit(current.left);
        visit(current.right);
        return;
      case "call":
        for (const arg of current.args) visit(arg);
        return;
      default: {
        const _exhaustive: never = current;
        void _exhaustive;
      }
    }
  };
  visit(node);
  return { members, previousMembers, params, ports };
}
