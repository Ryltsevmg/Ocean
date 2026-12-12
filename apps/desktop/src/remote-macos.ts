/** macOS setup keeps the Host's data and launchd job separate from the interactive Desktop. */
import { randomUUID } from 'node:crypto'

/**
 * Build scripts for the validated Desktop release. Only the per-attempt directory may be removed.
 * @param version - Exact version validated by the SSH provisioner.
 * @param base - Trusted HTTPS release asset directory for this version.
 * @returns Scripts for one run in the SSH user's home directory.
 */
export function macHostScripts(version: string, base: string) {
  const file = `ocean-${version}-mac-arm64.zip`
  const directory = `.ocean-server/macos/${version}`
  const common = `set -eu
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Applications/Tailscale.app/Contents/MacOS
cd "$HOME"
test "$(id -u)" -ne 0
root="$HOME/.ocean-server/macos"
stage="$root/.prepare-${randomUUID()}"
version="${version}"
target="$root/$version"
socket="$root/admin.sock"
export OCEAN_HOME="$root/data"
for path in "$HOME/.ocean-server" "$root" "$OCEAN_HOME"; do
  test ! -L "$path"
  if test ! -d "$path"; then mkdir "$path"; fi
  test "$(stat -f '%u:%Lp' "$path")" = "$(id -u):700"
done
for path in "$target" "$stage" "$root/setup.lock" "$socket" "$root/version" "$root/serve.log" "$root/host.plist"; do
  test ! -L "$path"
done
matches() {
  test ! -L "$1" && test -x "$1/Contents/Resources/runtime/cli/bin/ocean" &&
    test "$(plutil -extract CFBundleIdentifier raw "$1/Contents/Info.plist")" = app.ocean.chat &&
    test "$(plutil -extract CFBundleShortVersionString raw "$1/Contents/Info.plist")" = "$version"
}
app="$target/Ocean.app"
if test ! -e "$app" && matches /Applications/Ocean.app; then app=/Applications/Ocean.app; fi
cli="$app/Contents/Resources/runtime/cli/bin/ocean"
`
  const locked = (script: string): string => `${common}
lockf -k -t 0 "$root/setup.lock" /bin/sh -s <<'OCEAN_LOCK'
${common}
${script}
OCEAN_LOCK`
  const job = `label=app.ocean.chat.remote
domain="user/$(id -u)"
service="$domain/$label"
owns_socket() {
  pid=$(launchctl print "$service" | awk '$1 == "pid" && $2 == "=" {print $3; exit}')
  test -n "$pid" && test -S "$socket" && lsof -n -a -p "$pid" -U -Fn | grep -Fxq "n$socket"
}`
  return {
    directory,
    inspect: `${common}
command -v tailscale >/dev/null
if matches "$app"; then echo installed; else echo download; fi`,
    download: `${common}
mkdir "$stage"
curl -qfsSL --proto '=https' -o "$stage/Ocean.zip" "${base}/${file}"
curl -qfsSL --proto '=https' -o "$stage/SHA256SUMS" "${base}/SHA256SUMS"`,
    verify: `${common}
cd "$stage"
expected=$(awk -v file="${file}" '$2 == file {print $1}' SHA256SUMS)
test -n "$expected"
test "$(shasum -a 256 Ocean.zip | cut -d ' ' -f1)" = "$expected"`,
    extract: locked(`if ! matches "$app"; then
  test ! -e "$target"
  ditto -x -k "$stage/Ocean.zip" "$stage/runtime"
  matches "$stage/runtime/Ocean.app"
  codesign --verify --deep --strict "$stage/runtime/Ocean.app"
  mv "$stage/runtime" "$target"
fi`),
    status: `${common}
matches "$app"
codesign --verify --deep --strict "$app"
"$cli" serve --help | grep -q -- --tailscale-serve
tailscale serve status --json`,
    start: (port: number) => locked(`${job}
matches "$app"
if test -f "$root/version"; then test "$(cat "$root/version")" = "$version" || exit 41; fi
if ! launchctl print "$service" >/dev/null 2>&1; then
  test ! -S "$socket" || exit 41
  plist="$root/host.plist"
  plutil -create xml1 "$plist"
  plutil -insert Label -string "$label" "$plist"
  plutil -insert ProgramArguments -array "$plist"
  i=0
  for arg in "$cli" serve --tailscale-serve --tailscale-serve-port ${port} --tailscale-command "$(command -v tailscale)" \
    --port 0 --device-admin-socket "$socket"; do
    plutil -insert "ProgramArguments.$i" -string "$arg" "$plist"
    i=$((i+1))
  done
  plutil -insert EnvironmentVariables -dictionary "$plist"
  plutil -insert EnvironmentVariables.OCEAN_HOME -string "$OCEAN_HOME" "$plist"
  plutil -insert WorkingDirectory -string "$HOME" "$plist"
  plutil -insert StandardOutPath -string "$root/serve.log" "$plist"
  plutil -insert StandardErrorPath -string "$root/serve.log" "$plist"
  plutil -insert RunAtLoad -bool YES "$plist"
  echo "$version" >"$root/version"
  : >"$root/serve.log"
  launchctl bootstrap "$domain" "$plist"
else
  test "$(cat "$root/version")" = "$version" || exit 41
  launchctl kickstart "$service"
fi
i=0
while test "$i" -lt 120; do
  address=$(awk '$1 == "ocean" && $2 == "serve:" && $3 ~ /^https:/ {address=$3} END {print address}' "$root/serve.log")
  if test -n "$address" && owns_socket; then echo "$address"; exit 0; fi
  i=$((i+1))
  sleep 1
done
exit 1`),
    pair: locked(`${job}
test "$(cat "$root/version")" = "$version"
owns_socket
"$cli" remote-device --socket "$socket" pair desktop --ttl 600`),
    cleanup: locked('if test -d "$stage"; then rm -rf "$stage"; fi'),
  }
}
