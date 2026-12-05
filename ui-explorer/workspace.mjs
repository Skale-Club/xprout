import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import ts from 'typescript';
import postcss from 'postcss';
import { componentFixtures, scenarios, tokenFile } from './catalog.mjs';

const maxBytes = 1024 * 1024;
const documentTokens = new Set(['src/lib/platform-colors.ts', 'src/components/menu/menu-ui.ts']);
const screenFile = /\.tsx$/;
const excludedSegment = /^(?:\.|node_modules$|api$|server$|__tests__$|tests?$|__mocks__$|__fixtures__$|secrets?$)/i;
const excludedFile = /(?:^|[.-])(?:test|spec|server|secret)\.[^.]+$/i;

export const revision = (text) => createHash('sha256').update(text).digest('hex');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const number = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?`;
const hue = `${number}(?:deg|grad|rad|turn)?`;
const percent = `${number}%`;
const channel = `${number}%?`;
const alpha = `(?:\\s*/\\s*${channel})?`;
const hslChannels = `${hue}\\s+${percent}\\s+${percent}`;
const hslTriplet = new RegExp(`^${hslChannels}${alpha}$`, 'i');
const fullColor = new RegExp([
  String.raw`#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})`,
  `(?:rgb|rgba)\\(\\s*${channel}\\s+${channel}\\s+${channel}${alpha}\\s*\\)`,
  `(?:rgb|rgba)\\(\\s*${channel}\\s*,\\s*${channel}\\s*,\\s*${channel}(?:\\s*,\\s*${channel})?\\s*\\)`,
  `(?:hsl|hsla)\\(\\s*${hslChannels}${alpha}\\s*\\)`,
  `(?:hsl|hsla)\\(\\s*${hue}\\s*,\\s*${percent}\\s*,\\s*${percent}(?:\\s*,\\s*${channel})?\\s*\\)`,
  `oklch\\(\\s*${channel}\\s+${channel}\\s+${hue}${alpha}\\s*\\)`,
].map((pattern) => `(?:${pattern})`).join('|').replace(/^/, '^(?:') + ')$', 'i');

function colorKind(value) {
  if (typeof value !== 'string' || value.length > 200 || /[\0\r\n]/.test(value)) return null;
  if (hslTriplet.test(value)) return 'hsl-channels';
  if (fullColor.test(value)) return 'color';
  return null;
}

function parseCss(content, file) {
  try {
    return postcss.parse(content, { from: file });
  } catch (error) {
    fail(422, 'CSS syntax error: ' + error.reason);
  }
}

function baseDeclarations(content) {
  const declarations = new Map();
  const stylesheet = parseCss(content, tokenFile);
  stylesheet.walkRules(':root', (rule) => {
    for (let parent = rule.parent; parent.type !== 'root'; parent = parent.parent) {
      if (parent.type !== 'atrule' || parent.name !== 'layer') return;
    }
    for (const node of rule.nodes) {
      if (node.type === 'decl' && /^--[\w-]+$/.test(node.prop)) declarations.set(node.prop, node);
    }
  });
  return [...declarations.values()].filter((decl) => colorKind(decl.value.trim()));
}

export function parseTokens(content) {
  return baseDeclarations(content).map(({ prop, value }) => ({ name: prop, value: value.trim() }));
}

export function patchTokens(content, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) {
    fail(400, 'Choose at least one colour to save.');
  }
  const declarations = new Map(baseDeclarations(content).map((decl) => [decl.prop, decl]));
  const bomOffset = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  const edits = Object.entries(changes).map(([name, value]) => {
    const decl = declarations.get(name);
    if (!decl || typeof value !== 'string' || !colorKind(value.trim())) {
      fail(400, 'Enter a valid colour for a known token.');
    }
    if (colorKind(value.trim()) !== colorKind(decl.value.trim())) {
      fail(400, name + ' must keep its original colour format. Enter HSL channels without hsl() when the token uses bare channels.');
    }
    const raw = decl.raws.value?.raw ?? decl.value;
    const start = bomOffset + decl.source.start.offset + decl.prop.length + decl.raws.between.length;
    const suffix = raw.match(/(?:\s|\/\*[\s\S]*?\*\/)*$/)?.[0] ?? '';
    const oldValue = raw.slice(0, raw.length - suffix.length);
    const comments = oldValue.match(/\/\*[\s\S]*?\*\//g) ?? [];
    return { start, end: start + oldValue.length, value: [value.trim(), ...comments].join(' ') };
  });
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    content = content.slice(0, start) + value + content.slice(end);
  }
  return content;
}

