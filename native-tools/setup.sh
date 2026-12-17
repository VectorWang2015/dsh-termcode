#!/usr/bin/env bash
# Explicit, project-local installation only. Never patch the live source tree.
set -euo pipefail
unset CDPATH
cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$PWD
tools=$root/native-tools
usage='Usage: native-tools/setup.sh [--reinstall] (backs up existing native and Bun before replacement)'
if (( $# > 1 )); then echo "$usage" >&2; exit 2; fi
case ${1-} in
  -h|--help) echo "$usage"; exit 0 ;;
  ''|--reinstall) ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Requires Linux x86_64.' >&2; exit 1; }
exec 9<"$tools"
flock -n 9 || { echo 'Another setup is running or flock is unavailable.' >&2; exit 1; }
for path in "$root/native" "$tools/bun"; do
  if [[ -L $path ]]; then echo "Refusing to replace symlink: $path" >&2; exit 1; fi
  if [[ -e $path && ${1-} != --reinstall ]]; then
    echo "Already exists: $path. Use native-tools/setup.sh --reinstall to back up and replace it." >&2
    exit 1
  fi
done

stage=$(mktemp -d "$tools/.setup.XXXXXXXX")
backup=''
publishing=no
cleanup() {
  local status=$?
  if [[ $status != 0 && -d $stage/native ]]; then
    # If only Bun was published, move it back before restoring the previous pair.
    if [[ $publishing == yes && ! -e $stage/native-tools/bun && -f $tools/bun ]]; then
      mv -T -- "$tools/bun" "$stage/native-tools/bun"
    fi
    if [[ -n $backup ]]; then
      if [[ -e $backup/native && ! -e $root/native ]]; then mv -T -- "$backup/native" "$root/native"; fi
      if [[ -e $backup/bun && ! -e $tools/bun ]]; then mv -T -- "$backup/bun" "$tools/bun"; fi
      rmdir -- "$backup" || echo "Check retained backup: $backup" >&2
    fi
  fi
  if [[ $stage == "$tools"/.setup.???????? && ! -L $stage ]]; then rm -rf -- "$stage"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
cd -- "$stage"
mkdir native native-tools home tmp
cp -- "$tools"/*.mjs "$tools/opencode" native-tools/
cp -- "$root"/dsh-*.tsx .
export HOME=$stage/home TMPDIR=$stage/tmp

download() {
  curl -qfsSL --proto '=https' --connect-timeout 20 --speed-limit 1024 --speed-time 60 --retry 3 -o "$1" "$2"
  printf '%s  %s\n' "$3" "$1" | sha256sum -c -
}
download source.tgz https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags/v2.4.4 \
  2a4015c8328bc3c5a4139c78db4f826e572ee4e9c1ac51f6ac97fc00e72286e8
download bun.tgz https://registry.npmjs.org/@oven/bun-linux-x64/-/bun-linux-x64-1.4.4.tgz \
  93ca5a2abe45f3bcac6dd55baff8bb06c4ac824b70f89650b54e5c8b80dbef18
tar -xzf source.tgz --strip-components=1 -C native
tar -xzOf bun.tgz package/bin/bun > native-tools/bun
chmod 755 native-tools/bun
local_env=(env -i HOME="$HOME" TMPDIR="$TMPDIR" PATH="$stage/native-tools:/usr/bin:/bin")
[[ $("${local_env[@]}" bun --version) == 1.4.4 ]] || { echo 'Expected Bun 1.4.4.' >&2; exit 1; }
"${local_env[@]}" bun --no-env-file --no-install "$stage/native-tools/apply.mjs"
"${local_env[@]}" bun install --cwd native --filter @opencode/cli --production --frozen-lockfile --ignore-scripts --no-env-file
version=$("${local_env[@]}" "$stage/native-tools/opencode" --version)
[[ $version == 'opencode v2.4.4' ]] || { echo "Unexpected OpenCode version: $version" >&2; exit 1; }

cd -- "$root"
if [[ -e native || -e $tools/bun ]]; then
  backup=$(mktemp -d "$tools/backup.XXXXXXXX")
  echo "Previous installation backup: $backup"
  if [[ -e native ]]; then mv -T -- native "$backup/native"; fi
  if [[ -e $tools/bun ]]; then mv -T -- "$tools/bun" "$backup/bun"; fi
fi
publishing=yes
mv -T -- "$stage/native-tools/bun" "$tools/bun"
mv -T -- "$stage/native" "$root/native"
echo "Installed $version locally."
