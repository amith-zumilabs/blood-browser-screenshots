#!/usr/bin/env node
// Makes a web page of the pictures in a folder that screenshots.mjs has filled, and can serve it.
import { access, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `Usage: node gallery.mjs <folder> [--serve <port>]

Writes index.html in a folder made by screenshots.mjs, with the pictures and how long each page took.
      --serve <port>  Also serve it at http://localhost:<port> until you press Ctrl-C`;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (file) => escape(file.split('/').map(encodeURIComponent).join('/'));
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;
const size = (bytes) => (bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

async function build(folder) {
  const read = async (name) => JSON.parse(await readFile(path.join(folder, name), 'utf8'));
  const [results, summary] = await Promise.all([read('results.json'), read('summary.json')]);
  const files = new Set();
  const cards = [];
  for (const result of results) {
    const about = `<strong>${result.ms === undefined ? '' : seconds(result.ms)}</strong> ${escape(result.viewport ?? '')}`;
    const name = `<span>${escape(result.url)}</span>`;
    if (!result.ok) {
      cards.push(`<li class="failed"><p>${about} failed<br>${name}<br>${escape(result.error ?? '')}</p></li>`);
      continue;
    }
    for (const file of result.files ?? []) {
      const picture = file.split(path.sep).join('/');
      const small = path.posix.join(path.posix.dirname(picture), `.${path.posix.basename(picture)}.thumbnail.jpg`);
      const hasSmall = await access(path.join(folder, small)).then(() => true, () => false);
      files.add(picture);
      if (hasSmall) files.add(small);
      const notes = result.notes?.length ? `<br><em>${escape(result.notes.join(', '))}</em>` : '';
      cards.push(`<li><a href="${link(picture)}"><img src="${link(hasSmall ? small : picture)}" alt="${escape(`Open the picture of ${result.url} ${result.viewport ?? ''}`)}" loading="lazy"></a><p>${about}<br>${name}${notes}</p></li>`);
    }
  }
  const { ok, failed } = summary.pageLoads;
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Screenshots</title>
<style>
  :root { color-scheme: light dark; background: Canvas; color: CanvasText; }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 1200px; margin: 2rem auto; padding: 0 1rem; }
  ul { list-style: none; padding: 0; display: grid; gap: 1.25rem; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
  li { border: 1px solid #8885; border-radius: 6px; overflow: hidden; }
  li.failed { border-color: #c33; }
  img { display: block; width: 100%; height: 200px; object-fit: cover; object-position: top; background: #fff; }
  p { margin: .75rem; overflow-wrap: anywhere; }
  dialog { box-sizing: border-box; width: 100%; height: 100%; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: Canvas; color: CanvasText; }
  dialog header { position: sticky; top: 0; display: flex; align-items: center; gap: 1rem; padding: .6rem 1rem; background: Canvas; border-bottom: 1px solid #8885; }
  dialog button { flex: none; font: inherit; font-weight: 600; padding: .4rem .9rem; cursor: pointer; }
  dialog header span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  dialog img { width: auto; max-width: 100%; height: auto; margin: 0 auto; }
</style>
<h1>Screenshots</h1>
<p>${ok} captured, ${failed} failed, in ${seconds(summary.elapsedMs)} with ${summary.browsers} browser${summary.browsers === 1 ? '' : 's'}. ${size(summary.bytes)} in all.</p>
<ul>
${cards.join('\n')}
</ul>
<dialog aria-label="Picture"><header><button type="button">← Back to gallery</button><span></span></header><img alt=""></dialog>
<script>
  // Opens pictures inside the page, as some previews have no Back button of their own.
  const viewer = document.querySelector('dialog');
  const full = viewer.querySelector('img');
  document.querySelector('ul').addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return; // Those open a new tab or window
    event.preventDefault();
    full.src = link.href;
    full.alt = viewer.querySelector('span').textContent = link.parentElement.querySelector('span').textContent;
    viewer.showModal();
    viewer.scrollTop = 0;
    history.pushState({ picture: true }, ''); // So that the browser's Back button closes it too
  });
  viewer.querySelector('button').addEventListener('click', () => viewer.close());
  viewer.addEventListener('close', () => {
    full.removeAttribute('src');
    if (history.state?.picture) history.back();
  });
  addEventListener('popstate', () => viewer.close());
</script>
</html>
`;
  await writeFile(path.join(folder, 'index.html'), html);
  return files.add('index.html');
}

// Only the page and its pictures, whatever else is in the folder.
function serve(folder, files, port) {
  const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
  const server = createServer(async (request, response) => {
    try {
      const file = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1) || 'index.html';
      if (!files.has(file)) throw new Error('Not in the gallery');
      const body = await readFile(path.join(folder, file));
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  server.once('error', (error) => {
    console.error(`Can't serve on port ${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`Gallery: http://localhost:${port} (Ctrl-C to stop)`));
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { serve: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help || positionals.length !== 1) {
    console.log(HELP);
    process.exit(values.help ? 0 : 2);
  }
  const port = Number(values.serve ?? 1);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--serve needs a port number, such as 8000');
  const folder = path.resolve(positionals[0]);
  const files = await build(folder);
  console.log(`Wrote ${path.join(folder, 'index.html')}`);
  if (values.serve) serve(folder, files, port);
} catch (error) {
  console.error(error.code === 'ENOENT' ? `No results in that folder: ${error.path}` : error.message);
  process.exit(2);
}
