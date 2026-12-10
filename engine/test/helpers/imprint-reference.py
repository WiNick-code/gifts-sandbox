"""Эталон цены нанесения — сам сервис калькулятора (calculator/main.py).

Без FastAPI и pydantic: main.py читается как данные (AST), из него берутся таблица
PRINTING_RULES и три строки формулы из calculate(); они вычисляются на тех же
входах, что и JS-копия (frontend/lib/imprint-rules.js). Ничего не исполняется:
формулу читает вычислитель по дереву разбора, который понимает только числа,
поля запроса, ячейки таблицы правил, четыре действия арифметики, сравнение «меньше»
и выбор по условию — любое другое выражение считается ошибкой.
Запуск — только с -I:
    python3 -I imprint-reference.py <путь к main.py> '<JSON массив входов>'
Ответ в stdout — JSON: {"rules": {...}, "cases": [{price_per_unit, setup_fee, total_price}]}
"""

import ast
import json
import operator
import sys

ARITHMETIC = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def value(node, scope):
    """Значение выражения формулы — только перечисленные виды узлов, остальное — отказ."""
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.Name) and node.id in ("rules", "request", "unit_price", "setup_fee"):
        return scope[node.id]
    # поля запроса: quantity, colors — как их читает формула
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "request":
        return getattr(scope["request"], node.attr)
    # ячейка таблицы правил: rules["base_price"] и т. п. (индекс — строковая константа)
    if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "rules":
        index = node.slice
        if index.__class__.__name__ == "Index":  # так обёртывал Python младше 3.9
            index = index.value
        if isinstance(index, ast.Constant) and isinstance(index.value, str):
            return scope["rules"][index.value]
    if isinstance(node, ast.BinOp) and type(node.op) in ARITHMETIC:
        return ARITHMETIC[type(node.op)](value(node.left, scope), value(node.right, scope))
    if isinstance(node, ast.Compare) and len(node.ops) == 1 and isinstance(node.ops[0], ast.Lt):
        return value(node.left, scope) < value(node.comparators[0], scope)
    if isinstance(node, ast.IfExp):
        return value(node.body if value(node.test, scope) else node.orelse, scope)
    raise SystemExit("В формуле цены выражение, которое эталон не умеет читать: " + ast.dump(node))


def main() -> None:
    source = open(sys.argv[1], encoding="utf-8").read()
    cases = json.loads(sys.argv[2])
    tree = ast.parse(source)

    rules_node = next(
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "PRINTING_RULES"
    )
    rules = ast.literal_eval(rules_node)
    calculate = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "calculate")
    # Только присваивания цены: валидация макета и ответ модели к формуле не относятся
    formula = [
        node
        for node in calculate.body
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) in ("unit_price", "setup_fee", "total_price")
    ]
    if len(formula) != 3:
        raise SystemExit("В calculate() не нашлись три строки формулы: unit_price, setup_fee, total_price")

    # имена локальных переменных формулы → поля ответа CalculationResponse
    fields = {"unit_price": "price_per_unit", "setup_fee": "setup_fee", "total_price": "total_price"}
    out = []
    for case in cases:
        # запрос — объект с полями расчётного запроса, как его разбирает pydantic
        scope = {"rules": rules[case["method"]], "request": type("Request", (), case)()}
        for statement in formula:
            scope[statement.targets[0].id] = value(statement.value, scope)
        out.append({field: scope[name] for name, field in fields.items()})

    json.dump({"rules": rules, "cases": out}, sys.stdout)


if __name__ == "__main__":
    main()
