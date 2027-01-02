'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const buildIndex = require('../scripts/build_index');

test('versions the bundle and each stylesheet independently by content', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'osrm-index-'));
  const assets = ['bundle.js', 'css/leaflet.css', 'css/fonts.css', 'css/site.css', 'css/theme.css'];

  function readVersions() {
    buildIndex(output);
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    expect(html).toContain("fetch('config.json')");
    const matches = html.matchAll(/['"]([\w./-]+)\?v=([a-f0-9]+)['"]/g);
    const versions = Object.fromEntries(Array.from(matches, ([, asset, version]) => [asset, version]));
    expect(Object.keys(versions).sort()).toEqual([...assets].sort());
    return versions;
  }

  try {
    fs.mkdirSync(path.join(output, 'css'));
    for (const asset of assets) fs.writeFileSync(path.join(output, asset), asset);
    const original = readVersions();
    expect(readVersions()).toEqual(original);

    const changed = ['bundle.js', 'css/site.css'];
    for (const asset of changed) fs.appendFileSync(path.join(output, asset), 'updated');
    const updated = readVersions();
    expect(assets.filter(asset => updated[asset] !== original[asset])).toEqual(changed);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});
