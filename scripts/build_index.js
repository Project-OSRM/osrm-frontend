'use strict';

const { hash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function buildIndex(outputDir) {
  const template = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  // Keep the relative paths used by subpath deployments and the dynamic bundle loader.
  const html = template.replace(/(['"])(bundle\.js|css\/[\w.-]+\.css)\1/g, (_, quote, asset) => {
    const version = hash('sha256', fs.readFileSync(path.join(outputDir, asset))).slice(0, 16);
    return `${quote}${asset}?v=${version}${quote}`;
  });
  fs.writeFileSync(path.join(outputDir, 'index.html'), html);
}

if (require.main === module) {
  buildIndex(path.join(__dirname, '../dist'));
}

module.exports = buildIndex;
