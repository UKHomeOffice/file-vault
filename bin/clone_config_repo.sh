#!/bin/sh

set -eu

: "${CLONE_TOKEN_FILE:?Missing CLONE_TOKEN_FILE}"

askpass_file=""
cleanup() {
  rm -f "$CLONE_TOKEN_FILE"
  if [ -n "$askpass_file" ]; then
    rm -f "$askpass_file"
  fi
}
trap cleanup EXIT

: "${HOF_CONFIG:?Missing HOF_CONFIG}"
if [ ! -s "$CLONE_TOKEN_FILE" ]; then
  echo "Missing or empty GitHub App token file: $CLONE_TOKEN_FILE" >&2
  exit 1
fi

askpass_file="$(mktemp)"
cat > "$askpass_file" <<'EOF'
#!/bin/sh
printf '%s\n' "$GITHUB_CLONE_TOKEN"
EOF
chmod 700 "$askpass_file"

export GITHUB_CLONE_TOKEN="$(cat "$CLONE_TOKEN_FILE")"
export GIT_ASKPASS="$askpass_file"
export GIT_TERMINAL_PROMPT=0

git -c credential.helper= clone --depth 1 --filter=blob:none --sparse \
  https://x-access-token@github.com/UKHomeOfficeForms/hof-services-config.git
git -c credential.helper= -C hof-services-config sparse-checkout set \
  "${HOF_CONFIG#hof-services-config/}" infrastructure
