#!/usr/bin/env bash
# The media budget: the bytes of media files (by blob) that HEAD holds and the
# base tree did not, at most MEDIA_BUDGET (default 40 MiB: a little over one
# full recording set, so one full re-record per release is allowed and two are
# not).
#
# The base tree is the tree of the last release baseline on the first-parent
# line:
#   - HEAD has no parent: its own tree (the seed is the baseline, 0 new);
#   - HEAD moves the pin (the TRIMMED content of ORKSTACK_REF differs from the
#     value at the nearest first-parent ancestor that held the file, so a
#     commit that deletes the file and a later one that restores it with the
#     same value move nothing, and cannot reset the budget: a re-pin, a release merge, a pull request's synthetic
#     merge of one): the last commit before it, on the first-parent line, that
#     held the file and moved the pin, so media added during the cycle, or in
#     the re-pin commit itself, counts;
#   - otherwise: the last commit on the first-parent line, HEAD included, that
#     held the file and moved the pin, so after a release the next cycle starts
#     from it. A commit where the file is absent is never a base.
# A pin that goes back (v1 -> v2 -> v1 on a linear history) moves the pin at the reversing commit,
# so the base is the commit that moved it to v2 and the media added after that commit counts: nothing resets
# the window except a pin that really differs from the one before it. A reversal is refused where it
# belongs, by the workflow's forward-only pin-drift check, not here: this script measures growth
# between pin moves and has no notion of which direction a release goes.
# Media is every file whose name ends in an image, audio or video extension
# (any case), svg included.
# A renamed or copied file is the same blob and counts nothing. git only, no
# network. A shallow clone is refused: it cannot name the base.
#
# Every git listing is read as NUL-terminated records, never split on newlines:
# a tracked file may be named anything, and nothing of a record reaches
# arithmetic or the shell before it matches a strict pattern.
#
#   scripts/check-media-growth.sh        in a clone of this repository
#   MEDIA_BUDGET=<bytes> ...             another budget
set -euo pipefail

budget="${MEDIA_BUDGET:-41943040}"
[[ "$budget" =~ ^[0-9]+$ ]] || { echo "MEDIA_BUDGET must be a number of bytes, got: $budget" >&2; exit 2; }

cd "$(git rev-parse --show-toplevel)"

if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
  echo "check-media-growth: a shallow clone cannot name the last pin change; fetch the full history" >&2
  exit 2
fi

[[ -n "$(git log -n1 --format=%H HEAD -- ORKSTACK_REF)" ]] || { echo "check-media-growth: no commit has changed ORKSTACK_REF" >&2; exit 2; }

# The pin of a commit: the trimmed content of ORKSTACK_REF there, empty when the file is
# absent. Trimmed, so toggling a trailing newline or a space is no re-pin.
pin_at() {
  local v
  v="$(git show "$1:ORKSTACK_REF" 2>/dev/null)" || { printf ''; return 0; }
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

# The pin as the nearest first-parent ancestor-or-self of $1 that held the file had it; empty
# (and status 1) when none did.
holder_pin() {
  local c
  while IFS= read -r c; do
    [[ -n "$c" ]] || continue
    if git cat-file -e "$c:ORKSTACK_REF" 2>/dev/null; then
      pin_at "$c"
      return 0
    fi
  done < <(git rev-list --first-parent "$1")
  return 1
}

# The last commit from $1 down the first-parent line that holds a pin file and moved
# the pin: its trimmed value differs from the nearest earlier first-parent commit that held
# the file, or no earlier commit held it. A commit that deleted or never held the file is skipped.
last_pin_move() {
  local c prev
  while IFS= read -r c; do
    [[ -n "$c" ]] || continue
    git cat-file -e "$c:ORKSTACK_REF" 2>/dev/null || continue
    if ! git rev-parse --verify -q "$c^1" >/dev/null; then
      printf '%s' "$c"
      return 0
    fi
    if ! prev="$(holder_pin "$c^1")" || [[ "$(pin_at "$c")" != "$prev" ]]; then
      printf '%s' "$c"
      return 0
    fi
  done < <(git log --first-parent --format=%H "$1" -- ORKSTACK_REF)
  return 0
}

if ! git rev-parse --verify -q 'HEAD^1' >/dev/null; then
  base=HEAD
elif ! prev_pin="$(holder_pin 'HEAD^1')" || [[ "$(pin_at HEAD)" != "$prev_pin" ]]; then
  base="$(last_pin_move 'HEAD^1')"
  # The pin was first added by HEAD itself, or only absent commits precede it: the parent is the baseline.
  [[ -n "$base" ]] || base='HEAD^1'
else
  base="$(last_pin_move HEAD)"
  [[ -n "$base" ]] || { echo "check-media-growth: no commit has moved the pin in ORKSTACK_REF" >&2; exit 2; }
fi
[[ "$base" =~ ^([0-9a-f]{40}|HEAD|HEAD\^1)$ ]] || { echo "check-media-growth: unexpected base: $base" >&2; exit 2; }

shopt -s nocasematch
ext='\.(mp4|m4v|webm|mkv|mov|ogv|ogg|mp3|m4a|wav|flac|aac|webp|gif|png|apng|jpe?g|avif|heic|tiff?|bmp|ico|svg)$'
sha_re='^[0-9a-f]{40}$'
mode_re='^[0-7]{6}$'
size_re='^[0-9]+$'

# Blob ids present at the base.
declare -A known=()
while IFS= read -r -d '' rec; do
  meta=${rec%%$'\t'*}
  read -r _ type sha <<<"$meta"
  [[ "$type" == "blob" && "$sha" =~ $sha_re ]] && known[$sha]=1
done < <(git ls-tree -r -z "$base")

total=0
offenders=""
while IFS= read -r -d '' rec; do
  # <mode> blob <sha> <size>\t<path>; the size is "-" for a non-blob (submodule).
  meta=${rec%%$'\t'*}
  path=${rec#*$'\t'}
  read -r mode type sha size <<<"$meta"
  [[ "$type" == "blob" ]] || continue
  [[ "$mode" =~ $mode_re && "$sha" =~ $sha_re && "$size" =~ $size_re ]] || { echo "check-media-growth: unreadable tree record: ${rec:0:80}" >&2; exit 2; }
  [[ "$path" =~ $ext ]] || continue
  [[ -z "${known[$sha]:-}" ]] || continue
  total=$((10#$size + total))
  safe=${path//[^[:print:]]/?}
  offenders+="$size"$'\t'"$safe"$'\n'
done < <(git ls-tree -r -l -z HEAD)

mib=$(( total / 1048576 ))
if (( total > budget )); then
  echo "check-media-growth: $total bytes of new media since ${base:0:12}, over the budget of $budget" >&2
  sorted="$(mktemp)"
  trap 'rm -f "$sorted"' EXIT
  # Tab-separated: a size, a tab, the path (every non-printable byte of it already a "?").
  printf '%s' "$offenders" | sort -t $'\t' -k1,1nr >"$sorted"
  head -n 20 "$sorted" | awk -F'\t' '{printf "  %d %s\n", $1, $2}' >&2
  exit 1
fi
echo "check-media-growth: $total bytes (${mib} MiB) of new media since ${base:0:12}, within $budget"
