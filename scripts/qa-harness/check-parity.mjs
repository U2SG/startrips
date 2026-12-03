import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { VIEWPORTS } from "./index.mjs";

const [base, head] = process.argv.slice(2);
if (!base) throw new Error("Usage: node scripts/qa-harness/check-parity.mjs BASE [HEAD]");

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const files = git("diff", "--name-only", base, ...(head ? [head] : []), "--", "scripts")
  .trim().split("\n").filter((file) => /^scripts\/qa-[^/]+\.mjs$/.test(file));

const checkCall = /^(?:assert|check|expect|fail|record|require)(?:[A-Z]\w*)?$/;
const resultArray = /^(?:\w*(?:checks|results|reports|failures|evidence))$/i;
const identity = /^(?:name|id|label|check|checkId|checkName|testId|testName|suite|scenario|mode)$/;
const outcomes = /^(?:failed|passed|ok)$/;

function extract(file, code) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (source.parseDiagnostics.length) throw new Error(`Could not parse ${file}`);
  const printer = ts.createPrinter({ removeComments: true });
  const print = (node) => printer.printNode(ts.EmitHint.Unspecified, node, source);
  const checks = [];
  const bindings = [];
  const guards = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const direct = ts.isIdentifier(callee) && checkCall.test(callee.text);
      const method = ts.isPropertyAccessExpression(callee)
        && ((callee.name.text === "push" && resultArray.test(callee.expression.getText(source)))
          || /^assert(?:\.\w+)?$/.test(callee.expression.getText(source)));
      if (direct || method) checks.push(print(node));
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const key = node.name.text;
      if (identity.test(key)) bindings.push(print(node));
      if (outcomes.test(key) && ts.isPropertyAssignment(node)) guards.push(print(node));
    }
    if (ts.isVariableDeclaration(node) && node.initializer && identity.test(node.name.getText(source))) {
      bindings.push(print(node));
    }
    if (ts.isIfStatement(node)) guards.push(print(node.expression));
    if (ts.isThrowStatement(node) && !ts.isIdentifier(node.expression)) guards.push(print(node.expression));
    ts.forEachChild(node, visit);
  }
  visit(source);
  const viewportImport = source.statements.find((node) => ts.isImportDeclaration(node)
    && node.moduleSpecifier.text === "./qa-harness/index.mjs"
    && node.importClause.namedBindings.elements.some((element) =>
      (element.propertyName ?? element.name).text === "VIEWPORTS"));
  if (viewportImport) {
    const count = code.includes("sharedViewports.slice(0, 2)") ? 2 : VIEWPORTS.length;
    for (const { name } of VIEWPORTS.slice(0, count)) bindings.push(`name: ${JSON.stringify(name)}`);
  }
  bindings.sort();
  // Keep expressions for generated IDs (e.g. `case-${viewport.label}`) and
  // their source bindings, so a dynamic name can't silently become a new ID.
  return { checks, bindings, guards };
}

if (!files.length) throw new Error("No changed QA lanes found");
for (const file of files) {
  const before = extract(file, git("show", `${base}:${file}`));
  const after = extract(file, head ? git("show", `${head}:${file}`) : readFileSync(file, "utf8"));
  let matches = true;
  for (const family of Object.keys(before)) {
    const mismatch = before[family].findIndex((entry, index) => entry !== after[family][index]);
    if (mismatch === -1 && before[family].length === after[family].length) continue;
    const index = mismatch === -1 ? before[family].length : mismatch;
    console.error(`${file} ${family} #${index + 1}\n- ${before[family][index]}\n+ ${after[family][index]}`);
    matches = false;
    process.exitCode = 1;
  }
  if (matches) {
    const hash = createHash("sha256").update(JSON.stringify(after)).digest("hex").slice(0, 12);
    console.log(`${file.split("/").at(-1)}  ${after.checks.length} check calls  ${after.bindings.length} ID bindings  ${after.guards.length} guards  ${hash}  MATCH`);
  }
}
