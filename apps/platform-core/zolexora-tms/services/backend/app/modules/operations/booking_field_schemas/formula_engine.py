"""Safe AST-based calculation formula parser, validator, and evaluator.

Evaluates expressions without Python eval/exec, supporting arithmetic,
percentage literals (e.g. 2.4%), comparisons, conditional IF(), aggregates
(SUM, AVG, MIN, MAX, COUNT), rounding, and booking datetime/array helpers.
"""
from __future__ import annotations

from dataclasses import dataclass
import datetime
import math
import re
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple, Union


class FormulaError(ValueError):
    """Raised when a calculation formula cannot be parsed or contains a cycle."""


@dataclass(frozen=True)
class Token:
    kind: str  # NUM, STR, BOOL, IDENT, OP, LPAREN, RPAREN, COMMA, EOF
    value: Any
    pos: int


_TOKEN_SPEC = [
    ("WS", r"\s+"),
    ("OP2", r"==|!=|>=|<=|&&|\|\|"),
    ("PCT", r"(?:\d+(?:\.\d+)?|\.\d+)%"),
    ("NUM", r"(?:\d+(?:\.\d+)?|\.\d+)"),
    ("STR", r'"([^"\\]|\\.)*"|\'([^\'\\]|\\.)*\''),
    ("IDENT", r"\{\{[A-Za-z_][A-Za-z0-9_.\[\]]*\}\}|[A-Za-z_][A-Za-z0-9_]*(?:\[\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\])?)*"),
    ("OP1", r"[+\-*/%^<>!]"),
    ("LPAREN", r"\("),
    ("RPAREN", r"\)"),
    ("COMMA", r","),
]
_TOKEN_RE = re.compile("|".join(f"(?P<{name}>{pattern})" for name, pattern in _TOKEN_SPEC))

_WORD_OPS = {"AND": "&&", "OR": "||", "NOT": "!"}
_BOOL_WORDS = {"TRUE": True, "FALSE": False}
_KNOWN_FUNCTIONS = frozenset({
    "SUM", "AVG", "MIN", "MAX", "ABS", "ROUND", "CEIL", "FLOOR",
    "PCT", "PCT_OF", "IF", "AND", "OR", "NOT", "COALESCE",
    "COUNT", "ARRAY_COUNT", "ARRAY_SUM", "HOURS_BETWEEN", "MINUTES_BETWEEN",
})


def tokenize(expr: str) -> List[Token]:
    tokens: List[Token] = []
    pos = 0
    length = len(expr)
    while pos < length:
        match = _TOKEN_RE.match(expr, pos)
        if not match:
            raise FormulaError(f"Unexpected character '{expr[pos]}' at position {pos + 1}")
        kind = match.lastgroup
        raw = match.group()
        start = pos
        pos = match.end()
        if kind == "WS":
            continue
        if kind == "PCT":
            tokens.append(Token("NUM", float(raw[:-1]) / 100.0, start))
        elif kind == "NUM":
            tokens.append(Token("NUM", float(raw), start))
        elif kind == "STR":
            inner = raw[1:-1].replace('\\"', '"').replace("\\'", "'").replace("\\\\", "\\")
            tokens.append(Token("STR", inner, start))
        elif kind == "IDENT":
            ident = raw[2:-2].strip() if raw.startswith("{{") and raw.endswith("}}") else raw
            upper = ident.upper()
            if upper in _BOOL_WORDS and "." not in ident:
                tokens.append(Token("BOOL", _BOOL_WORDS[upper], start))
            elif upper in _WORD_OPS and "." not in ident:
                tokens.append(Token("OP", _WORD_OPS[upper], start))
            else:
                tokens.append(Token("IDENT", ident, start))
        elif kind in ("OP1", "OP2"):
            tokens.append(Token("OP", raw, start))
        else:
            tokens.append(Token(kind or "UNKNOWN", raw, start))
    tokens.append(Token("EOF", None, pos))
    return tokens


# AST node types
@dataclass(frozen=True)
class LiteralNode:
    value: Any


@dataclass(frozen=True)
class VarNode:
    name: str


@dataclass(frozen=True)
class UnaryNode:
    op: str
    operand: Any


@dataclass(frozen=True)
class BinaryNode:
    op: str
    left: Any
    right: Any


@dataclass(frozen=True)
class CallNode:
    func: str
    args: Tuple[Any, ...]


