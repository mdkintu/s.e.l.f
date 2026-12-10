// The Workers' Content-Security-Policy headers are declared three times, once per kind of host:
// .htaccess (Apache / LiteSpeed, e.g. Namecheap), _headers (Netlify) and vercel.json (Vercel).
// These tests keep the three identical, so a host change can't quietly loosen a worker. They also
// check that .htaccess's cache rule covers every code file the app serves.
// No dependencies: run with `node --test tests/*.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const WORKERS = ['/js/ai-worker.js', '/js/sync-worker.js'];

/** Netlify: a path line, then indented "Name: value" lines. → { path: policy } */
function fromNetlify(text) {
  const out = {};
  let path = null;
  for (const line of text.split('\n')) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (!/^\s/.test(line)) { path = line.trim(); continue; }
    const m = line.match(/^\s+Content-Security-Policy:\s*(.+)$/);
    if (m && path) out[path] = m[1].trim();
  }
  return out;
}

/** Vercel: { headers: [{ source, headers: [{ key, value }] }] } */
function fromVercel(text) {
  const out = {};
  for (const rule of JSON.parse(text).headers) {
    const csp = rule.headers.find((h) => h.key.toLowerCase() === 'content-security-policy');
    if (csp) out[rule.source] = csp.value;
  }
  return out;
}

/** Apache / LiteSpeed: <Files "name"> … Header set Content-Security-Policy "value" … </Files>, files in js/. */
function fromHtaccess(text) {
  const out = {};
  const block = /<Files\s+"([^"]+)">([\s\S]*?)<\/Files>/g;
  for (const [, name, body] of text.matchAll(block)) {
    const m = body.match(/^\s*Header\s+set\s+Content-Security-Policy\s+"([^"]+)"\s*$/m);
    if (m) out[`/js/${name}`] = m[1];
  }
  return out;
}

test('.htaccess (Namecheap), _headers (Netlify) and vercel.json give each worker the same policy', () => {
  const htaccess = fromHtaccess(read('.htaccess'));
  const netlify = fromNetlify(read('_headers'));
  const vercel = fromVercel(read('vercel.json'));
  assert.deepEqual(Object.keys(htaccess).sort(), WORKERS, '.htaccess covers both workers, and nothing else');
  assert.deepEqual(htaccess, netlify);
  assert.deepEqual(htaccess, vercel);
});

test('.htaccess sets the headers only where mod_headers exists, so a host without it does not fail every request', () => {
  const text = read('.htaccess');
  const open = text.indexOf('<IfModule mod_headers.c>');
  const close = text.indexOf('</IfModule>');
  assert.ok(open !== -1 && close > open, 'wrapped in <IfModule mod_headers.c>');
  for (const at of [...text.matchAll(/<Files\s/g)].map((m) => m.index)) {
    assert.ok(at > open && at < close, 'every <Files> block is inside it');
  }
});

test('.htaccess makes browsers check every page, script and WebAssembly file for a new version', () => {
  const text = read('.htaccess');
  const rule = text.match(/<FilesMatch\s+"([^"]+)">([\s\S]*?)<\/FilesMatch>/);
  assert.ok(rule, 'a <FilesMatch> block');
  assert.match(rule[2], /^\s*Header\s+set\s+Cache-Control\s+"no-cache"\s*$/m);
  const at = rule.index;
  assert.ok(at > text.indexOf('<IfModule mod_headers.c>') && at < text.indexOf('</IfModule>'), 'inside <IfModule mod_headers.c>');

  // Every code file the app serves, so a new kind of file can't slip past the rule.
  const served = ['index.html'];
  for (const dir of ['js', 'vendor/supabase', 'vendor/transformers']) {
    for (const name of readdirSync(new URL(`../${dir}/`, import.meta.url))) {
      if (/\.(html|m?js|wasm)$/.test(name)) served.push(`${dir}/${name}`);
    }
  }
  const pattern = new RegExp(rule[1]);
  assert.ok(served.length > 15, 'found the served files');
  for (const file of served) assert.match(file.split('/').pop(), pattern, `${file} is checked for a new version`);
  for (const file of ['README.md', 'LICENSE', 'schema.sql']) assert.doesNotMatch(file, pattern);
});

test('each worker may reach only its own hosts, and runs nothing from elsewhere', () => {
  const policy = fromHtaccess(read('.htaccess'));
  const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  const ai = directives(policy['/js/ai-worker.js']);
  const sync = directives(policy['/js/sync-worker.js']);
  for (const d of [ai, sync]) {
    assert.deepEqual(d['default-src'], ["'none'"]);
    assert.deepEqual(d['base-uri'], ["'none'"]);
  }
  assert.deepEqual(ai['script-src'], ["'self'", "'wasm-unsafe-eval'"]);
  assert.deepEqual(sync['script-src'], ["'self'"]);
  assert.deepEqual(sync['connect-src'], ["'self'", 'https://*.supabase.co', 'https://*.supabase.in']);

  // The AI worker's own guard (MODEL_HOSTS) and its header must name the same model hosts.
  const guard = read('js/ai-worker.js').match(/const MODEL_HOSTS = \/\(\^\|\\\.\)\(([^)]+)\)\$\//)[1]
    .split('|').map((h) => h.replace(/\\\./g, '.'));
  const hosts = ai['connect-src'].filter((s) => s !== "'self'").map((s) => s.replace(/^https:\/\/(\*\.)?/, ''));
  assert.deepEqual([...new Set(hosts)].sort(), [...guard].sort());
});
