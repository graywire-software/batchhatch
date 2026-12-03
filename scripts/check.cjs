const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
function check(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) check(file);
    else if (/\.(cjs|mjs|js)$/.test(file)) {
      const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
      if (result.status) process.exit(result.status);
    }
  }
}
['src', 'scripts', 'test'].forEach(check);
console.log('JavaScript syntax checks passed.');
