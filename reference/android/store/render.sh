#!/bin/sh
# Renders the Play Store graphics with headless Chrome: icon-512.png and feature-1024x500.png.
cd "$(dirname "$0")"
chrome="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
shot() { "$chrome" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --default-background-color=00000000 --window-size="$2" --screenshot="$(pwd -W 2>/dev/null || pwd)/$3" \
  "file:///$(pwd -W 2>/dev/null || pwd)/$1" 2>/dev/null; }
shot icon.svg 512,512 icon-512.png
shot feature.html 1024,500 feature-1024x500.png
