// build.ts: the same steps as `n8n-agents build`, from code
import { writeFile } from 'node:fs/promises';
import { createPackage, formatIssues, hasErrors, validatePackage } from '@subworkflow/n8n-agents-sdk';
import agent from './agent.ts';

const pkg = await agent.build({ baseDir: import.meta.dirname }); // file() paths are relative to baseDir
const issues = validatePackage(pkg);
if (issues.length) console.log(formatIssues(issues));
if (hasErrors(issues)) process.exit(1);

await writeFile('front-desk.n8np', createPackage(pkg));
console.log(`Built ${pkg.agents[0]!.name} (${pkg.agents[0]!.id}) for ${pkg.target}`);