function portablePath(file) {
  return typeof file === 'string' && file.length > 0 && file.length <= 1024 &&
    file.split('/').every((segment) =>
      /^[\w()[\]@.+-]+$/.test(segment) &&
      !segment.endsWith('.') &&
      !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment) &&
      !excludedSegment.test(segment),
    ) && !excludedFile.test(path.posix.basename(file));
}

function editablePath(file) {
  if (!portablePath(file)) return false;
  return file === tokenFile || documentTokens.has(file) ||
    (file.startsWith('src/app/') && screenFile.test(path.posix.basename(file))) ||
    (file.startsWith('src/components/') && /\.(?:tsx|css)$/.test(file));
}

function statOrMissing(file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

function checkedPath(root, file, directory = false) {
  let target = root;
  const segments = file.split('/');
  for (const [index, segment] of segments.entries()) {
    target = path.join(target, segment);
    const info = statOrMissing(target);
    if (!info || info.isSymbolicLink()) return null;
    if (directory || index < segments.length - 1) {
      if (!info.isDirectory()) return null;
    } else if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) {
      return null;
    }
  }
  return fs.realpathSync.native(target) === target ? target : null;
}

function parseTs(file, content) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, kind);
}

function serverModule(source) {
  return source.statements.some((statement) =>
    (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === 'server-only') ||
    (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) &&
      statement.expression.text === 'use server'),
  );
}

function utf8(bytes) {
  const content = bytes.toString('utf8');
  if (content.includes('\0') || !Buffer.from(content).equals(bytes)) return null;
  return content;
}

function sourceRecord(root, file) {
  const target = checkedPath(root, file);
  if (!target) return null;
  const bytes = fs.readFileSync(target);
  const content = bytes.length <= maxBytes && utf8(bytes);
  if (typeof content !== 'string') return null;
  const ast = /\.(?:tsx?|jsx?|mjs)$/.test(file) ? parseTs(file, content) : null;
  if (ast && serverModule(ast)) return null;
  return { target, bytes, content, ast, revision: revision(bytes) };
}

const title = (segment) => segment.replace(/[[\]()]/g, '').split(/[-_]+/)
  .filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

function discoveredScreen(file) {
  const segments = file.split('/').slice(2);
  const role = segments.pop().replace(/\.tsx$/, '');
  const routeName = segments.filter((segment) => !segment.startsWith('(')).map(title).join(' / ');
  const name = role === 'page' ? routeName || 'Home' : [routeName, title(role)].filter(Boolean).join(' / ');
  const group = segments[0] ? title(segments[0]) : 'Root';
  return { id: file, name, group, kind: 'screen', file, editable: true };
}

