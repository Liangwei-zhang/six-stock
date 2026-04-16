const fs = require('fs');
let css = fs.readFileSync('src/admin-pearl-theme.css', 'utf8');

css = css.replace(
  /  grid-template-columns: 1fr 300px;\n  gap: 20px;/,
  "  grid-template-columns: 1fr;\n  gap: 20px;"
);

// We also need to fix the tablet media query where it's 1fr 260px
css = css.replace(
  /grid-template-columns: 1fr 260px;/,
  "grid-template-columns: 1fr;"
);

fs.writeFileSync('src/admin-pearl-theme.css', css);
