import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace, parseTokens, patchTokens, revision } from './workspace.mjs';

const css = '\uFEFF/* Keep this. */\r\n@layer base {\r\n' +
  '  :root { --brand: /* lead */ 224 86% 60% /* trail */; --paper: #123a; --radius: 12px; --alias: var(--brand); }\r\n' +
  '  .dark { --brand: 250 28% 40%; }\r\n}\r\n' +
  ':root { --shadow: rgba(12, 34, 56, .3); --glow: oklch(70% .2 30); }\r\n' +
  '@media (min-width: 400px) { :root { --paper: #fff; } }\r\n';

function fixture(t) {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'xprout-workspace-test-')));
  const project = path.join(temp, 'project');
  const backups = path.join(temp, 'backups');
  const write = (file, content) => {
    const target = path.join(project, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return target;
  };
  const remove = (dir) => {
    assert.equal(path.dirname(dir), fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(dir), /^xprout-workspace-test-/);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  t.after(() => remove(temp));
  write('src/app/globals.css', css);
  write('src/app/(admin)/menus/MenusClient.tsx', 'export default function Dashboard() { return <main>Dashboard</main> }\n');
  write('src/app/(app)/customers/[id]/loading.tsx', 'export default function Loading() { return <main>Loading</main> }\n');
  write('src/components/menu/QuickAddButton.tsx', '\uFEFFimport { cn } from "@/lib/utils";\r\n' +
    'const QuickAddButton = () => <button className={cn("primary")}>Original</button>;\r\n' +
    'const LABEL = "Label"; const settings = { width: 12 };\r\n' +
    'export { QuickAddButton, LABEL, settings as Settings };\r\n');
  write('src/components/dashboard/status-badge.tsx', 'export { Example as StatusBadge } from "./nested/badges";');
  write('src/components/dashboard/nested/badges.tsx', 'export function Example() { return <div/> }\n' +
    'export default function PrimaryBadge() { return <span/> }\n' +
    'export const PlainNumber = 12;\n' +
    'export const Wrapped = React.forwardRef((props, ref) => <div ref={ref} {...props}/>);');
  write('src/components/dashboard/nested/styles.css', '.badge {color: red;}');
  write('src/lib/platform-colors.ts', 'export const PAGE_WIDTH = 816;\n');
  write('src/lib/utils.ts', 'export { cn } from "./shared/class-names";\n');
  write('src/lib/shared/class-names.ts', 'export const cn = (s: string) => s;\n');
  return { temp, project, backups, write, workspace: createWorkspace(project, backups) };
}

test('parses layered base colours and preserves comments, BOM, line endings and scoped overrides', () => {
  assert.deepEqual(parseTokens(css), [
    { name: '--brand', value: '224 86% 60%' },
    { name: '--paper', value: '#123a' },
    { name: '--shadow', value: 'rgba(12, 34, 56, .3)' },
    { name: '--glow', value: 'oklch(70% .2 30)' },
  ]);
  const updated = patchTokens(css, {
    '--brand': '220 80% 50%',
    '--paper': 'hsl(36deg 20% 70%)',
    '--glow': 'rgb(20 30 40 / 80%)',
  });
  assert.equal(updated, css.replace('224 86% 60%', '220 80% 50%')
    .replace('#123a', 'hsl(36deg 20% 70%)').replace('oklch(70% .2 30)', 'rgb(20 30 40 / 80%)'));
});

test('rejects non-colour tokens, malformed colours, injections and incompatible channel changes', () => {
  for (const changes of [null, [], {}, { '--alias': '#abcdef' }, { '--missing': '#abcdef' },
    { '--paper': false }, { '--paper': '#12345' }, { '--paper': 'rgb(255)' }, { '--paper': 'oklch(test)' },
    { '--paper': 'url(/asset)' }, { '--paper': '#123; color:red' }, { '--paper': '#123 !important' },
    { '--paper': '224 86% 60%' }, { '--brand': '#abcdef' }]) {
    assert.throws(() => patchTokens(css, changes), { status: 400 });
  }
});

test('discovers recursive screens, CSS, document tokens and actual component exports', (t) => {
  const { workspace } = fixture(t);
  const catalog = workspace.catalog();
  assert.equal(catalog.name, 'Xprout');
  assert.equal(catalog.tokenFile, 'src/app/globals.css');
  assert(catalog.files.includes('src/components/dashboard/nested/styles.css'));
  assert(catalog.files.includes('src/lib/platform-colors.ts'));
  assert(catalog.screens.some((item) => item.id === 'admin-menus' && item.fixture && item.scenario === 'admin-menus'));
  assert(catalog.screens.some((item) => item.name === 'Customers / Id / Loading' && !item.fixture && item.editable));
  assert.deepEqual(catalog.components.map(({ name, fixture }) => [name, fixture]), [
    ['Example', false],
    ['PrimaryBadge', false],
    ['Wrapped', false],
    ['StatusBadge', false],
    ['QuickAddButton', true],
  ]);
});

test('never exposes API, dedicated server modules, backups or alternate path spellings', (t) => {
  const { workspace, write } = fixture(t);
  for (const [file, contents] of [
    ['.env.local', 'SECRET=example'],
    ['src/app/api/data/page.tsx', 'export default () => <main/>;'],
    ['src/components/api/panel.tsx', 'export default () => <article/>;'],
    ['src/components/server/panel.tsx', 'export default () => <article/>;'],
    ['src/components/panel.server.tsx', 'export default () => <article/>;'],
    ['src/components/owner-only.tsx', 'import "server-only"; export default () => <article/>;'],
    ['src/components/actions.tsx', '"use server"; export default () => <article/>;'],
  ]) {
    write(file, contents);
    assert(!workspace.files().includes(file));
    assert.throws(() => workspace.read(file), { status: 403 });
  }
  for (const file of [
    '../.env.local', 'src/app/../src/app/globals.css', 'src/app//globals.css', 'app\\\\globals.css',
    'src/app/GLOBALS.css', 'src/components/UI/button.tsx', 'src/components/menu/QuickAddButton.tsx:stream',
    'src/components/menu/QuickAddButton.tsx.', 'src/components/CON/card.tsx', null, 'C:/Windows/file.css',
  ]) {
    assert.throws(() => workspace.read(file), { status: 403 });
  }
});

test('excludes linked files, hard links, and a junction under an apparently eligible parent', (t) => {
  const { workspace, temp, project, write } = fixture(t);
  const outside = path.join(temp, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'linked.tsx'), 'export function Linked() { return <main/> }');
  fs.symlinkSync(outside, path.join(project, 'src/components/linked'), 'junction');
  fs.linkSync(path.join(outside, 'linked.tsx'), path.join(project, 'src/components/hard-linked.tsx'));
  assert.throws(() => workspace.read('src/components/linked/linked.tsx'), { status: 403 });
  assert.throws(() => workspace.read('src/components/hard-linked.tsx'), { status: 403 });
  assert(!workspace.files().some((file) => file.includes('linked')));
  const source = workspace.read('src/components/menu/QuickAddButton.tsx');
  const backupLink = path.join(temp, 'backup-link');
  fs.symlinkSync(outside, backupLink, 'junction');
  const linkedBackupWorkspace = createWorkspace(project, path.join(backupLink, 'nested'));
  assert.throws(() => linkedBackupWorkspace.save(source.file, source.revision, () => 'export const QuickAddButton = () => <button/>;'), { status: 403 });
  assert(!fs.existsSync(path.join(outside, 'nested')));
  assert.equal(workspace.read(source.file).content, source.content);
  assert(fs.existsSync(write('src/components/ui/link-check.css', '.x {}')));
});