function localModule(file, request, load) {
  const relative = request.startsWith('.')
    ? path.posix.join(path.posix.dirname(file), request)
    : request.startsWith('@/') ? 'src/' + request.slice(2) : '';
  if (!/^(?:src\/(?:app|components|hooks|lib|types)|ui-explorer)\//.test(relative)) return null;
  const candidates = /\.(?:tsx?|jsx?|mjs|css|json)$/.test(relative)
    ? [relative]
    : ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.css', '.json'].flatMap((ext) => [relative + ext, relative + '/index' + ext]);
  return candidates.find((candidate) => portablePath(candidate) && load(candidate)) ?? null;
}

function unwrap(expression) {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function componentExpression(initializer, localComponents) {
  if (!initializer) return false;
  const expression = unwrap(initializer);
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return true;
  if (ts.isIdentifier(expression)) return localComponents.has(expression.text);
  if (!ts.isCallExpression(expression)) return false;
  const callee = expression.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '';
  return ['memo', 'forwardRef', 'lazy', 'dynamic'].includes(name);
}

function componentExports(file, load, cache, inProgress = new Set()) {
  if (cache.has(file)) return cache.get(file);
  if (inProgress.has(file)) return new Map();
  const source = load(file)?.ast;
  if (!source) return new Map();
  inProgress.add(file);
  const locals = new Set();
  const exports = new Map();
  const modifier = (node, kind) => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((entry) => entry.kind === kind);
  const byName = (name) => /^[A-Z][\w$]*$/.test(name);
  const add = (name, display = name) => {
    if (name === 'default' || byName(name)) exports.set(name, display);
  };

  for (const node of source.statements) {
    if ((!ts.isFunctionDeclaration(node) || !node.body) &&
      (!ts.isClassDeclaration(node) || !node.members.some((member) => member.name?.getText(source) === 'render'))) continue;
    const name = node.name?.text;
    if (name) locals.add(name);
    if (!modifier(node, ts.SyntaxKind.ExportKeyword)) continue;
    if (modifier(node, ts.SyntaxKind.DefaultKeyword)) add('default', name ?? title(path.posix.basename(file, '.tsx')));
    else add(name);
  }
  for (const node of source.statements) {
    if (!ts.isVariableStatement(node)) continue;
    for (const declaration of node.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !componentExpression(declaration.initializer, locals)) continue;
      const name = declaration.name.text;
      locals.add(name);
      if (modifier(node, ts.SyntaxKind.ExportKeyword)) add(name);
    }
  }
  for (const node of source.statements) {
    if (ts.isExportAssignment(node) && !node.isExportEquals && componentExpression(node.expression, locals)) {
      add('default', ts.isIdentifier(node.expression) ? node.expression.text : title(path.posix.basename(file, '.tsx')));
    }
    if (!ts.isExportDeclaration(node) || node.isTypeOnly || !node.exportClause || !ts.isNamedExports(node.exportClause)) continue;
    const modulePath = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? localModule(file, node.moduleSpecifier.text, load)
      : null;
    const upstream = modulePath ? componentExports(modulePath, load, cache, inProgress) : null;
    for (const element of node.exportClause.elements) {
      if (element.isTypeOnly) continue;
      const original = (element.propertyName ?? element.name).text;
      const exported = element.name.text;
      if (node.moduleSpecifier ? upstream?.has(original) : locals.has(original)) {
        add(exported, exported === 'default' ? upstream?.get(original) ?? original : exported);
      }
    }
  }
  inProgress.delete(file);
  cache.set(file, exports);
  return exports;
}

function sourceDependencies(file, record, load) {
  const imports = record.ast
    ? ts.preProcessFile(record.content, true, true).importedFiles.map((item) => item.fileName)
    : [...record.content.matchAll(/@import\s+["']([^"']+)["']/g)].map((match) => match[1]);
  return imports.map((request) => localModule(file, request, load)).filter(Boolean);
}

function writeBackup(backupRoot, record) {
  let parent = backupRoot;
  while (!statOrMissing(parent)) parent = path.dirname(parent);
  if (fs.realpathSync.native(parent) !== parent) fail(403, 'Linked backup directories are outside the workspace.');
  fs.mkdirSync(backupRoot, { recursive: true });
  if (fs.realpathSync.native(backupRoot) !== backupRoot) fail(403, 'Linked backup directories are outside the workspace.');
  const backup = path.join(backupRoot, record.revision + '.txt');
  try {
    fs.writeFileSync(backup, record.bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const info = fs.lstatSync(backup);
    if (!info.isFile() || info.nlink !== 1 || info.size !== record.bytes.length ||
      !fs.readFileSync(backup).equals(record.bytes)) fail(409, 'The previous source could not be verified in the backup.');
  }
  return backup;
}

export function createWorkspace(projectRoot, backupDirectory) {
  const root = fs.realpathSync.native(projectRoot);
  const backupRoot = path.resolve(backupDirectory);

  function locate(file) {
    const record = editablePath(file) && sourceRecord(root, file);
    if (!record) fail(403, 'This file is outside the editable UI inventory.');
    return record;
  }

  function inventory(load) {
    const files = [];
    function walk(dir) {
      const target = checkedPath(root, dir, true);
      if (!target) return;
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const file = dir + '/' + entry.name;
        if (!portablePath(file)) continue;
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile() && editablePath(file) && load(file)) files.push(file);
      }
    }
    walk('src/app');
    walk('src/components');
    for (const file of documentTokens) if (load(file)) files.push(file);
    return files.sort();
  }

  function read(file) {
    const { content, revision } = locate(file);
    return { file, content, revision };
  }

  function catalog() {
    const records = new Map();
    const load = (file) => {
      if (!records.has(file)) records.set(file, sourceRecord(root, file));
      return records.get(file);
    };
    const files = inventory(load);
    const screens=scenarios.filter(s=>files.includes(s.file)).map(s=>({...s,editable:true}));
    const covered=new Set(screens.map(s=>s.file));
    for(const file of files.filter(f=>f.startsWith('src/app/')&&f.endsWith('.tsx')&&!covered.has(f)))screens.push(discoveredScreen(file));
    // Put runnable previews first, matching the original workbench's useful
    // default gallery; source-only route inventory remains searchable below.
    screens.sort((a,b) => Number(!!b.fixture)-Number(!!a.fixture) ||
      (a.fixture ? scenarios.findIndex(s=>s.id===a.id)-scenarios.findIndex(s=>s.id===b.id) : a.name.localeCompare(b.name)));
    const cache = new Map();
    const components = files.filter((file) => file.startsWith('src/components/') && file.endsWith('.tsx')).flatMap((file) =>
      [...componentExports(file, load, cache)].map(([exportName, name]) => ({
        id: file + ':' + exportName,
        name,
        exportName,
        kind: 'component',
        group: file.split('/').slice(2, -1).map(title).join(' / ') || 'Components',
        file,
        fixture: componentFixtures.get(file)?.has(exportName) ?? false,
        editable: true,
      })),
    );
    const revisionFiles = new Set(files);
    const pending = [tokenFile, 'ui-explorer/preview.tsx', 'ui-explorer/catalog.mjs',
      ...screens.filter((screen) => screen.fixture).map(({ file }) => file),
      ...components.filter((component) => component.fixture).map(({ file }) => file)];
    const visited = new Set();
    while (pending.length) {
      const file = pending.pop();
      if (visited.has(file)) continue;
      visited.add(file);
      const record = load(file);
      if (!record) continue;
      revisionFiles.add(file);
      pending.push(...sourceDependencies(file, record, load));
    }
    const sourceRevision = revision(JSON.stringify([...revisionFiles].sort().map((file) => [file, load(file).revision])));
    const colorSource = load(tokenFile);
    return { name: 'Xprout', revision: sourceRevision, screens, components, files, tokenFile,
      tokens: colorSource ? parseTokens(colorSource.content) : [] };
  }

  function save(file, expected, transform) {
    const original = locate(file);
    const conflict = () => fail(409, 'This file changed in another session. Reload the source before saving.');
    if (original.revision !== expected) conflict();
    const content = transform(original.content);
    if (typeof content !== 'string' || Buffer.byteLength(content) > maxBytes ||
      content.includes('\0') || Buffer.from(content).toString('utf8') !== content) {
      fail(400, 'Source must be UTF-8 text under 1 MB.');
    }
    if (file.endsWith('.css')) {
      parseCss(content, file);
    } else {
      const ast = parseTs(file, content);
      if (ast.parseDiagnostics.length) {
        fail(422, 'Syntax error: ' + ts.flattenDiagnosticMessageText(ast.parseDiagnostics[0].messageText, ' '));
      }
      if (serverModule(ast)) fail(403, 'Server-only modules are outside the editable UI inventory.');
    }
    if (locate(file).revision !== expected) conflict();
    const backup = writeBackup(backupRoot, original);
    if (content !== original.content) {
      const temp = path.join(path.dirname(original.target), '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, content, { flag: 'wx', mode: fs.statSync(original.target).mode & 0o777 });
        if (locate(file).revision !== expected) conflict();
        fs.renameSync(temp, original.target);
      } finally {
        if (statOrMissing(temp)) fs.unlinkSync(temp);
      }
    }
    return { file, content, revision: revision(content), backup: path.relative(root, backup).replaceAll('\\', '/') };
  }

  return { read, save, files: () => inventory((file) => sourceRecord(root, file)), catalog };
}
