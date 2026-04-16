const fs = require('fs');
let css = fs.readFileSync('src/admin-pearl-theme.css', 'utf8');

css = css.replace(
  /\.admin-overview-shell \{\n  display: grid;/,
  ".admin-overview-shell {\n  flex: 1;\n  min-width: 0;\n  display: grid;"
);

let count = 0;
css.replace(/\.admin-overview-shell \{\n  flex: 1;/, () => { count++; });
console.log('Replaced:', count);

fs.writeFileSync('src/admin-pearl-theme.css', css);
