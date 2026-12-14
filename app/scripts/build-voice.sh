#!/bin/sh
# Builds build/farol-voice, the on-device dictation helper, as a universal binary.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos13" native/farol-voice.swift \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/farol-voice.plist \
    -o "build/farol-voice-$arch"
done
lipo -create build/farol-voice-arm64 build/farol-voice-x86_64 -output build/farol-voice
rm build/farol-voice-arm64 build/farol-voice-x86_64
