const fs = require('node:fs');
const path = require('node:path');
const directory = path.join(__dirname, '..', 'migrations');
for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
  process.stdout.write(`\n-- ${file}\n${fs.readFileSync(path.join(directory, file), 'utf8')}\n`);
}