class _Parser:
    def __init__(self, tokens: List[Token]):
        self.tokens = tokens
        self.idx = 0

    def peek(self) -> Token:
        return self.tokens[self.idx]

    def consume(self, kind: Optional[str] = None, value: Optional[str] = None) -> Token:
        tok = self.peek()
        if kind and tok.kind != kind:
            raise FormulaError(f"Expected {kind}, got '{tok.value or tok.kind}' at position {tok.pos + 1}")
        if value is not None and tok.value != value:
            raise FormulaError(f"Expected '{value}', got '{tok.value}' at position {tok.pos + 1}")
        self.idx += 1
        return tok

    def parse(self) -> Any:
        node = self._parse_or()
        if self.peek().kind != "EOF":
            tok = self.peek()
            raise FormulaError(f"Unexpected token '{tok.value}' at position {tok.pos + 1}")
        return node

    def _parse_or(self) -> Any:
        node = self._parse_and()
        while self.peek().kind == "OP" and self.peek().value == "||":
            op = self.consume().value
            node = BinaryNode(op, node, self._parse_and())
        return node

    def _parse_and(self) -> Any:
        node = self._parse_cmp()
        while self.peek().kind == "OP" and self.peek().value == "&&":
            op = self.consume().value
            node = BinaryNode(op, node, self._parse_cmp())
        return node

    def _parse_cmp(self) -> Any:
        node = self._parse_add()
        while self.peek().kind == "OP" and self.peek().value in ("==", "!=", ">", ">=", "<", "<="):
            op = self.consume().value
            node = BinaryNode(op, node, self._parse_add())
        return node

    def _parse_add(self) -> Any:
        node = self._parse_mul()
        while self.peek().kind == "OP" and self.peek().value in ("+", "-"):
            op = self.consume().value
            node = BinaryNode(op, node, self._parse_mul())
        return node

    def _parse_mul(self) -> Any:
        node = self._parse_pow()
        while self.peek().kind == "OP" and self.peek().value in ("*", "/", "%"):
            op = self.consume().value
            node = BinaryNode(op, node, self._parse_pow())
        return node

    def _parse_pow(self) -> Any:
        node = self._parse_unary()
        if self.peek().kind == "OP" and self.peek().value == "^":
            op = self.consume().value
            return BinaryNode(op, node, self._parse_pow())
        return node

    def _parse_unary(self) -> Any:
        tok = self.peek()
        if tok.kind == "OP" and tok.value in ("+", "-", "!"):
            op = self.consume().value
            return UnaryNode(op, self._parse_unary())
        return self._parse_primary()

    def _parse_primary(self) -> Any:
        tok = self.peek()
        if tok.kind in ("NUM", "STR", "BOOL"):
            self.consume()
            return LiteralNode(tok.value)
        if tok.kind == "IDENT":
            ident = self.consume().value
            if self.peek().kind == "LPAREN":
                fn_name = ident.upper()
                if fn_name not in _KNOWN_FUNCTIONS:
                    raise FormulaError(f"Unknown function '{ident}' at position {tok.pos + 1}")
                self.consume("LPAREN")
                args: List[Any] = []
                if self.peek().kind != "RPAREN":
                    args.append(self._parse_or())
                    while self.peek().kind == "COMMA":
                        self.consume("COMMA")
                        args.append(self._parse_or())
                self.consume("RPAREN")
                return CallNode(fn_name, tuple(args))
            return VarNode(ident)
        if tok.kind == "LPAREN":
            self.consume("LPAREN")
            expr = self._parse_or()
            self.consume("RPAREN")
            return expr
        raise FormulaError(f"Unexpected token '{tok.value or tok.kind}' at position {tok.pos + 1}")


def parse_formula(expression: str) -> Any:
    text = (expression or "").strip()
    if not text:
        raise FormulaError("Formula expression cannot be empty")
    return _Parser(tokenize(text)).parse()


def _collect_vars(node: Any, out: Set[str]) -> None:
    if isinstance(node, VarNode):
        out.add(node.name)
    elif isinstance(node, UnaryNode):
        _collect_vars(node.operand, out)
    elif isinstance(node, BinaryNode):
        _collect_vars(node.left, out)
        _collect_vars(node.right, out)
    elif isinstance(node, CallNode):
        for arg in node.args:
            _collect_vars(arg, out)


def validate_formula_expression(expression: str) -> Set[str]:
    """Parse and validate a formula expression, returning referenced field keys/paths."""
    tree = parse_formula(expression)
    refs: Set[str] = set()
    _collect_vars(tree, refs)
    return refs


def _dependency_leaf(ref: str) -> str:
    if ref.startswith("custom_fields."):
        return ref.split(".", 1)[1]
    return ref


