import { readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const engineRoot = join(repoRoot, "engine");
const appRoot = join(repoRoot, "src");

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") {
      yield* sourceFiles(path);
    } else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name)) {
      yield path;
    }
  }
}

function moduleSpecifier(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return node.argument.literal;
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
      return node.arguments[0];
    }
  }
}

function targetsApplication(file: string, specifier: string) {
  if (specifier.startsWith("@/")) return true;
  if (!specifier.startsWith(".") && !isAbsolute(specifier)) return false;

  const path = resolve(dirname(file), specifier);
  return path === appRoot || path.startsWith(appRoot + sep);
}

it("keeps engine independent of application source imports", () => {
  const files = [...sourceFiles(engineRoot)];
  expect(files.length).toBeGreaterThan(0);
  const violations: string[] = [];

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      const specifier = moduleSpecifier(node);
      if (specifier && ts.isStringLiteralLike(specifier) && targetsApplication(file, specifier.text)) {
        const { line } = source.getLineAndCharacterOfPosition(specifier.getStart(source));
        const path = relative(repoRoot, file).split(sep).join("/");
        violations.push(`${path}:${line + 1} imports ${specifier.text}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }

  expect(violations.sort()).toEqual([]);
});
