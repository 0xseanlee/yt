#!/bin/sh
# Install DWN Google-authorized API on Pi; does not enable/start it.
set -eu
D="$HOME/.local/share/dwn"
R="https://raw.githubusercontent.com/0xseanlee/yt/main/pi"
test -s "$D/engine.py" || { echo "Missing existing engine.py" >&2; exit 1; }
test -x "$D/venv/bin/python" || { echo "Missing downloader venv" >&2; exit 1; }
mkdir -p "$D" "$D/logs" "$D/cache" "$HOME/.config/systemd/user"
umask 077
curl -fLsS "$R/gateway.py" -o "$D/gateway.py.tmp"
"$D/venv/bin/python" -m py_compile "$D/gateway.py.tmp"
mv "$D/gateway.py.tmp" "$D/gateway.py"
"$D/venv/bin/python" -m pip install 'google-auth>=2.0' 'requests>=2.0'
if [ ! -f "$D/api.env" ]; then
cat > "$D/api.env" <<'ENV'
DWN_ADMIN_EMAIL=
DWN_GOOGLE_CLIENT_ID=
DWN_PUBLIC_API=
DWN_ALLOWED_ORIGIN=https://0xseanlee.github.io
DWN_HOST=127.0.0.1
DWN_PORT=0
ENV
fi
chmod 600 "$D/api.env"
cat > "$HOME/.config/systemd/user/dwn-api.service" <<'UNIT'
[Unit]
Description=DWN authenticated download API
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/.local/share/dwn
EnvironmentFile=%h/.local/share/dwn/api.env
ExecStart=%h/.local/share/dwn/venv/bin/python -u %h/.local/share/dwn/gateway.py
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
echo "DWN API installed but NOT started."
echo "Fill $D/api.env, then start: systemctl --user enable --now dwn-api.service"
echo "The selected listening port will be in $D/api.port (OS-assigned)."