def topological_sort_formulas(formulas: Dict[str, str]) -> List[str]:
    """Order calculated fields so dependencies compute first; raises on cycles."""
    deps_map: Dict[str, Set[str]] = {}
    for target_key, expr in formulas.items():
        refs = validate_formula_expression(expr)
        direct = {_dependency_leaf(r) for r in refs}
        if target_key in direct or f"custom_fields.{target_key}" in refs:
            raise FormulaError(f"Column '{target_key}' cannot reference itself in its calculation formula")
        deps_map[target_key] = {d for d in direct if d in formulas}

    state: Dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done
    order: List[str] = []

    def visit(node: str) -> None:
        st = state.get(node, 0)
        if st == 1:
            raise FormulaError(f"Circular calculation dependency involving '{node}'")
        if st == 2:
            return
        state[node] = 1
        for dep in sorted(deps_map.get(node, ())):
            visit(dep)
        state[node] = 2
        order.append(node)

    for key in sorted(formulas):
        visit(key)
    return order


def _to_number(val: Any) -> float:
    if val is None or isinstance(val, bool):
        return 1.0 if val is True else 0.0
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(float(val)) else 0.0
    text = str(val).strip()
    if not text:
        return 0.0
    try:
        num = float(text)
        return num if math.isfinite(num) else 0.0
    except ValueError:
        return 0.0


def _flatten_numbers(values: Iterable[Any]) -> List[float]:
    nums: List[float] = []
    for item in values:
        if isinstance(item, list):
            nums.extend(_flatten_numbers(item))
        elif item is not None and item != "":
            nums.append(_to_number(item))
    return nums


def _parse_iso_datetime(val: Any) -> Optional[datetime.datetime]:
    if isinstance(val, datetime.datetime):
        return val if val.tzinfo else val.replace(tzinfo=datetime.timezone.utc)
    if not val:
        return None
    text = str(val).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        return None


def _resolve_path(ctx: Dict[str, Any], path: str) -> Any:
    if path in ctx:
        return ctx[path]
    if path.startswith("custom_fields."):
        leaf = path.split(".", 1)[1]
        cf = ctx.get("custom_fields")
        if isinstance(cf, dict) and leaf in cf:
            return cf[leaf]
        if leaf in ctx:
            return ctx[leaf]
    parts = path.split(".")
    cur: Any = ctx
    for idx, part in enumerate(parts):
        if cur is None:
            return None
        if part.endswith("[]"):
            arr_key = part[:-2]
            arr = cur.get(arr_key) if isinstance(cur, dict) else None
            if not isinstance(arr, list):
                return []
            rest = ".".join(parts[idx + 1 :])
            if not rest:
                return arr
            return [_resolve_path(item, rest) for item in arr if isinstance(item, dict)]
        if isinstance(cur, dict):
            cur = cur.get(part)
        else:
            return None
    return cur


