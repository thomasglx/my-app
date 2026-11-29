#!/bin/bash
# MyApp Mac sync — installer. Run in Terminal:
#   bash <(curl -fsSL https://thomasglx.github.io/my-app/mac/install.sh)
# Update:     bash <(curl -fsSL https://thomasglx.github.io/my-app/mac/install.sh) update
# Uninstall:  bash <(curl -fsSL https://thomasglx.github.io/my-app/mac/install.sh) uninstall
set -e
DIR="$HOME/Library/Application Support/MyAppSync"
PLIST="$HOME/Library/LaunchAgents/com.myapp.sync.plist"
LABEL="com.myapp.sync"
URL="https://api.github.com/repos/thomasglx/my-app/contents/mac/myapp_sync.py"  # GitHub API: the latest version at once (Pages takes 1-2 min)

TURL="https://api.github.com/repos/thomasglx/my-app/contents/mac/transcribe.py"
setup_whisper() {
  curl -fsSL -H "Accept: application/vnd.github.raw" "$TURL" -o "$DIR/transcribe.py"
  if "$DIR/venv/bin/python" -c "import mlx_whisper" 2>/dev/null || "$DIR/venv/bin/python" -c "import faster_whisper" 2>/dev/null; then
    echo "✓ Whisper already installed"; return 0; fi
  echo "Installing Whisper for call transcription (French + English, runs on this Mac). A few minutes…"
  /usr/bin/python3 -m venv "$DIR/venv"
  "$DIR/venv/bin/python" -m pip install -q --upgrade pip
  if ! "$DIR/venv/bin/python" -m pip install -q mlx-whisper; then
    echo "   (Apple-silicon version unavailable, installing the standard one)"
    "$DIR/venv/bin/python" -m pip install -q faster-whisper || { echo "✗ Whisper install failed: send me a screenshot"; return 1; }
  fi
  echo "Downloading the speech model (~1.5 GB, once)…"
  "$DIR/venv/bin/python" -c "import wave;w=wave.open('/tmp/myapp_silence.wav','w');w.setnchannels(1);w.setsampwidth(2);w.setframerate(16000);w.writeframes(bytes(64000));w.close()"
  if "$DIR/venv/bin/python" "$DIR/transcribe.py" /tmp/myapp_silence.wav /tmp/myapp_silence.json >>"$DIR/transcribe.log" 2>&1; then echo "✓ Whisper ready"
  else echo "✗ Whisper test failed: send me a screenshot of: tail -20 \"$DIR/transcribe.log\""; fi
}

if [ "$1" = "uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "✓ MyApp sync stopped and removed (your files in $DIR were kept)."
  exit 0
fi

if [ "$1" = "update" ]; then
  curl -fsSL -H "Accept: application/vnd.github.raw" "$URL" -o "$DIR/myapp_sync.py"
  [ "$2" = "newkey" ] && security delete-generic-password -s myapp-pdl >/dev/null 2>&1
  if ! security find-generic-password -s myapp-pdl -w >/dev/null 2>&1; then
    read -r -s -p "People Data Labs API key (Enter to skip): " K; echo
    C=$(printf %s "$K" | sed $'s/\e\\[20[01]~//g' | tr -cd 'A-Za-z0-9')
    [ -n "$C" ] && security add-generic-password -U -a myapp -s myapp-pdl -T /usr/bin/security -w "$C" >/dev/null && echo "✓ key saved (${#C} characters, ends with ${C: -6})"
  fi
  setup_whisper
  rm -f "$DIR/calls.json"
  # every minute instead of every 2 (faster confirmations)
  if [ -f "$PLIST" ] && grep -q "<integer>120</integer>" "$PLIST"; then
    sed -i '' 's#<integer>120</integer>#<integer>60</integer>#' "$PLIST"
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  fi
  launchctl kickstart -k "gui/$(id -u)/$LABEL" 2>/dev/null || true
  echo "✓ MyApp sync updated and restarted."
  exit 0
fi

echo "== MyApp Mac sync =="
echo
echo "1/5  Checking Python…"
if ! /usr/bin/python3 -c "import sqlite3, imaplib" 2>/dev/null; then
  echo "   Python is not installed yet. A window will open: click Install, wait, then run this command again."
  xcode-select --install 2>/dev/null || true
  exit 1
fi
REAL_PY=$(/usr/bin/python3 -c "import sys; print(sys.executable)")
# The binary that really runs (and needs Full Disk Access) is Python.app inside the framework
PY_BIN=$(ls -d /Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python 2>/dev/null || echo /usr/bin/python3)
echo "   ✓ $REAL_PY"

echo "2/5  Downloading the program…"
mkdir -p "$DIR"
curl -fsSL -H "Accept: application/vnd.github.raw" "$URL" -o "$DIR/myapp_sync.py"
echo "   ✓ $DIR/myapp_sync.py"
setup_whisper

echo "3/5  Secrets (stored in your Mac's Keychain, never in a file)"
save() { security add-generic-password -U -a myapp -s "$1" -T /usr/bin/security -w "$2" >/dev/null; }
if security find-generic-password -s myapp-github -w >/dev/null 2>&1; then
  read -r -p "   A GitHub key is already saved. Replace it? (y/N) " R; [ "$R" = "y" ] && NEED_GH=1
else NEED_GH=1; fi
if [ -n "$NEED_GH" ]; then read -r -s -p "   Paste the GitHub key for the Mac (github_pat_…): " T; echo; T=$(printf %s "$T" | tr -cd 'A-Za-z0-9_'); save myapp-github "$T"; echo "   key starts with: ${T:0:11}"; fi
if security find-generic-password -s myapp-gmail -w >/dev/null 2>&1; then
  read -r -p "   A Gmail app password is already saved. Replace it? (y/N) " R; [ "$R" = "y" ] && NEED_GM=1
else NEED_GM=1; fi
if [ -n "$NEED_GM" ]; then
  read -r -p "   Your Gmail address: " U; save myapp-gmail-user "$(printf %s "$U" | tr -d '[:space:][:cntrl:]')"
  read -r -s -p "   Paste the Gmail app password (16 letters, spaces don't matter): " P; echo; save myapp-gmail "$(printf %s "$P" | tr -cd 'A-Za-z')"
fi
echo "   ✓ saved"

echo "4/5  Full Disk Access (needed to read Messages, WhatsApp and calls)"
echo "   System Settings will open on Privacy & Security → Full Disk Access, and a Finder window will show Python."
echo "   Drag the selected Python from Finder into the list, and switch it ON."
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" || true
APP=$(echo "$REAL_PY" | sed -n 's#\(.*/Python\.app\)/.*#\1#p')
open -R "${APP:-$REAL_PY}" || true
read -r -p "   Press Enter once Python is ON in the list… " _

echo "5/5  Starting the automatic sync (every minute)…"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$PY_BIN</string><string>$DIR/myapp_sync.py</string></array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$DIR/sync.log</string>
  <key>StandardErrorPath</key><string>$DIR/sync.log</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "gui/$(id -u)/$LABEL" 2>/dev/null || true
echo "   First run (it reads the last 30 days, can take up to a minute)…"
for i in $(seq 1 30); do sleep 3; grep -q "sources" "$DIR/sync.log" 2>/dev/null && break; done
echo
grep -E "sources|FAILED|failed" "$DIR/sync.log" | tail -3 || true
echo
echo "✓ Installed. Every source should say 'ok'. If one says 'error', send a screenshot of this window to Claude."
echo "  Then check MyApp → Networking → Today: 'Mac synced … ago'."
