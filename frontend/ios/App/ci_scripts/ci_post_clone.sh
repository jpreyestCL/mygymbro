#!/bin/sh
# Xcode Cloud — runs immediately after the repo is cloned, before dependency resolution
# (pod install) and before xcodebuild. Location matters: Xcode Cloud only runs ci_scripts that
# sit next to the built project, i.e. ios/App/ci_scripts/, alongside App.xcworkspace.
#
# The Capacitor shell is a native iOS project, but its web content is built by Vite and copied
# in by `cap sync`. The runner has none of that: no node_modules, no dist/, no synced
# App/public. So this does the JS half of the build here, so that when Xcode Cloud reaches
# `pod install` and then xcodebuild, the project is exactly what it is on a developer's Mac
# right after `npm run build:mobile`.
#
# None of the EAS bridge symlinks (ios/App.xcodeproj, ios/Podfile, the plist/entitlements
# links) are touched or needed here: Xcode Cloud builds ios/App/App.xcworkspace directly and
# reads the real paths, which is the whole reason for coming here instead.
set -e

# Xcode Cloud starts in the ci_scripts directory. The repo root is two levels above frontend/.
FRONTEND="$CI_PRIMARY_REPOSITORY_PATH/frontend"
echo "post-clone: building the web app in $FRONTEND"

# Node is not preinstalled on the runner. The official build, at the server's version and checked
# against its published hash, rather than Homebrew's: that one links against whatever libraries
# the runner image happens to carry, and an image refresh can leave it aborting on start.
NODE_VERSION=22.22.1
case "$(uname -m)" in
  arm64) NODE_ARCH=arm64; NODE_SHA=679ad4966339e4ef4900f57996714864e4211b898825bb840c3086c419fbcef2 ;;
  *)     NODE_ARCH=x64;   NODE_SHA=07b13722d558790fca20bb1ecf61bde24b7a4863111f7be77fc57251a407359a ;;
esac
NODE_DIR="$(mktemp -d)"
echo "post-clone: installing Node $NODE_VERSION ($NODE_ARCH)"
curl -fsSL --retry 3 -o "$NODE_DIR/node.tar.gz" \
  "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-$NODE_ARCH.tar.gz"
echo "$NODE_SHA  $NODE_DIR/node.tar.gz" | shasum -a 256 -c -
tar -xzf "$NODE_DIR/node.tar.gz" -C "$NODE_DIR" --strip-components 1
export PATH="$NODE_DIR/bin:$PATH"
# On its own line so that a Node that cannot start fails here, by name.
node -v
echo "post-clone: node $(node -v), npm $(npm -v)"

cd "$FRONTEND"

# npm ci, not install: reproducible from the lockfile, and it fails rather than silently
# resolving a different tree if package.json and the lock disagree.
npm ci --no-audit --no-fund

# The same build the App Store flavour uses: talks to the deployed API, pulls media off the CDN
# instead of shipping ~140 MB into the app, then `cap sync` copies dist/ into App/public and
# runs pod install inside ios/App. Keep these in step with the build:mobile script in
# package.json — they are the same variables on purpose.
export VITE_MOBILE=1
export VITE_API_BASE=https://mygym.rlz.cl
export VITE_IMG_BASE=https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@7455efae41b330c265e7cd4b78dfa848e7ce5ebd/images/
export VITE_GIF_BASE=https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@7455efae41b330c265e7cd4b78dfa848e7ce5ebd/videos/

npx vite build
npx cap sync ios

echo "post-clone: done — App/public and Pods are in place for xcodebuild"
