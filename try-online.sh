#!/usr/bin/env bash
# Tries the screenshot tool on a throwaway Debian machine, such as the one https://unkernel.dev runs inside your web
# browser. See "Try it without installing anything" in README.md. Any options are passed on to screenshots.mjs.
set -eu

# In a function, so that nothing runs if only part of this file arrives.
main() {
  local tool="$HOME/website-screenshots" out="$HOME/shots" started=$SECONDS
  local repo="${SCREENSHOTS_REPO:-amith-zumilabs/blood-browser-screenshots}"
  local sudo=""; [ "$(id -u)" -eq 0 ] || sudo="sudo"

  if [ ! -f "$tool/screenshots.mjs" ]; then
    echo "==> Downloading the tool"
    mkdir -p "$tool"
    curl -fsSL "https://github.com/$repo/archive/HEAD.tar.gz" | tar xz --strip-components=1 -C "$tool"
  fi
  if [ ! -d /usr/share/fonts/truetype/liberation ] || [ ! -f /usr/share/fonts/truetype/noto/NotoColorEmoji.ttf ]; then
    echo "==> Installing fonts"
    $sudo apt-get update -qq
    $sudo apt-get install -y -qq --no-install-recommends ca-certificates fonts-liberation fonts-noto-color-emoji >/dev/null
  fi
  if [ ! -d "$tool/node_modules/playwright-core" ]; then
    echo "==> Installing Blood Browser"
    (cd "$tool" && npm ci --omit=dev --no-audit --no-fund --no-update-notifier)
  fi
  echo "==> Ready after $((SECONDS - started))s"

  if [ $# -eq 0 ]; then
    set -- --pages https://www.nasa.gov/ https://commons.wikimedia.org/wiki/Main_Page \
      https://en.wikipedia.org/wiki/James_Webb_Space_Telescope https://apod.nasa.gov/apod/astropix.html https://www.bbc.co.uk/news
  fi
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
  # unkernel's own xdg-open offers to show the page. It waits for the answer, so it goes in the background.
  if [ -x /run/kw/bin/xdg-open ]; then
    echo "==> Choose Open to see the pictures. To see them again: the arrow by the clock > Servers > Open"
    (sleep 2; exec /run/kw/bin/xdg-open http://localhost:8000/) </dev/null >/dev/null 2>&1 &
  fi
  node "$tool/gallery.mjs" "$out" --serve 8000
}

main "$@"
