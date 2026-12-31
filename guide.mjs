#!/usr/bin/env node
// Asks what to capture, builds the screenshots.mjs command, shows it, and runs it if wanted.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isPrivateHost } from './network.mjs';

const SCRIPT = fileURLToPath(new URL('./screenshots.mjs', import.meta.url));
const MANY = 5000; // Most pages to list before asking which ones are wanted
const SIZES = [
  ['Laptop, 1280x720', '1280x720'],
  ['Desktop, 1920x1080', '1920x1080'],
  ['Tablet, 768x1024', '768x1024'],
  ['Phone, 390x844', '390x844'],
];

class Cancelled extends Error {}

function prompter() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Read as a queue rather than with question(), which loses lines that arrive between questions.
  const lines = rl[Symbol.asyncIterator]();
  let closed = false; // Lines that were read before then can still be used
  rl.once('close', () => { closed = true; });
  const ask = async (text, fallback = '') => {
    const prompt = `${text}${fallback ? ` [${fallback}]` : ''}: `;
    if (closed) process.stdout.write(prompt);
    else {
      rl.setPrompt(prompt);
      rl.prompt();
    }
    const { value, done } = await lines.next();
    if (done) throw new Cancelled();
    return value.trim() || fallback;
  };
  // Asks again until check() returns something. It throws an Error to say what is wrong.
  const askUntil = async (text, fallback, check) => {
    for (;;) {
      const answer = await ask(text, fallback);
      try {
        return await check(answer);
      } catch (error) {
        if (error instanceof Cancelled) throw error;
        console.log(`  ${error.message}`);
      }
    }
  };
  const yes = (text, fallback) => askUntil(`${text} (y/n)`, fallback ? 'y' : 'n', (answer) => {
    if (!/^(y|yes|n|no)$/i.test(answer)) throw new Error('Please answer y or n.');
    return /^y/i.test(answer);
  });
  const number = (text, fallback, max) => askUntil(text, String(fallback), (answer) => {
    const n = Number(answer);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Please give a whole number from 1 to ${max}.`);
    return n;
  });
  // options: [label, value]. Returns the value.
  const pick = (title, options) => {
    console.log(`\n${title}`);
    options.forEach(([label], i) => console.log(`  ${i + 1}. ${label}`));
    return askUntil('Number', '1', (answer) => {
      const option = /^\d+$/.test(answer) && options[Number(answer) - 1];
      if (!option) throw new Error(`Please give a number from 1 to ${options.length}.`);
      return option[1];
    });
  };
  return { ask, askUntil, yes, number, pick, close: () => rl.close() };
}

// What screenshots.mjs would capture, without opening anything.
function listPages(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args, '--dry-run'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let log = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { log += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(out.split('\n').filter(Boolean));
      else reject(new Error(/^Error: (.+)$/m.exec(log)?.[1] ?? (log.trim() || `Listing the pages failed with code ${code}`)));
    });
  });
}

const words = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

// The address of a source, or null for a file.
function sourceUrl(source) {
  if (existsSync(source)) return null;
  if (/^https?:\/\//i.test(source)) return URL.canParse(source) ? new URL(source) : null;
  const guess = `http://${source}`;
  return /^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/|$)/i.test(source) && URL.canParse(guess) ? new URL(guess) : null;
}

