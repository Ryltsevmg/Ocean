/** Linux release switch executed under the provisioner's exclusive flock. Shell parameters are assigned by the caller. */

/** Read the Linux process generation and match its listening Unix socket before using an administrator endpoint. */
export const LINUX_PROCESS_IDENTITY = `
birth() {
  start=$(sed 's/^.*) //' "/proc/$1/stat" | awk '{print $20}') || return 1
  boot=$(cat /proc/sys/kernel/random/boot_id) || return 1
  test -n "$start" && test -n "$boot" || return 1
  printf '%s:%s' "$boot" "$start"
}
owns_socket() {
  inode=$(awk -v s="$socket" '$4=="00010000" && substr($0,length($0)-length(s))==" "s{print $7}' /proc/net/unix) || return 1
  test -n "$inode" || return 1
  for descriptor in "/proc/$1/fd/"*; do
    if test "$(readlink "$descriptor")" = "socket:[$inode]"; then return 0; fi
  done
  return 1
}
`

/** The previous process, data and executable remain identifiable until the candidate reports readiness. */
export const REMOTE_SWITCH = `
set -eu
umask 077
cd "$HOME"
exec 9>"$root/run/provision.lock"
flock -n 9 || { echo 'Another Host setup is active' >&2; exit 40; }
socket="$root/run/admin.sock"
wrapper="$root/run/tailscale-ocean"
log="$root/serve.log"
previous=
oldRelease=
oldPort=
oldBirth=
candidateBirth=
candidatePort=
candidate=
backup=
stopped=
matchingRuntime=
launching=
state=$(printenv OCEAN_HOME || printenv DSH_HOME || true)
case "$state" in *[![:space:]]*) ;; *) state="$HOME/.ocean";; esac
case "$state" in /*) ;; *) echo 'Host data path must be absolute' >&2; exit 1;; esac
case "$state" in /) exit 1;; esac
case "$state/" in "$HOME/"|"$root/"*|*/../*|*/./*) echo 'Invalid Host data path' >&2; exit 41;; esac

# A numeric PID alone can be recycled. Match this install's executable, exact command and private socket.
owner_release() {
  process=$1
  case "$process" in ''|*[!0-9]*|0|1) return 1;; esac
  exe=$(readlink "/proc/$process/exe") || return 1
  suffix=/resources/runtime/primary-runtime/dependencies/node/bin/node
  release=\${exe%"$suffix"}
  test "$(dirname "$release")" = "$root" || return 1
  test "$exe" = "$release/resources/runtime/primary-runtime/dependencies/node/bin/node" || return 1
  args=$(tr '\\000' '\\n' < "/proc/$process/cmdline") || return 1
  for field in "$release/resources/ocean/node_modules/@ocean/ocean-desktop-host/lib/cli.js" serve --device-admin-socket "$socket"; do
    printf '%s\\n' "$args" | grep -Fxq -- "$field" || return 1
  done
  printf '%s\\n' "$release"
}
${LINUX_PROCESS_IDENTITY}
alive() {
  status=$(ps -o stat= -p "$1") || { test -d "/proc/$1"; return; }
  case "$status" in *Z*) return 1;; *) return 0;; esac
}
stop_owner() {
  alive "$1" || return 0
  test "$(owner_release "$1")" = "$2" || return 1
  # pidfd ties the signal to the exact process checked below, including during PID reuse.
  python3 - "$1" "$2" "$socket" "$3" "$4" "$wrapper" <<'PY_STOP' || return $?
import json, os, re, signal, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
pid, release, sock, expected_birth, port, wrapper = int(sys.argv[1]), *sys.argv[2:]
try:
    fd = os.pidfd_open(pid)
except ProcessLookupError:
    sys.exit(0)
boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
start = Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()[19]
if boot + ":" + start != expected_birth:
    sys.exit(41)
try:
    exe = os.readlink(f"/proc/{pid}/exe")
    args = open(f"/proc/{pid}/cmdline", "rb").read().split(bytes([0]))
    cli = os.fsencode(release + "/resources/ocean/node_modules/@ocean/ocean-desktop-host/lib/cli.js")
    if exe != release + "/resources/runtime/primary-runtime/dependencies/node/bin/node" or cli not in args:
        sys.exit(41)
    if args[args.index(cli)+1:args.index(cli)+2] != [b"serve"] or b"--device-admin-socket" not in args:
        sys.exit(41)
    if args[args.index(b"--device-admin-socket")+1:args.index(b"--device-admin-socket")+2] != [os.fsencode(sock)]:
        sys.exit(41)
    if b"--tailscale-serve-port" not in args or args[args.index(b"--tailscale-serve-port")+1] != os.fsencode(port):
        sys.exit(41)
    # A legacy Host removes its public port on SIGTERM. Only stop it while that port forwards solely to its own listener.
    config = json.loads(subprocess.check_output([wrapper, "serve", "status", "--json"], timeout=8))
    web = [(key, value) for key, value in config.get("Web", {}).items() if (urlsplit("//"+key).port or 443) == int(port)]
    if len(web) != 1 or set(web[0][1]) != {"Handlers"} or config.get("TCP", {}).get(port) != {"HTTPS": True}:
        sys.exit(41)
    if any(value and (urlsplit("//"+key).port or 443) == int(port) for key, value in config.get("AllowFunnel", {}).items()):
        sys.exit(41)
    handlers = web[0][1]["Handlers"]
    if set(handlers) != {"/"} or set(handlers["/"]) != {"Proxy"}:
        sys.exit(41)
    target = re.fullmatch(r"http://127[.]0[.]0[.]1:([0-9]+)", handlers["/"]["Proxy"])
    if not target:
        sys.exit(41)
    owned = set()
    for entry in Path(f"/proc/{pid}/fd").iterdir():
        try:
            owned.add(os.readlink(entry))
        except FileNotFoundError:
            pass
    with open(f"/proc/{pid}/net/tcp") as table:
        listeners = (line.split() for line in table.readlines()[1:])
        if not any(row[1] == f"0100007F:{int(target[1]):04X}" and row[3] == "0A" and "socket:[" + row[9] + "]" in owned for row in listeners):
            sys.exit(41)
except (OSError, ValueError, KeyError, TypeError, IndexError, subprocess.SubprocessError):
    sys.exit(41)
signal.pidfd_send_signal(fd, signal.SIGTERM)
PY_STOP
  i=0
  while alive "$1"; do
    test "$i" -lt 20 || return 1
    sleep 1; i=$((i+1))
  done
}
launch() {
  launching=yes
  : > "$log"
  setsid nohup "$1/resources/runtime/cli/bin/ocean" serve --tailscale-serve --tailscale-serve-port "$2" --tailscale-command "$wrapper" --port 0 --device-admin-socket "$socket" > "$log" 2>&1 < /dev/null 9>&- 8>&- &
  candidate=$!
  candidatePort=$2
  candidateBirth=$(birth "$candidate") || return 1
  printf '%s\\n' "$candidate" > "$root/run/next.pid"
  mv -f "$root/run/next.pid" "$root/serve.pid"
  printf '%s %s %s\\n' "$candidate" "$candidateBirth" "$candidatePort" > "$stage/owner"
  mv -f "$stage/owner" "$root/run/owner"
}
ready() {
  i=0
  while alive "$candidate"; do
    address=$(sed -n 's/^ocean serve: \\(https:\\/\\/[^ ]*\\)$/\\1/p' "$log" | tail -1)
    if test -n "$address" && test "$(birth "$candidate")" = "$candidateBirth" && test "$(owner_release "$candidate")" = "$1" && owns_socket "$candidate"; then printf 'ocean serve: %s\\n' "$address"; return 0; fi
    test "$i" -lt 120 || break
    sleep 1; i=$((i+1))
  done
  echo 'Host did not reach readiness' >&2
  return 1
}
rollback() {
  rc=$?
  trap - EXIT HUP INT TERM
  test "$rc" != 0 || exit 0
  if test -n "$launching" && test -z "$candidate"; then
    echo 'Candidate launch outcome unknown; verify the recorded release before recovery' >&2; exit 42
  fi
  if test -n "$candidate"; then
    stop_owner "$candidate" "$target" "$candidateBirth" "$candidatePort" || { echo 'Candidate exit unconfirmed; preserving recovery files' >&2; exit 42; }
    rm -f "$root/serve.pid" "$root/run/owner"
  fi
  if test ! -d "$stage/runtime" && test -d "$target"; then mv "$target" "$stage/failed-runtime" || exit 1; fi
  if test -d "$stage/prior-runtime"; then mv "$stage/prior-runtime" "$target" || exit 1; fi
  if test -n "$candidate" && test -n "$oldRelease" && test -z "$matchingRuntime"; then
    echo 'Current data preserved. Reconcile Sessions and device revocations before restarting the previous release; see run/pending-switch' >&2
    exit 42
  fi
  if test -n "$backup" && test -d "$backup/copying"; then rm -rf "$backup/copying"; fi
  if test -n "$stopped"; then
    if alive "$previous"; then echo 'Previous Host still running; verify its status before retrying' >&2; exit 42; fi
    launch "$oldRelease" "$oldPort" && ready "$oldRelease" >/dev/null || { echo 'Previous Host failed to resume; check its saved state' >&2; exit 42; }
  fi
  rm -f "$root/run/pending-switch" "$stage/recover"
  exit "$rc"
}
test ! -e "$root/run/pending-switch" || { echo 'An interrupted switch needs recovery; see run/pending-switch' >&2; exit 42; }
if test -f "$root/serve.pid"; then
  previous=$(cat "$root/serve.pid")
  case "$previous" in ''|*[!0-9]*|0|1) echo 'Invalid previous Host PID' >&2; exit 41;; esac
  if alive "$previous"; then
    oldBirth=$(birth "$previous") || { echo 'Cannot verify the previous Host start time' >&2; exit 41; }
    oldRelease=$(owner_release "$previous") || { echo 'Cannot verify the previous Host owner' >&2; exit 41; }
    oldPort=$(tr '\\000' '\\n' < "/proc/$previous/cmdline" | awk '$0=="--tailscale-serve-port"{getline;print;exit}')
    case "$oldPort" in ''|*[!0-9]*) echo 'Cannot verify the previous Host port' >&2; exit 41;; esac
    if test -e "$root/run/owner" && test "$(cat "$root/run/owner")" != "$previous $oldBirth $oldPort"; then
      echo 'The recorded Host process has been replaced' >&2; exit 41
    fi
    owns_socket "$previous" || { echo 'The previous process does not own the administrator socket' >&2; exit 41; }
    if test "$oldRelease" = "$target" && { test -z "$pinned" || test "$oldPort" = "$port"; }; then
      "$oldRelease/resources/runtime/cli/bin/ocean" remote-device --socket "$socket" list >/dev/null
      candidate=$previous
      candidateBirth=$oldBirth
      ready "$oldRelease"
      printf '%s %s %s\\n' "$previous" "$oldBirth" "$oldPort" > "$stage/served-owner"
      cp "$stage/served-owner" "$stage/owner" && mv -f "$stage/owner" "$root/run/owner"
      printf '%s\\n' "$target" > "$stage/active-release" && mv -f "$stage/active-release" "$root/run/active-release"
      exit 0
    fi
    python3 -c 'import os, signal; os.close(os.pidfd_open(os.getpid())); assert hasattr(signal, "pidfd_send_signal")' 2>/dev/null || { echo 'Updating a running Host requires Linux pidfd and Python 3.9+. Stop it gracefully before retrying' >&2; exit 41; }
    oldState=$(tr '\\000' '\\n' < "/proc/$previous/environ" | awk '/^OCEAN_HOME=/{o=substr($0,12); explicit=1} /^DSH_HOME=/{d=substr($0,10)} /^HOME=/{h=substr($0,6)} END {if(o!="")print o; else if(!explicit && d!="")print d; else print h"/.ocean"}')
    test "$oldState" = "$state" || { echo 'The previous Host uses a different data root; a supervised update is required' >&2; exit 41; }
  fi
fi
if test -z "$oldRelease"; then
  if test -e "$socket" || test -L "$socket"; then
    test -S "$socket" && test ! -L "$socket" || { echo 'The administrator endpoint is not a socket' >&2; exit 41; }
    # A refused socket can be recovered during bind. Other outcomes must preserve its owner.
    "$stage/runtime/resources/runtime/primary-runtime/dependencies/node/bin/node" -e '
const s = require("node:net").connect(process.argv[1])
s.setTimeout(2000, () => { s.destroy(); process.exitCode = 1 })
s.on("connect", () => { s.destroy(); process.exitCode = 1 })
s.on("error", e => { process.exitCode = ["ECONNREFUSED", "ENOENT"].includes(e.code) ? 0 : 1 })
' "$socket" || { echo 'The administrator socket has a live or unverifiable owner' >&2; exit 41; }
  fi
  if test -f "$root/run/active-release"; then
    oldRelease=$(cat "$root/run/active-release")
    test "$(dirname "$oldRelease")" = "$root" && test -x "$oldRelease/resources/runtime/cli/bin/ocean" || { echo 'Invalid previous release record' >&2; exit 41; }
  elif test -f "$root/serve.pid"; then
    for installed in "$root"/*; do
      test -x "$installed/resources/runtime/cli/bin/ocean" || continue
      test -z "$oldRelease" || { echo 'Several previous releases exist; verify the stopped Host and its backup before updating' >&2; exit 41; }
      oldRelease=$installed
    done
  fi
fi
if test -n "$oldRelease"; then
  case "$eligible" in *" $(basename "$oldRelease") "*) ;; *) echo 'Previous release is newer or changed during setup. Confirm its version and restore a compatible stopped backup before downgrading' >&2; exit 43;; esac
fi
if test -n "$previous" && alive "$previous" && test "$oldRelease" = "$target"; then matchingRuntime=yes; fi
touch "$stage/recover"
printf '%s\\n' "$oldPort" > "$stage/previous-port"
printf '%s\\n' "$stage" "$target" "$oldRelease" > "$stage/pending-switch"
mv -f "$stage/pending-switch" "$root/run/pending-switch"
trap rollback EXIT
trap 'exit 1' HUP INT TERM
if test -n "$previous" && alive "$previous"; then
  stopped=yes
  if test "$(birth "$previous")" != "$oldBirth"; then stopped=; exit 41; fi
  stop_owner "$previous" "$oldRelease" "$oldBirth" "$oldPort" || {
    rc=$?
    if test "$rc" = 41; then stopped=; echo 'The previous Host or its public mapping changed; verify its owner before retrying' >&2; exit 41; fi
    trap - EXIT; echo 'Previous Host exit unconfirmed; see run/pending-switch before retrying' >&2; exit 42
  }
  if test -z "$pinned"; then port=$oldPort; fi
fi
if test -n "$oldRelease" && test -z "$matchingRuntime" && test "$state" = "$HOME/.ocean" && test ! -L "$state"; then
  test -d "$state" || { echo 'Previous Host data root is unavailable' >&2; exit 1; }
  backup=$(mktemp -d "$state.rollback.XXXXXXXX")
  printf '%s\\n' "$backup" >> "$root/run/pending-switch"
  # Other profiles may still write here. The private copy is for supervised recovery only.
  cp -a "$state" "$backup/copying"
  mv "$backup/copying" "$backup/original"
fi
if test -z "$matchingRuntime"; then
  if test -e "$target"; then mv "$target" "$stage/prior-runtime"; fi
  mv "$stage/runtime" "$target"
fi
launch "$target" "$port"
ready "$target"
cp "$root/run/owner" "$stage/served-owner"
"$target/resources/runtime/cli/bin/ocean" remote-device --socket "$socket" list >/dev/null
printf '%s\\n' "$target" > "$stage/active-release" && mv -f "$stage/active-release" "$root/run/active-release"
rm -f "$root/run/pending-switch" "$stage/recover"
trap - EXIT HUP INT TERM
`