def _eval_node(node: Any, ctx: Dict[str, Any]) -> Any:
    if isinstance(node, LiteralNode):
        return node.value
    if isinstance(node, VarNode):
        val = _resolve_path(ctx, node.name)
        if val is None and "." not in node.name:
            cf = ctx.get("custom_fields")
            if isinstance(cf, dict) and node.name in cf:
                val = cf[node.name]
        return val
    if isinstance(node, UnaryNode):
        v = _eval_node(node.operand, ctx)
        if node.op == "-":
            return -_to_number(v)
        if node.op == "+":
            return _to_number(v)
        return not bool(v)
    if isinstance(node, BinaryNode):
        if node.op == "&&":
            return bool(_eval_node(node.left, ctx)) and bool(_eval_node(node.right, ctx))
        if node.op == "||":
            return bool(_eval_node(node.left, ctx)) or bool(_eval_node(node.right, ctx))
        lv = _eval_node(node.left, ctx)
        rv = _eval_node(node.right, ctx)
        if node.op == "+":
            return _to_number(lv) + _to_number(rv)
        if node.op == "-":
            return _to_number(lv) - _to_number(rv)
        if node.op == "*":
            return _to_number(lv) * _to_number(rv)
        if node.op == "/":
            denom = _to_number(rv)
            return 0.0 if denom == 0.0 else _to_number(lv) / denom
        if node.op == "%":
            denom = _to_number(rv)
            return 0.0 if denom == 0.0 else _to_number(lv) % denom
        if node.op == "^":
            return _to_number(lv) ** _to_number(rv)
        if node.op in ("==", "!="):
            if isinstance(lv, (int, float)) or isinstance(rv, (int, float)):
                eq = _to_number(lv) == _to_number(rv)
            else:
                eq = str(lv or "").strip().casefold() == str(rv or "").strip().casefold()
            return eq if node.op == "==" else not eq
        ln, rn = _to_number(lv), _to_number(rv)
        if node.op == ">":
            return ln > rn
        if node.op == ">=":
            return ln >= rn
        if node.op == "<":
            return ln < rn
        if node.op == "<=":
            return ln <= rn
    if isinstance(node, CallNode):
        fn = node.func
        if fn == "IF":
            cond = bool(_eval_node(node.args[0], ctx)) if len(node.args) >= 1 else False
            if cond:
                return _eval_node(node.args[1], ctx) if len(node.args) >= 2 else 0.0
            return _eval_node(node.args[2], ctx) if len(node.args) >= 3 else 0.0
        args = [_eval_node(a, ctx) for a in node.args]
        if fn in ("SUM", "ARRAY_SUM"):
            return sum(_flatten_numbers(args))
        if fn == "AVG":
            nums = _flatten_numbers(args)
            return sum(nums) / len(nums) if nums else 0.0
        if fn == "MIN":
            nums = _flatten_numbers(args)
            return min(nums) if nums else 0.0
        if fn == "MAX":
            nums = _flatten_numbers(args)
            return max(nums) if nums else 0.0
        if fn == "ABS":
            return abs(_to_number(args[0] if args else 0.0))
        if fn == "ROUND":
            val = _to_number(args[0] if args else 0.0)
            digits = int(_to_number(args[1])) if len(args) > 1 else 0
            return round(val, max(0, min(6, digits)))
        if fn == "CEIL":
            return float(math.ceil(_to_number(args[0] if args else 0.0)))
        if fn == "FLOOR":
            return float(math.floor(_to_number(args[0] if args else 0.0)))
        if fn == "PCT":
            base = _to_number(args[0] if len(args) >= 1 else 0.0)
            pct = _to_number(args[1] if len(args) >= 2 else 0.0)
            return base * pct / 100.0
        if fn == "PCT_OF":
            part = _to_number(args[0] if len(args) >= 1 else 0.0)
            total = _to_number(args[1] if len(args) >= 2 else 0.0)
            return 0.0 if total == 0.0 else (part * 100.0) / total
        if fn == "AND":
            return all(bool(a) for a in args)
        if fn == "OR":
            return any(bool(a) for a in args)
        if fn == "NOT":
            return not bool(args[0] if args else False)
        if fn == "COALESCE":
            for a in args:
                if a is not None and a != "":
                    return a
            return 0.0
        if fn in ("COUNT", "ARRAY_COUNT"):
            if args and isinstance(args[0], list):
                return float(len(args[0]))
            return float(sum(1 for a in args if a is not None and a != ""))
        if fn in ("HOURS_BETWEEN", "MINUTES_BETWEEN"):
            start_dt = _parse_iso_datetime(args[0] if len(args) >= 1 else None)
            end_dt = _parse_iso_datetime(args[1] if len(args) >= 2 else None)
            if not start_dt or not end_dt:
                return 0.0
            secs = (end_dt - start_dt).total_seconds()
            return round(secs / (3600.0 if fn == "HOURS_BETWEEN" else 60.0), 4)
    return 0.0


def evaluate_formula(
    expression: str,
    context: Dict[str, Any],
    *,
    decimal_places: int = 2,
    return_type: str = "number",
) -> Any:
    tree = parse_formula(expression)
    raw = _eval_node(tree, context)
    if return_type == "text":
        return "" if raw is None else str(raw)
    if return_type == "boolean":
        return bool(raw)
    num = _to_number(raw)
    return round(num, max(0, min(6, decimal_places)))


def evaluate_formula_map(
    specs: Sequence[Tuple[str, str, int, str]],  # (key, expression, decimal_places, field_type)
    booking_data: Dict[str, Any],
) -> Dict[str, Any]:
    """Evaluate calculated fields in dependency order and return {key: computed_value}."""
    if not specs:
        return {}
    expr_by_key = {key: expr for key, expr, _, _ in specs}
    meta_by_key = {key: (dp, ft) for key, _, dp, ft in specs}
    order = topological_sort_formulas(expr_by_key)

    ctx: Dict[str, Any] = dict(booking_data)
    cf_copy = dict(ctx.get("custom_fields") or {}) if isinstance(ctx.get("custom_fields"), dict) else {}
    ctx["custom_fields"] = cf_copy
    for k, v in cf_copy.items():
        ctx.setdefault(k, v)

    results: Dict[str, Any] = {}
    for key in order:
        dp, ft = meta_by_key[key]
        val = evaluate_formula(expr_by_key[key], ctx, decimal_places=dp, return_type=ft)
        results[key] = val
        cf_copy[key] = val
        ctx[key] = val
    return results