function quote(arg) {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return process.platform === 'win32' ? `"${arg.replace(/"/g, '\\"')}"` : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function showCommand(args) {
  const relative = path.relative(process.cwd(), SCRIPT);
  return ['node', relative.startsWith('..') ? SCRIPT : relative, ...args].map(quote).join(' ');
}

async function questions({ ask, askUntil, yes, number, pick }) {
  console.log('Answer a few questions to capture screenshots. Press Enter to accept the answer in [brackets], Ctrl-C to stop.');
  const kind = await pick('What do you want to capture?', [
    ['A whole website, or part of it', 'site'],
    ['Particular pages', 'pages'],
    ['The pages in a sitemap, or in a text file with one address per line', 'list'],
  ]);
  const text = {
    site: 'Website, such as example.com',
    pages: 'Page addresses, separated by spaces',
    list: 'Address or path of the sitemap or text file',
  }[kind];

  let source; // Arguments that say what to capture
  let pages = await askUntil(`\n${text}`, '', async (answer) => {
    if (!answer) throw new Error('Please give at least one.');
    // A path may contain spaces, or be quoted because it was dragged into the terminal.
    source = kind === 'pages' ? [...answer.split(/[\s,]+/).filter(Boolean), '--pages'] : [answer.replace(/^(['"])(.*)\1$/, '$2')];
    if (kind === 'site') {
      const url = sourceUrl(source[0]);
      if (!url) throw new Error("That doesn't look like a website address.");
      // Any part after the site is used to choose pages, further down.
      source = [/^https?:/i.test(source[0]) ? url.origin : url.host];
      source.section = url.pathname === '/' ? '' : url.pathname;
    }
    if (kind !== 'pages') console.log('  Looking for pages...');
    return listPages([...source, '-l', String(MANY)]);
  });
  const section = source.section ?? '';
  const args = [...source];

  // A copy of a site often still lists the addresses of the original in its sitemap.
  const server = kind === 'pages' ? null : sourceUrl(source[0]);
  const hosts = [...new Set(pages.map((page) => new URL(page).host))];
  if (server && isPrivateHost(server.hostname) && hosts.some((host) => host !== server.host)) {
    const origin = `${server.protocol}//${server.host}`;
    console.log(`\nThe pages are listed under ${hosts.filter((host) => host !== server.host).slice(0, 3).join(', ')}, not ${server.host}.`);
    if (await yes(`Open them on ${origin} instead?`, true)) {
      args.push('--origin', origin);
      if (await yes('Still load pictures from the listed site if the pages use them?', true)) args.push('--allow-images');
      pages = await listPages([...args, '-l', String(MANY)]);
    }
  }

  const count = (list) => `${list.length.toLocaleString('en')}${list.length === MANY ? ' or more' : ''} page${list.length === 1 ? '' : 's'}`;
  console.log(`  Found ${count(pages)}${pages.length > 5 ? ', such as' : ''}:`);
  for (const page of pages.slice(0, 5)) console.log(`    ${page}`);

  if (pages.length > 1 && kind !== 'pages') {
    await askUntil('\nOnly pages whose address contains (commas between several, or "all")', section || 'all', async (answer) => {
      const chosen = answer.toLowerCase() === 'all' ? [] : words(answer).flatMap((word) => ['--filter', word]);
      if (!chosen.length) return;
      pages = await listPages([...args, ...chosen, '-l', String(MANY)]);
      args.push(...chosen);
      console.log(`  That leaves ${count(pages)}.`);
    });
    if (pages.length > 20) {
      await askUntil('How many of them? A few make a good first try', 'all', (answer) => {
        if (answer.toLowerCase() === 'all') return;
        if (!/^[1-9]\d*$/.test(answer)) throw new Error('Please give a number, or "all".');
        args.push('-l', answer);
        pages = pages.slice(0, Number(answer));
      });
    }
  }

  const mode = await pick('How much of each page?', [['The full page, top to bottom', 'full'], ['Only what fits on the screen', 'viewport'], ['Both', 'both']]);
  args.push('-m', mode);

  console.log('\nWhich screen sizes?');
  SIZES.forEach(([label], i) => console.log(`  ${i + 1}. ${label}`));
  const sizes = await askUntil('Numbers or sizes such as 1440x900, with commas between several', '1', (answer) => {
    const chosen = words(answer).map((word) => {
      const size = SIZES[Number(word) - 1]?.[1] ?? word.toLowerCase();
      if (!/^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size)) throw new Error(`"${word}" is neither a number from the list nor a size such as 1440x900.`);
      return size;
    });
    if (!chosen.length) throw new Error('Please choose at least one.');
    return [...new Set(chosen)];
  });
  args.push('-v', sizes.join(','));

  const format = await pick('Which picture format?', [['PNG: exact, larger files', 'png'], ['JPEG: smaller files', 'jpeg']]);
  if (format !== 'png') args.push('-f', format);

  const cookies = await pick('What should happen to cookie banners?', [
    ['Reject if that is free, otherwise accept', 'auto'],
    ['Always accept', 'accept'],
    ['Hide them without answering', 'hide'],
    ['Leave them in the picture', 'keep'],
  ]);
  if (cookies !== 'auto') args.push('--cookies', cookies);

  const own = pages.every((page) => isPrivateHost(new URL(page).hostname));
  console.log(own
    ? '\nThis is a local server, so it can take many browsers at once.'
    : '\nMore browsers are faster, but a public site may start refusing requests. Stay at 10 or fewer unless it is yours.');
  args.push('-c', String(await number('How many browsers at once?', own ? Math.min(16, availableParallelism()) : 4, 128)));

  const audit = await yes('\nAlso check the pages for problems with headings, titles, links and images?', false);
  if (audit) args.push('--audit');

  const flat = await yes('Put all the pictures in one folder, rather than one folder per site?', true);
  if (flat) args.push('--flat');
  const site = new URL(pages[0]).host.replace(/[^\w.-]+/g, '_');
  const out = await ask('Folder to save in', flat ? `screenshots/${site}` : 'screenshots');
  args.push('-o', out);
  if (!audit && existsSync(path.join(out, 'results.json'))
    && await yes('That folder has earlier captures. Keep those, and only capture what is missing?', true)) args.push('--skip-existing');

  console.log(`\nReady: ${count(pages)} at ${sizes.length} size${sizes.length === 1 ? '' : 's'}. The command, for next time:\n\n  ${showCommand(args)}\n`);
  return (await yes('Run it now?', true)) ? args : null;
}

// Returns the exit code.
export async function guide() {
  const prompts = prompter();
  let args;
  try {
    args = await questions(prompts);
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    console.log('\nStopped. Nothing was captured.');
    return 130;
  } finally {
    prompts.close();
  }
  if (!args) return 0;
  // Ctrl-C reaches both processes. Wait for the capture to close its browsers.
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: 'inherit' });
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    });
  } finally {
    process.off('SIGINT', ignore);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  guide().then((code) => { process.exitCode = code; }, (error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 2;
  });
}
