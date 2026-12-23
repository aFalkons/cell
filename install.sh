#!/bin/bash
# Cell su questo Mac con un comando solo. Installa quello che manca (Homebrew, Bun, Ghostex, Tailscale, whisper.cpp e il
# modello della dettatura), accende l'hub e mostra il QR per collegare il telefono. Si può rilanciare: salta quello che
# c'è già. Qui solo Homebrew, Bun e il progetto; il resto lo fa `bun hub/cell.ts install` (hub/install.ts).
#
#   ./install.sh                        dalla cartella del progetto
#   curl -fsSL <indirizzo>/install.sh | bash     scarica anche il progetto, in ~/cell (CELL_DIR per cambiarla)
set -euo pipefail

REPO="${CELL_REPO:-https://github.com/aFalkons/cell.git}"

head() { printf '\n\033[1m%s\033[0m\n' "$1"; }
doing() { printf '  \033[36m→\033[0m %s\n' "$1"; }
ok() { printf '  \033[32m✓\033[0m %s\n' "$1"; }
die() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "Cell gira solo su Mac."
# con curl | bash lo stdin è lo script stesso: le domande vanno lette dal terminale
tty=/dev/null
if { : </dev/tty; } 2>/dev/null; then tty=/dev/tty; fi

printf '\n\033[1mCell\033[0m: installo quello che manca. Si può rilanciare quando vuoi.\n'

head "Homebrew"
brew_bin() {
  command -v brew && return 0
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && { echo "$b"; return 0; }; done
  return 0
}
had_brew="$(command -v brew || true)"
BREW="$(brew_bin)"
if [ -z "$BREW" ]; then
  doing "Lo installo: ti chiede la password del Mac"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" <"$tty"
  BREW="$(brew_bin)"
  [ -n "$BREW" ] || die "Homebrew non si è installato: guarda sopra."
fi
if [ -z "$had_brew" ]; then
  # nuovo, o fuori dal PATH: lo si mette anche nei prossimi terminali
  line="eval \"\$($BREW shellenv)\""
  grep -qsF "$line" "$HOME/.zprofile" || printf '\n%s\n' "$line" >>"$HOME/.zprofile"
fi
eval "$("$BREW" shellenv)"
ok "Homebrew"

head "Bun"
command -v bun >/dev/null || PATH="$HOME/.bun/bin:$PATH"
if ! command -v bun >/dev/null; then
  doing "Lo installo"
  brew install oven-sh/bun/bun
fi
if ! bun -e 'process.exit(Bun.semver.satisfies(Bun.version, ">=1.3.5") ? 0 : 1)' 2>/dev/null; then
  doing "Lo aggiorno"
  if brew list --formula bun >/dev/null 2>&1; then brew upgrade bun; else bun upgrade; fi
fi
ok "Bun $(bun --version)"

head "Il progetto"
here=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; fi
if [ -n "$here" ] && [ -f "$here/hub/cell.ts" ]; then
  ROOT="$here"
else
  ROOT="${CELL_DIR:-$HOME/cell}"
  if [ -d "$ROOT/.git" ]; then
    doing "Lo aggiorno"
    git -C "$ROOT" pull --ff-only
  else
    doing "Lo scarico"
    git clone "$REPO" "$ROOT"
  fi
fi
ok "$ROOT"

export CELL_BOOTSTRAP=1
exec bun "$ROOT/hub/cell.ts" install "$@" <"$tty"
