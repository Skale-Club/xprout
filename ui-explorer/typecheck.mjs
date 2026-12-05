import ts from 'typescript';
import path from 'node:path';
import fs from 'node:fs';
import {projectRoot,workbenchRoot} from './config.mjs';
const config=ts.readConfigFile(path.join(projectRoot,'tsconfig.json'),ts.sys.readFile);
if(config.error)throw Error(ts.flattenDiagnosticMessageText(config.error.messageText,' '));
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,projectRoot);
const files=fs.readdirSync(path.join(workbenchRoot,'ui-explorer')).filter(f=>/\.tsx?$/.test(f)).map(f=>path.join(workbenchRoot,'ui-explorer',f));
const modelTypes=path.join(projectRoot,'src/types/model-viewer.d.ts');
if(fs.existsSync(modelTypes))files.push(modelTypes);
const program=ts.createProgram(files,{...parsed.options,noEmit:true,incremental:false,paths:{'@/*':[path.join(projectRoot,'src/*')]}});
const diagnostics=ts.getPreEmitDiagnostics(program);
if(diagnostics.length){console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>projectRoot,getNewLine:()=> '\n'}));process.exitCode=1;}
else console.log(`Explorer TypeScript passed (${files.length} tool files and their real component imports).`);
