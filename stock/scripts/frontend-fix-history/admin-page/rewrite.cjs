const fs = require('fs');
let content = fs.readFileSync('src/modules/admin/pages/AdminDistributionPage.tsx', 'utf8');

// The replacement strings above didn't match the newlines exactly. I should just use regex with `[\s\S]*?` or similar if I want exact matching, OR I can just parse by lines like I did in sed.

// Reverting string