test('catalog revision follows transitive preview dependencies and ignores unrelated source', (t) => {
  const { workspace, write } = fixture(t);
  const old = workspace.catalog().revision;
  write('src/lib/unrelated.ts', 'export const unrelated = 1');
  assert.equal(workspace.catalog().revision, old);
  write('src/lib/shared/class-names.ts', 'export const cn = (s: string) => s.trim();\n');
  const changed = workspace.catalog().revision;
  assert.notEqual(changed, old);
  write('ui-explorer/preview.tsx', 'export default function Preview() { return <div/>; }');
  assert.notEqual(workspace.catalog().revision, changed);
});

test('save stores the exact previous bytes and restores by revision', (t) => {
  const { workspace, backups, project } = fixture(t);
  const source = workspace.read('src/components/menu/QuickAddButton.tsx');
  const original = fs.readFileSync(path.join(project, source.file));
  const next = workspace.save(source.file, source.revision, (content) => content.replace('Original', 'New'));
  assert.notEqual(next.revision, source.revision);
  assert.equal(next.revision, revision(next.content));
  assert.deepEqual(fs.readFileSync(path.join(backups, source.revision + '.txt')), original);
  assert.deepEqual(fs.readFileSync(path.resolve(project, next.backup)), original);
  assert.equal(workspace.save(source.file, next.revision, () => source.content).revision, source.revision);
  assert.deepEqual(fs.readFileSync(path.join(project, source.file)), original);
});

test('stale source and token revisions leave concurrent edits intact', (t) => {
  const { workspace, write } = fixture(t);
  const source = workspace.read('src/app/globals.css');
  const outsideEdit = css + '/* Another session. */\r\n';
  write(source.file, outsideEdit);
  assert.throws(() => workspace.save(source.file, source.revision, (content) => patchTokens(content, { '--paper': '#123456' })), { status: 409 });
  const current = workspace.read(source.file);
  assert.throws(() => workspace.save(current.file, current.revision, (content) => {
    write(current.file, outsideEdit + '/* Concurrent edit. */\r\n');
    return content.replace('#123a', '#012345');
  }), { status: 409 });
  assert.match(workspace.read(source.file).content, /\/\* Concurrent edit\. \*\//);
});

test('checks CSS, TypeScript and TSX syntax and rejects invalid source before backing it up', (t) => {
  const { workspace, backups } = fixture(t);
  for (const [file, value, status] of [
    ['src/components/menu/QuickAddButton.tsx', 'export function Broken( {', 422],
    ['src/lib/platform-colors.ts', 'export const FIELD = {', 422],
    ['src/app/globals.css', ':root{color:red', 422],
    ['src/app/globals.css', 'a\0b', 400],
    ['src/app/globals.css', '\uD800', 400],
    ['src/app/globals.css', 'x'.repeat(1024 * 1024 + 1), 400],
    ['src/components/menu/QuickAddButton.tsx', 'import "server-only";\nexport const QuickAddButton = () => <button/>;', 403],
  ]) {
    const old = workspace.read(file);
    assert.throws(() => workspace.save(file, old.revision, () => value), { status });
    assert.deepEqual(workspace.read(file), old);
  }
  assert(!fs.existsSync(backups));
});
