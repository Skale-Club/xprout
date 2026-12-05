import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import tailwind from '@tailwindcss/postcss';

export const workbenchRoot=fileURLToPath(new URL('..',import.meta.url));
export const projectRoot=fs.realpathSync(process.env.UI_EXPLORER_PROJECT_ROOT||workbenchRoot);
export const localRoot=path.join(workbenchRoot,'.local/ui-explorer');
const adapter=path.join(workbenchRoot,'ui-explorer/next-adapters.tsx').replaceAll('\\','/');
const disabled="async (...args)=>{window.__UI_EXPLORER_BLOCKED_ACTIONS__=(window.__UI_EXPLORER_BLOCKED_ACTIONS__||0)+1;return {error:'This action is disabled in UI Explorer. Changes here are fictional.'}}";

// Only development entries use these adapters. The ordinary Next.js application,
// its configuration and its server actions are never started by this tool.
export function isolationPlugin(){return {
 name:'xprout-explorer-isolation',enforce:'pre',
 resolveId(id,importer){
  const next={'next/link':'Link','next/image':'Image','next/navigation':'navigation','next/dynamic':'Dynamic'};
  if(next[id])return '\0xprout-next:'+next[id];
  if(id==='server-only')return '\0xprout-server-only';
  let resolved=id.startsWith('@/')?path.join(projectRoot,'src',id.slice(2)):id.startsWith('.')&&importer?path.resolve(path.dirname(importer),id):id;
  resolved=resolved.replaceAll('\\','/');
  const normalized=projectRoot.replaceAll('\\','/')+'/src/lib/';
  if(resolved.startsWith(normalized)&&/\/(actions|queries)\//.test(resolved)){
   const file=['','.ts','.tsx','/index.ts'].map(s=>resolved+s).find(f=>fs.existsSync(f)&&fs.statSync(f).isFile());
   if(file)return '\0xprout-disabled:'+file;
  }
 },
 load(id){
  if(id==='\0xprout-server-only')throw Error('A server-only module cannot run inside UI Explorer. Add an explicit presentational fixture.');
  if(id==='\0xprout-next:navigation')return `export {usePathname,useSearchParams,useRouter,redirect,notFound} from ${JSON.stringify(adapter)}`;
  if(id.startsWith('\0xprout-next:'))return `export {${id.split(':')[1]} as default} from ${JSON.stringify(adapter)}`;
  if(id.startsWith('\0xprout-disabled:')){
   const file=id.slice('\0xprout-disabled:'.length),source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
   const names=new Set();
   for(const statement of source.statements){
    if(statement.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)){
     if(statement.name?.text)names.add(statement.name.text);
     if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name))names.add(d.name.text);
    }
    if(ts.isExportDeclaration(statement)&&statement.exportClause&&ts.isNamedExports(statement.exportClause))for(const e of statement.exportClause.elements)names.add(e.name.text);
   }
   return [...names].map(name=>`export const ${name}=${disabled};`).join('\n');
  }
 },
 transform(code,id){
  if(path.resolve(id.split('?')[0])===path.join(projectRoot,'src/app/globals.css')){
   const fixtures=path.join(workbenchRoot,'ui-explorer').replaceAll('\\','/');
   return code.replace('@import "tailwindcss";','@import "tailwindcss" source(none);\n@source ".";\n@source "../components";\n@source "'+fixtures+'";');
  }
 },
};}

export function viteConfig(plugins=[]){return {
 root:workbenchRoot,configFile:false,envDir:false,envPrefix:'UI_EXPLORER_PUBLIC_UNUSED_',
 cacheDir:path.join(localRoot,'vite-cache'),publicDir:path.join(projectRoot,'public'),
 plugins:[isolationPlugin(),...plugins],
 resolve:{alias:{'@':path.join(projectRoot,'src')},dedupe:['react','react-dom']},
 esbuild:{jsx:'automatic'},
 css:{postcss:{plugins:[tailwind({base:projectRoot})]}},
 optimizeDeps:{include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime']},
 define:{'process.env.NODE_ENV':'"development"'},
};}
