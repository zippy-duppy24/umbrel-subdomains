"""Local end-to-end test against real Umbrel apps, using a throwaway internal CA.

Usage: PATH=<dir with caddy>:$PATH python3 test/local.py
Reads only: it sends plain GETs and one deliberately invalid login handoff.
"""
import json, os, shutil, subprocess, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T = tempfile.mkdtemp(prefix="subtest-")
D = "example.duckdns.org"
IP = "127.0.0.2"
os.makedirs(f"{T}/data/detected"); os.makedirs(f"{T}/run")


def install(app, name, port):
    os.makedirs(f"{T}/apps/{app}")
    open(f"{T}/apps/{app}/umbrel-app.yml", "w").write(f"id: {app}\nname: {name}\nport: {port}\n")


install("immich", "Immich", 2283); install("store-qbit", "qBittorrent", 8094)
env = {**os.environ, "DATA_DIR": f"{T}/data", "RUN_DIR": f"{T}/run", "LAN_IP": IP, "SETTINGS_BIND": "127.0.0.1",
       "SETTINGS_PORT": "18099", "INTERNAL_TLS": "1", "DISABLE_TAILSCALE": "1",
       "APPS_DIR": f"{T}/apps", "OUT_FILE": f"{T}/data/detected/apps.json", "SCAN_MS": "1000", "DETECT_MS": "1000"}
log = open(f"{T}/log", "w")
p = subprocess.Popen(["node", f"{ROOT}/image/server.mjs"], env=env, stdout=log, stderr=log)

det = subprocess.Popen(["node", f"{ROOT}/image/detect.mjs"], env=env, stdout=log, stderr=log)


def get(url, *extra):
    ports = [80, 443, 2000, 8094]
    resolve = [x for port in ports for x in ("--resolve", f"{url.split('/')[2].split(':')[0]}:{port}:{IP}")]
    r = subprocess.run(["curl", "-sk", "-m", "10", "-o", "/dev/null", "-w", "%{http_code} %{redirect_url}", *resolve, url, *extra],
                       capture_output=True, text=True)
    print(url, "->", r.stdout)


try:
    time.sleep(2)
    req = urllib.request.Request("http://127.0.0.1:18099/api/config", json.dumps({"domain": "example", "apps": []}).encode(),
                                 {"content-type": "application/json"})
    print("save:", urllib.request.urlopen(req, timeout=20).read().decode())
    time.sleep(6)
    get(f"https://jellyfin.{D}/")
    print("installing jellyfin"); install("jellyfin", "Jellyfin", 8096); time.sleep(8)
    get(f"https://immich.{D}/")
    get(f"https://jellyfin.{D}/")
    get(f"https://qbittorrent.{D}/")
    get(f"https://nope.{D}/")
    get(f"http://immich.{D}/x")
    get(f"https://qbittorrent.{D}:2000/app-auth/?origin=host&app=qbittorrent&path=%2F")
    get(f"https://qbittorrent.{D}:8094/foo")
    get(f"https://qbittorrent.{D}:8094/umbrel_/api/v1/auth/handoff", "-d", "handoff=bogus&r=/")
    print("state:", urllib.request.urlopen("http://127.0.0.1:18099/api/state", timeout=20).read().decode()[-330:])
finally:
    det.terminate(); p.terminate()
    p.wait(10)
    lines = [l[:260] for l in open(f"{T}/log") if '"level":"error"' in l or "Error" in l or "settings on" in l]
    print("log:", *lines[:10], sep="\n")
    shutil.rmtree(T)
