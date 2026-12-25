#!/usr/bin/env bash
set -euo pipefail

fail() {
    printf 'is-photo-curator (v2.1) setup: %s\n' "$*" >&2
    exit 1
}

example_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
source_dir="$example_dir/skill/is-photo-curator"
receipt=.innosage-labs-revision
revision=
plan_only=false
expected_plan=
case "${OSTYPE:-}" in
    msys*) skills_dir="$(cygpath -u "${USERPROFILE:?}")/.agents/skills" ;;
    *) skills_dir="$HOME/.agents/skills" ;;
esac

while [ "$#" -gt 0 ]; do
    case "$1" in
        --plan) plan_only=true; shift ;;
        --revision|--expect-plan|--skills-dir)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Missing value for $1."
            case "$1" in
                --revision) revision="$2" ;;
                --expect-plan) expected_plan="$2" ;;
                --skills-dir) skills_dir="$2" ;;
            esac
            shift 2 ;;
        *) fail "Unknown option: $1" ;;
    esac
done
if [ "$plan_only" = false ] && [ -z "$expected_plan" ]; then
    fail 'Run --plan first and pass its token with --expect-plan.'
fi

target="$skills_dir/is-photo-curator"
checkout="$(git -C "$example_dir" rev-parse HEAD)"
[ "$checkout" = "$revision" ] || fail 'Pass the full revision of the reviewed checkout with --revision.'
[ -z "$(git -C "$example_dir" status --porcelain --untracked-files=all -- .)" ] ||
    fail 'Use a clean checkout of the example.'
[ -f "$source_dir/SKILL.md" ] && [ -f "$source_dir/scripts/workspace.py" ] &&
    [ -f "$source_dir/assets/workbench.html" ] && [ ! -e "$source_dir/$receipt" ] ||
    fail 'The source skill is incomplete.'

for guide in curation-guide editorial-rubric review video-review video-context events feedback platforms features-and-tests; do
    [ -s "$source_dir/references/$guide.md" ] || fail "Missing or empty guide: references/$guide.md"
done
[ -s "$source_dir/references/quiet-sequences.png" ] || fail "Missing or empty asset: references/quiet-sequences.png"
[ -s "$source_dir/references/hero-transcript.json" ] || fail "Missing or empty reference: references/hero-transcript.json"
[ -s "$source_dir/scripts/hero_sample.py" ] || fail "Missing or empty script: scripts/hero_sample.py"

fingerprint() (
    cd -- "$1"
    [ -z "$(find . ! -type d ! -type f -print -quit)" ] ||
        fail "Unsupported file type under $1."
    find . -type f ! -path "./$receipt" -print0 |
        LC_ALL=C sort -z |
        while IFS= read -r -d '' file; do
            printf '%s\0' "$file"
            git hash-object --no-filters "$file" || exit 1
        done |
        git hash-object --stdin
)

source_hash="$(fingerprint "$source_dir")"

inspect_target() {
    old_revision=
    old_hash=
    action=install
    [ ! -L "$target" ] || fail "The installation path is a symlink: $target"
    if [ -e "$target" ]; then
        [ -d "$target" ] && [ -f "$target/$receipt" ] && [ ! -L "$target/$receipt" ] ||
            fail "Existing installation is unmanaged: $target"
        old_revision="$(sed -n '1p' "$target/$receipt")"
        old_hash="$(fingerprint "$target")"
        [ "$old_hash" = "$(sed -n '2p' "$target/$receipt")" ] ||
            fail "The installed files have local changes: $target"
        action=update
        if [ "$old_revision" = "$revision" ] && [ "$old_hash" = "$source_hash" ]; then
            action=reuse
        fi
    fi
    plan="$(printf '%s\0' "$target" "$revision" "$source_hash" "$old_revision" "$old_hash" |
        git hash-object --stdin)"
}

inspect_target
printf 'Action: %s\nSkill: %s\nLabs revision: %s\nPLAN %s\n' "$action" "$target" "$revision" "$plan"
if [ "$plan_only" = true ]; then
    exit 0
fi
[ "$expected_plan" = "$plan" ] || fail 'The plan changed. Review a fresh plan.'
mkdir -p -- "$skills_dir"
lock="$skills_dir/.is-photo-curator.lock"
mkdir -- "$lock" 2>/dev/null || fail "Another setup may be running. Check $lock."

stage=
cleanup() {
    if [ -n "$stage" ] && [ -d "$stage/previous" ] && [ ! -e "$target" ]; then
        mv -- "$stage/previous" "$target" || {
            printf 'Previous installation retained at %s/previous\n' "$stage" >&2
            rmdir -- "$lock"
            return
        }
    fi
    if [ -n "$stage" ]; then
        rm -rf -- "$stage"
    fi
    rmdir -- "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

inspect_target
[ "$expected_plan" = "$plan" ] || fail 'The plan changed. Review a fresh plan.'
if [ "$action" != reuse ]; then
    stage="$(mktemp -d "$skills_dir/.is-photo-curator.XXXXXX")"
    cp -R -- "$source_dir" "$stage/next"
    [ "$(fingerprint "$stage/next")" = "$source_hash" ] ||
        fail 'The staged files differ from the reviewed checkout.'
    printf '%s\n%s\n' "$revision" "$source_hash" > "$stage/next/$receipt"
    if [ "$action" = update ]; then
        mv -- "$target" "$stage/previous"
    fi
    mv -- "$stage/next" "$target"
fi
inspect_target
[ "$action" = reuse ] || fail 'Could not verify the installed skill.'
printf '\nVerified %s/SKILL.md and bundled runtime.\n' "$target"
printf 'Photo Curator v2.1 %.7s · https://github.com/innosage-llc/innosage-labs/commit/%s\n\n' "$revision" "$revision"
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
    zh*) sed -n '/^| 选项 |/,/^直接回复数字/p' "$target/SKILL.md" ;;
    *) sed -n '/^| Option |/,/^Reply with a number/p' "$target/SKILL.md" ;;
esac
