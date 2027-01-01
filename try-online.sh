#!/usr/bin/env bash
# Downloads the screenshot tool, captures the addresses you give it and shows them in a gallery. Made for throwaway
# machines, such as a GitHub Codespace or the one https://unkernel.dev runs inside your web browser, and works on an
# Apple silicon Mac or your own Linux computer too. See "Try it without installing anything" in README.md.
#
#   try-online.sh https://example.com/ https://example.com/about    Just those pages
#   try-online.sh --site example.com -l 20                          The first 20 pages of a site
#
# Any other options are passed on to screenshots.mjs.
set -eu

# Whether the tool and the browser both start. Files can be missing or empty if an earlier run was interrupted.
works() {
  [ -s "$1/gallery.mjs" ] && [ -z "$(find "$1" -type f \( -name '*.js' -o -name '*.mjs' -o -name '*.cjs' -o -name '*.json' \) -size 0 2>/dev/null)" ] &&
    (cd "$1" && node screenshots.mjs --help && node node_modules/@context-dot-dev/blood-browser/launcher.cjs --version) 2>/dev/null </dev/null | grep '^blood-browser [0-9]' >/dev/null
}

has_fonts() {
  [ -n "$(find "$1" -name 'LiberationSans-Regular.ttf' 2>/dev/null)" ] && [ -n "$(find "$1" -name 'NotoColorEmoji.ttf' 2>/dev/null)" ]
}

# Unpacks the font packages into the home folder instead of installing them, so that it changes nothing else and still
# works where an earlier installation was interrupted.
add_fonts() {
  local work sudo="" code=0; [ "$(id -u)" -eq 0 ] || sudo="sudo"
  work=$(mktemp -d) || return 1
  (
    cd "$work" || exit 1
    get() { apt-get download -qq fonts-liberation fonts-noto-color-emoji >/dev/null 2>&1; }
    get || { $sudo apt-get update -qq >/dev/null 2>&1; get; } || exit 1
    for package in *.deb; do dpkg -x "$package" unpacked || exit 1; done
    mkdir -p "$HOME/.local/share/fonts" && find unpacked -name '*.ttf' -exec cp {} "$HOME/.local/share/fonts/" \;
  ) || code=1
  rm -rf "$work"
  return "$code"
}

# In a function, so that nothing runs if only part of this file arrives.
main() {
  local tool="$HOME/website-screenshots" out="$HOME/shots" started=$SECONDS
  local repo="${SCREENSHOTS_REPO:-amith-zumilabs/blood-browser-screenshots}"

  if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
    echo "This needs Node.js 20.12 or later, with npm: https://nodejs.org" >&2
    exit 2
  fi
  local ready=""; ! works "$tool" || ready=1
  if [ -z "$ready" ]; then
    echo "==> Downloading the tool"
    mkdir -p "$tool"
    curl -fsSL "https://github.com/$repo/archive/HEAD.tar.gz" | tar xz --strip-components=1 -C "$tool"
  fi
  # Without these, emoji are left out and text in a font the site doesn't supply is all drawn in one plain font. Only Debian
  # and Ubuntu have apt-get; a computer with a desktop has fonts already.
  if command -v apt-get >/dev/null && ! has_fonts /usr/share/fonts && ! has_fonts "$HOME/.local/share/fonts"; then
    echo "==> Adding fonts"
    add_fonts || echo "    Couldn't add them, so emoji may be missing and some text may use a plainer font. Carrying on."
  fi
  if [ -z "$ready" ]; then
    echo "==> Installing Blood Browser"
    (cd "$tool" && npm ci --omit=dev --no-audit --no-fund --no-update-notifier)
    if ! works "$tool"; then
      echo "The tool was installed but doesn't start. This may say why:" >&2
      (cd "$tool" && node screenshots.mjs --help >/dev/null && node node_modules/@context-dot-dev/blood-browser/launcher.cjs --version) >&2 || true
      exit 1
    fi
  fi
  echo "==> Ready after $((SECONDS - started))s"

  if [ $# -eq 0 ]; then
    set -- https://www.nasa.gov/ https://commons.wikimedia.org/wiki/Main_Page \
      https://en.wikipedia.org/wiki/James_Webb_Space_Telescope https://apod.nasa.gov/apod/astropix.html https://www.bbc.co.uk/news
  fi
  # Addresses are single pages here, as capturing a whole site by accident could take hours. --site, an option for
  # choosing from a site's pages, or a sitemap or text file, means the addresses are where to find the pages.
  local pages="--pages" arg
  for arg in "$@"; do
    case "$arg" in
      --site|-l|-l[0-9]*|--limit|--limit=*|--filter|--filter=*|--exclude|--exclude=*|*.xml|*.xml.gz|*.txt) pages="" ;;
    esac
    shift
    [ "$arg" = --site ] || set -- "$@" "$arg"
  done
  [ -z "$pages" ] || set -- "$pages" "$@"
  # Such a machine is slow, so allow more time. In it, every site seems to have a private
  # address, and there is no private network to protect. Later options win, so yours can replace these.
  local code=0 previous="" option
  for option in "$@"; do
    case "$previous" in -o|--out) out="$option" ;; esac
    case "$option" in --out=*) out="${option#--out=}" ;; esac
    previous="$option"
  done
  rm -f "$out/summary.json" # Tells whether this run got as far as capturing
  node "$tool/screenshots.mjs" -c 4 --timeout 90000 --page-timeout 240000 --idle-timeout 20000 --allow-private-networks \
    --flat "$@" -o "$out" </dev/null || code=$?
  [ -f "$out/summary.json" ] || exit "$code"
  # The first free port from 8000
  local port
  port=$(node -e 'const t=p=>{const s=require("net").createServer();s.once("error",()=>p<8050?t(p+1):console.log(8000));s.listen(p,"127.0.0.1",()=>s.close(()=>console.log(p)))};t(8000)')
  # unkernel's own xdg-open offers to show the page. It waits for the answer, so it goes in the background.
  if [ -x /run/kw/bin/xdg-open ]; then
    echo "==> Choose Open to see the pictures. To see them again: the arrow by the clock > Servers > Open"
    (sleep 2; exec /run/kw/bin/xdg-open "http://localhost:$port/") </dev/null >/dev/null 2>&1 &
  elif [ "$(uname)" = Darwin ]; then
    (sleep 1; exec open "http://localhost:$port/") </dev/null >/dev/null 2>&1 &
  fi
  node "$tool/gallery.mjs" "$out" --serve "$port"
}

main "$@"
