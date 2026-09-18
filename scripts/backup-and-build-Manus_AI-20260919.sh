#!/usr/bin/env bash
set -Eeuo pipefail

# GitHub backup + quality gate automation for franchise-style projects.
# Default: check, test, typecheck, build, and commit when changes exist.
# Push is intentionally opt-in: pass --push after verifying the remote.

SCRIPT_NAME="$(basename "$0")"
PROJECT_DIR="$(pwd)"
BRANCH=""
COMMIT_MESSAGE=""
DO_PUSH="false"
SKIP_TEST="false"
SKIP_TYPECHECK="false"
SKIP_BUILD="false"
ALLOW_NON_GITHUB="false"

usage() {
  cat <<EOF
Usage: $SCRIPT_NAME [options]

Run from a project directory. The script fails fast and never pushes to a
non-GitHub remote unless --allow-non-github is explicitly supplied.

Options:
  --project-dir DIR       Project directory (default: current directory)
  --branch NAME           Branch to verify/push (default: current branch)
  --message TEXT          Commit message (default: automated backup timestamp)
  --push                  Push to the verified origin remote after commit
  --skip-test             Skip the package test command
  --skip-typecheck       Skip the package typecheck/check command
  --skip-build            Skip the production build command
  --allow-non-github      Permit pushing to a non-GitHub remote (not advised)
  -h, --help              Show this help

Examples:
  $SCRIPT_NAME
  $SCRIPT_NAME --message "chore: backup franchise template" --push
  $SCRIPT_NAME --project-dir /path/to/app --skip-test
EOF
}

log() { printf '[backup-build] %s\n' "$*"; }
die() { printf '[backup-build] ERROR: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project-dir) [[ $# -ge 2 ]] || die "--project-dir requires a value"; PROJECT_DIR="$2"; shift 2 ;;
    --branch) [[ $# -ge 2 ]] || die "--branch requires a value"; BRANCH="$2"; shift 2 ;;
    --message) [[ $# -ge 2 ]] || die "--message requires a value"; COMMIT_MESSAGE="$2"; shift 2 ;;
    --push) DO_PUSH="true"; shift ;;
    --skip-test) SKIP_TEST="true"; shift ;;
    --skip-typecheck) SKIP_TYPECHECK="true"; shift ;;
    --skip-build) SKIP_BUILD="true"; shift ;;
    --allow-non-github) ALLOW_NON_GITHUB="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

cd "$PROJECT_DIR"
[[ -d .git ]] || die "not a Git repository: $PROJECT_DIR"
[[ -f package.json ]] || die "package.json not found: $PROJECT_DIR"
command -v git >/dev/null || die "git is required"

CURRENT_BRANCH="$(git branch --show-current)"
[[ -n "$CURRENT_BRANCH" ]] || die "detached HEAD is not supported"
[[ -z "$BRANCH" || "$BRANCH" == "$CURRENT_BRANCH" ]] || die "current branch is '$CURRENT_BRANCH', not '$BRANCH'"
BRANCH="$CURRENT_BRANCH"

ORIGIN_URL="$(git remote get-url origin 2>/dev/null || true)"
[[ -n "$ORIGIN_URL" ]] || die "origin remote is not configured"
IS_GITHUB="false"
if [[ "$ORIGIN_URL" =~ ^git@github\.com: ]] || [[ "$ORIGIN_URL" =~ ^https?://github\.com/ ]] || [[ "$ORIGIN_URL" =~ ^ssh://git@github\.com/ ]]; then
  IS_GITHUB="true"
fi

if [[ "$DO_PUSH" == "true" && "$IS_GITHUB" != "true" && "$ALLOW_NON_GITHUB" != "true" ]]; then
  die "origin is not a GitHub remote ('$ORIGIN_URL'); refusing to push. Configure origin or explicitly use --allow-non-github."
fi

if [[ -z "$COMMIT_MESSAGE" ]]; then
  COMMIT_MESSAGE="chore: automated backup and build $(date -u +%Y%m%dT%H%M%SZ)"
fi

# Read package scripts without requiring jq or a Node runtime-specific parser.
package_has_script() {
  node -e 'const p=require("./package.json"); process.exit(p.scripts && p.scripts[process.argv[1]] ? 0 : 1)' "$1" >/dev/null 2>&1
}
run_package_script() {
  local script="$1"
  if package_has_script "$script"; then
    log "running pnpm $script"
    pnpm run "$script"
  else
    log "skipping unavailable package script: $script"
  fi
}

log "project: $PROJECT_DIR"
log "branch: $BRANCH"
log "origin: $ORIGIN_URL"
[[ "$IS_GITHUB" == "true" ]] && log "origin verification: GitHub" || log "origin verification: non-GitHub (push disabled unless explicitly overridden)"

if [[ -n "$(git status --porcelain)" ]]; then
  log "working tree contains changes; continuing"
else
  log "working tree is clean; quality checks will still run"
fi

if [[ "$SKIP_TEST" != "true" ]]; then run_package_script test; fi
if [[ "$SKIP_TYPECHECK" != "true" ]]; then
  if package_has_script check; then run_package_script check; else run_package_script typecheck; fi
fi
if [[ "$SKIP_BUILD" != "true" ]]; then run_package_script build; fi

if [[ -z "$(git status --porcelain)" ]]; then
  log "no changes to commit"
else
  git add -A
  git diff --cached --check
  git commit -m "$COMMIT_MESSAGE"
  log "commit created: $(git rev-parse --short HEAD)"
fi

if [[ "$DO_PUSH" == "true" ]]; then
  log "pushing $BRANCH to origin"
  git push origin "$BRANCH"
  LOCAL_SHA="$(git rev-parse HEAD)"
  REMOTE_SHA="$(git ls-remote origin "refs/heads/$BRANCH" | awk '{print $1}')"
  [[ -n "$REMOTE_SHA" && "$LOCAL_SHA" == "$REMOTE_SHA" ]] || die "push verification failed: local=$LOCAL_SHA remote=$REMOTE_SHA"
  log "push verified: $REMOTE_SHA"
else
  log "push not requested; local commit/quality gate completed"
fi

log "completed successfully"
