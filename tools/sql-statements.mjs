/* Splits an SQL file into its statements (respecting quotes, $$ bodies and comments), for running one statement at a
   time – Neon's SQL tools and its SQL Editor's parts take statements, not whole files.
     node tools/sql-statements.mjs db/migrations/001_foundations.sql          prints them as a JSON list
     node tools/sql-statements.mjs db/migrations/001_foundations.sql --parts  prints them in parts of under 3,500
                                                                              characters, for pasting from a phone */
import fs from 'node:fs';

export function splitSql(text) {
  const out = [];
  let current = '';
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith('--')) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end + 1;
      current += '\n';
      continue;
    }
    const dollar = rest.match(/^\$[A-Za-z_]*\$/);
    if (dollar) {
      const close = text.indexOf(dollar[0], i + dollar[0].length);
      if (close === -1) throw new Error('unclosed ' + dollar[0]);
      current += text.slice(i, close + dollar[0].length);
      i = close + dollar[0].length;
      continue;
    }
    if (text[i] === "'") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "'" && text[j + 1] === "'") j += 2;
        else if (text[j] === "'") break;
        else j++;
      }
      current += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (text[i] === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i++;
      continue;
    }
    current += text[i];
    i++;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('sql-statements.mjs')) {
  const [, , file, flag] = process.argv;
  const statements = splitSql(fs.readFileSync(file, 'utf8'));
  if (flag === '--parts') {
    const parts = [];
    let part = '';
    for (const s of statements) {
      if (part && part.length + s.length + 2 > 3500) {
        parts.push(part);
        part = '';
      }
      part += s + ';\n\n';
    }
    if (part) parts.push(part);
    parts.forEach((p, n) => console.log(`-- ===== Part ${n + 1} of ${parts.length} =====\n${p}`));
  } else {
    console.log(JSON.stringify(statements, null, 1));
  }
}
