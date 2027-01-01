# Blood Browser screenshots

Capture screenshots of a whole website, a sitemap or a list of pages, using many
[Blood Browser](https://github.com/context-dot-dev/blood-browser) processes in parallel. This is an independent tool,
not part of the Blood Browser project.

- Full page, visible part or both, at any number of screen sizes
- Answers or hides cookie banners, and stops sticky headers from covering the page
- Waits for lazy images, retries failures, and stops when a site starts refusing requests
- Saves a metadata file and a thumbnail with each picture
- Can also check headings, titles, descriptions, links, images and structured data

## Try it without installing anything

One command sets everything up, captures the pages you list and shows them in a gallery. Run it in an online sandbox and you can see
what the tool does without letting it near your own files. That is for trying it out: for many pages or regular use, [install it](#install).

```bash
curl -fsSL https://raw.githubusercontent.com/amith-zumilabs/blood-browser-screenshots/HEAD/try-online.sh | bash -s -- "https://example.com/" "https://example.org/"
```

Put your own addresses at the end, in quotes. With none, it captures five public pages. You can run it in:

| Where | What you need | Good to know |
| --- | --- | --- |
| [GitHub Codespaces](https://github.com/codespaces) | A GitHub account | A Linux machine in the cloud, with a free monthly allowance. Stop it when you finish |
| [unkernel](https://unkernel.dev) | A recent desktop Chrome or Edge | A small Linux machine inside your browser tab. Many times slower: roughly 10 to 50 seconds a page |
| Your own Apple silicon Mac or Linux computer | Node.js 20.12 or later | The fastest, and the only one that reaches sites on your own computer or network |

Any of the options below can follow the addresses:

```bash
# The first 20 pages of a site, rather than single pages
curl -fsSL https://raw.githubusercontent.com/amith-zumilabs/blood-browser-screenshots/HEAD/try-online.sh | bash -s -- --site example.com -l 20

# Two pages at desktop and phone size
curl -fsSL https://raw.githubusercontent.com/amith-zumilabs/blood-browser-screenshots/HEAD/try-online.sh | bash -s -- "https://example.com/" "https://example.org/" -v 1280x720,390x844
```

The pictures go in `shots` in your home folder and the tool in `website-screenshots`. Press Ctrl-C to stop the gallery. In
Codespaces and unkernel, save the pictures you want before you delete the machine or close the tab.

In unkernel, choose **Open** when a box asks to show a port. To open the gallery again later, click the arrow by the clock, then
**Servers**, then **Open**. unkernel is a separate project, and your connections go through its server, which can see which sites you
visit. Don't use either online service for logins, and only capture sites you are allowed to.

## Install

### What you need

| Computer | How to run it |
| --- | --- |
| Mac with Apple silicon (M1 or later) | Directly |
| Mac with an Intel processor | [In a container](#run-it-in-a-container) |
| Linux, 64-bit Intel, AMD or Arm | Directly, with glibc 2.28 or later (Ubuntu 20.04, Debian 10, RHEL 8 or newer). Not Alpine |
| Windows | In a container, or in [WSL](https://learn.microsoft.com/windows/wsl/install) with the Linux steps |

Intel and AMD processors need AVX2, which nearly all from the last ten years have. These limits come from Blood Browser. We have
tested on an Apple silicon Mac and in an Arm Linux container; please tell us how the others go.

Allow at least 4 GB of memory for the default four browsers, and about 1 MB of disk space for each full-page picture.

### Steps

1. Install [Node.js](https://nodejs.org) 20.12 or later. The LTS version is a good choice. Check it with:

   ```bash
   node --version
   ```

2. Download this repository and go to its folder. Without Git, use **Code > Download ZIP** on GitHub instead:

   ```bash
   git clone https://github.com/amith-zumilabs/blood-browser-screenshots.git
   cd blood-browser-screenshots
   ```

3. Install the two packages it uses. This includes Blood Browser, so there is no browser to install separately:

   ```bash
   npm install
   ```

4. Take your first picture:

   ```bash
   node screenshots.mjs https://example.com/ --pages
   ```

   It is saved in `screenshots/example.com/`.

On a Linux server without a desktop, also install some fonts, or emoji will be missing and some text will look wrong. On Debian and Ubuntu:

```bash
sudo apt-get install ca-certificates fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji
```

To update later, download the new version and run `npm install` again.

### If something goes wrong

| Message or problem | What to do |
| --- | --- |
| `node: command not found` | Install Node.js, then open a new terminal |
| `the package ... is missing` | Run `npm install` again, without `--omit=optional` |
| `this system uses musl` or `needs Apple silicon` | Use the container |
| `ERR_CERT_AUTHORITY_INVALID` on every site | Install `ca-certificates`. Behind a company proxy, ask your IT team |
| Text missing, or shown as empty boxes | Install the fonts above |
| Slow, or the computer struggles | Use fewer browsers, such as `-c 2` |

## Three ways to use it

### Answer questions

```bash
npm start
```

It asks what to capture and how, shows the command it built, and runs it if you say yes.

### Ask an AI assistant

Open this folder in an assistant that can run commands, such as Claude Code, Gemini CLI or Codex, and ask:

> Capture the blog section of example.com on desktop and phone, all in one folder.

It reads its instructions from [AGENTS.md](AGENTS.md). With a chat that can't run commands, paste in that file and
ask it for the command.

### Write the command

Put your own site in place of `example.com`, which has no sitemap or news section of its own.

```bash
node screenshots.mjs example.com --limit 10
```

```bash
node screenshots.mjs https://example.com/sitemap.xml --filter /news/ -v 1920x1080,390x844 -o screenshots/news
```

```bash
node screenshots.mjs urls.example.txt -m viewport -f jpeg --flat
```

```bash
node screenshots.mjs https://example.com/about --pages
```

Add `--dry-run` to list the pages without opening them. `node screenshots.mjs --help` explains every option.

## Run it in a container

With [Podman](https://podman.io) or [Docker](https://www.docker.com) you don't need Node.js. For Docker, write `docker` in place of
`podman`. In this folder, build the image once. It takes about 450 MB:

```bash
podman build -t website-screenshots .
```

Then go to the folder where you want the pictures, and put any options at the end:

```bash
podman run --rm --init -v "${PWD}:/work" website-screenshots https://example.com/ --pages
```

The pictures appear in `screenshots/` in that folder. URL lists are read from there too.

To answer questions instead:

```bash
podman run --rm --init -it -v "${PWD}:/work" --entrypoint node website-screenshots /app/screenshots.mjs
```

The command it shows at the end starts with `node /app/screenshots.mjs`. To reuse it, put what follows that after `website-screenshots`.

Good to know:

- **Memory.** On Mac and Windows, containers share a virtual machine with its own limit, often 2 to 8 GB. Start with the default of
  4 browsers, and give the machine more memory before raising `-c`.
- **Sites on your own computer.** Inside a container, `localhost` is the container. Use `http://host.containers.internal:8080` with Podman,
  or `http://host.docker.internal:8080` with Docker Desktop.
- **"Permission denied" on Linux.** Add `--userns=keep-id` with Podman, or `--user "$(id -u):$(id -g)"` with Docker. If the system uses
  SELinux, such as Fedora or RHEL, also write `/work:Z` in place of `/work`.
- **Fonts differ.** The container uses free fonts in place of Arial, Times and others, so pictures won't match those from a Mac exactly.
- **Times.** The container's clock is in UTC. Add `-e TZ=Europe/London`, for example, to change the local times in the metadata files.

## Test servers

A copy of a site often still lists the live addresses in its sitemap. `--origin` opens those pages on your server, and
blocks requests to the live one. Add `--allow-images` if the pictures only exist on the live site.

```bash
node screenshots.mjs http://localhost:8080 --origin http://localhost:8080 --allow-images -c 16
```

`--hide '<css>'` removes things like a test server's toolbar. `--set-cookie` and `--set-storage` can record a cookie
choice before the page loads, which with `--cookies keep` saves looking for the banner.

## Security

- Pages are untrusted. Public sites can't reach this computer or its private network unless you give a private address
  yourself or add `--allow-private-networks`. Each browser only accepts commands from this tool.
- `--set-cookie` can carry a login. It is only sent to one site, and the tool refuses to start if the list has others.
  Use a test account: the value can stay in your terminal's history, and the pictures show what that account can see.
- Blood Browser is young and hasn't had a security audit. Don't use it for sensitive accounts, and don't open pages
  you don't trust on a computer that holds secrets.
- Keep it up to date with `npm update`.

To report a problem privately, write to support@zumilabs.com.

## What you get

| File | Contents |
| --- | --- |
| `<site>/<path>__1280x720-full.png` | The picture. With `--flat`, all are in one folder |
| `.<picture>.json` | When it was taken, the address, title, description and size |
| `.<picture>.thumbnail.jpg` | The top of the page, 320 pixels at most |
| `index.html` | A gallery of the pictures, if you run `node gallery.mjs <folder>`. Add `--serve 8000` to serve it |
| `results.json`, `summary.json` | Every page load, and the totals, timings and problems |
| `audit-issues.csv`, `audit-pages.csv`, `audit.json` | With `--audit` |

The metadata files and thumbnails start with a dot, so Finder and `ls` hide them. File browsers that know the layout,
such as ZumiFiles, show them with the picture. `--no-sidecar` and `--no-thumbnail` leave them out.

## Good to know

- **Be considerate.** The default is 4 browsers. More are faster, but a public site may block you. Only capture sites
  you are allowed to, and respect their terms.
- **It isn't Chrome.** Blood Browser is its own engine, so some pages look slightly different, and heavy 3D graphics may be
  incomplete.
- **Memory.** A page may use up to 1.5 GB, though most need far less. Lower `-c` if your computer struggles.
- Your own URL lists can go in `lists/`, which git ignores, as it does `screenshots/`.

## Licence

[MIT](LICENSE), copyright ZumiLabs. Blood Browser and Playwright are installed separately under their own licences.
