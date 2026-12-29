// There is nothing to compile. This checks every source file, and that the server's modules load.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const files = [...readdirSync('src').map((f) => `src/${f}`), 'public/app.js', 'public/lang.js', 'public/theme.js'].filter((f) => f.endsWith('.js'));
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'inherit' });
await import('./src/app.js');
await import('./src/db.js');
console.log(`Build check passed: ${files.length} files`);
