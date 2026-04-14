#!/usr/bin/env bash
set -euo pipefail

PACKAGE_NAME="agent-freeway"
DEFAULT_VERSION="latest"
INSTALL_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/agent-freeway"
BIN_DIR="${HOME}/.local/bin"
WRAPPER_PATH="${BIN_DIR}/agent-freeway"
PROFILE_HINT='export PATH="$HOME/.local/bin:$PATH"'
LOG_PATH="${HOME}/.agent-freeway/agent-freeway.log"

VERSION="${AGENT_FREEWAY_VERSION:-$DEFAULT_VERSION}"
if [[ $# -ge 2 && "$1" == "--version" ]]; then
  VERSION="$2"
fi

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing required command: $1" >&2
    exit 1
  fi
}

need_cmd node
need_cmd npm

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "agent-freeway requires Node.js >= 20 (found $(node -v))" >&2
  exit 1
fi

mkdir -p "$INSTALL_ROOT" "$BIN_DIR" "${HOME}/.agent-freeway"

CURRENT_VERSION=""
if command -v agent-freeway >/dev/null 2>&1; then
  CURRENT_VERSION="$(agent-freeway version 2>/dev/null || true)"
fi

if [[ "$VERSION" == "latest" || "$VERSION" == "alpha" ]]; then
  TARGET_VERSION="$(npm view "${PACKAGE_NAME}@${VERSION}" version 2>/dev/null || true)"
else
  TARGET_VERSION="$VERSION"
fi

if [[ -n "$CURRENT_VERSION" && -n "$TARGET_VERSION" && "$CURRENT_VERSION" == "$TARGET_VERSION" ]]; then
  echo "agent-freeway@${CURRENT_VERSION} is already installed and up-to-date."
  if command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled --quiet agent-freeway 2>/dev/null; then
    if ! systemctl --user is-active --quiet agent-freeway 2>/dev/null; then
      systemctl --user start agent-freeway
      echo "  Service started."
    fi
  fi
  echo "Ready:"
  echo "  agent-freeway health"
  exit 0
fi

echo "Installing ${PACKAGE_NAME}@${VERSION} into ${INSTALL_ROOT} ..."
npm install \
  --prefix "$INSTALL_ROOT" \
  --no-save \
  --no-audit \
  --no-fund \
  "${PACKAGE_NAME}@${VERSION}"

cat > "$WRAPPER_PATH" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
INSTALL_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/agent-freeway"
exec node "${INSTALL_ROOT}/node_modules/agent-freeway/bin/agent-freeway.mjs" "$@"
EOF
chmod +x "$WRAPPER_PATH"

echo
echo "Installed:"
echo "  ${WRAPPER_PATH}"

OS="$(uname -s)"
SERVICE_READY=0

install_systemd() {
  local svc_dir="${HOME}/.config/systemd/user"
  local svc_file="${svc_dir}/agent-freeway.service"
  mkdir -p "$svc_dir"

  cat > "$svc_file" <<UNIT
[Unit]
Description=Agent Freeway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_ROOT}/node_modules/agent-freeway
EnvironmentFile=-${HOME}/.agent-freeway/.config
Environment=PATH=${BIN_DIR}:%h/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=${WRAPPER_PATH} start
Restart=always
RestartSec=5
StandardOutput=append:${LOG_PATH}
StandardError=append:${LOG_PATH}

[Install]
WantedBy=default.target
UNIT

  systemctl --user daemon-reload
  systemctl --user enable agent-freeway

  if systemctl --user is-active --quiet agent-freeway 2>/dev/null; then
    systemctl --user restart agent-freeway
    SERVICE_READY=1
    echo "  systemd service restarted (upgrade)"
  elif systemctl --user start agent-freeway 2>/dev/null; then
    SERVICE_READY=1
    echo "  systemd service started"
  else
    echo "  systemd service installed: ${svc_file}"
    echo "  Start with: systemctl --user start agent-freeway"
  fi
  echo "  Logs:       tail -f ${LOG_PATH}"
}

install_launchd() {
  local plist_dir="${HOME}/Library/LaunchAgents"
  local legacy_label="com.ticlawk.agent-freeway"
  local launchd_label="agent-freeway"
  local plist_file="${plist_dir}/${launchd_label}.plist"
  mkdir -p "$plist_dir"

  cat > "$plist_file" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${launchd_label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${WRAPPER_PATH}</string>
    <string>start</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${INSTALL_ROOT}/node_modules/agent-freeway</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_PATH}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${BIN_DIR}:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>
PLIST

  launchctl bootout "gui/$(id -u)/${legacy_label}" 2>/dev/null || true
  launchctl bootout "gui/$(id -u)/${launchd_label}" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist_file"
  SERVICE_READY=1
  echo "  launchd service installed: ${plist_file}"
  echo "  Start with: launchctl kickstart -k gui/$(id -u)/${launchd_label}"
  echo "  Logs:       tail -f ${LOG_PATH}"
}

case "$OS" in
  Linux)
    install_systemd
    ;;
  Darwin)
    install_launchd
    ;;
  *)
    echo
    echo "  No auto-start configured for ${OS}."
    echo "  Run manually: agent-freeway start"
    ;;
esac

echo

if [[ ":$PATH:" != *":${BIN_DIR}:"* ]]; then
  echo "${BIN_DIR} is not on your PATH."
  echo "Add this to your shell profile, then open a new shell:"
  echo "  ${PROFILE_HINT}"
  exit 0
fi

if [[ "${SERVICE_READY}" == "1" ]]; then
  echo "Ready:"
  echo "  agent-freeway health"
else
  echo "Next:"
  echo "  systemctl --user start agent-freeway"
  echo "  agent-freeway health"
fi
