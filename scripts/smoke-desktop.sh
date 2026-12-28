#!/bin/bash
# Run only on a test Mac or a disposable runner with no other board process.
set -euo pipefail
cd "$(dirname "$0")/.."
app=${1:?provide a path to the packaged .app}
exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
# The read-only stdio bridge can outlive the board. It never starts a WebView.
for pid in $(pgrep -x "$(basename "$exe")" || true); do
  command_line=$(ps -ww -p "$pid" -o args= || true)
  case "$command_line" in
    "/Applications/JAB.app/Contents/MacOS/jab mcp"|"$HOME/Applications/JAB.app/Contents/MacOS/jab mcp") continue ;;
  esac
  echo 'A board process already exists. Use a clean test account.' >&2
  exit 1
done
python3 - "$exe" <<'PY'
import os, pathlib, sqlite3, subprocess, sys, tempfile, time
with tempfile.TemporaryDirectory(prefix='board-smoke-') as home:
    root = pathlib.Path(home)
    for folder in ['gh', '.codex', '.chatgpt-business/codex', 'bin', 'tmp']:
        (root / folder).mkdir(mode=0o700, parents=True)
    env = dict(HOME=home, CFFIXED_USER_HOME=home, TMPDIR=home+'/tmp/',
               JAB_DATA_DIR=home+'/data', GH_CONFIG_DIR=home+'/gh', PATH=home+'/bin')
    exe = os.path.abspath(sys.argv[1])
    state = root / '.codex/state_1.sqlite'
    business = root / '.chatgpt-business/codex/state_1.sqlite'
    db_path = root / 'data/board.sqlite'

    def initialize(path):
        with sqlite3.connect(path) as source:
            source.executescript("""CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source,name);
                INSERT INTO threads VALUES ('demo',unixepoch(),unixepoch(),'cli',0,'user','Verify layout');""")

    initialize(state)
    # Simulate an unavailable second store, then recover it while the window stays open.
    initialize(business)
    broken = business.with_name('state_2.sqlite')
    broken.write_bytes(b'invalid synthetic database')
    saved = None
    for attempt in range(2):
        app = subprocess.Popen([exe], env=env, cwd=home)
        try:
            for tick in range(20 if attempt == 0 else 8):
                time.sleep(0.5)
                if app.poll() is not None:
                    sys.exit(f'Board exited early with status {app.returncode}')
                for cmd in (['/usr/sbin/lsof','-nP','-a','-p',str(app.pid),'-iTCP','-sTCP:LISTEN'],
                            ['/usr/bin/pgrep','-P',str(app.pid),'-fl','node|server|connector|jab']):
                    if subprocess.run(cmd).returncode != 1:
                        sys.exit('Unexpected listener, backend child or inspection failure')
                if tick == 6 and attempt == 0:
                    subprocess.run([exe],env=env,cwd=home,check=True,timeout=8)
                    broken.unlink()
                    with sqlite3.connect(state) as source:
                        source.execute("UPDATE threads SET name='Updated example'")
            if not db_path.is_file():
                sys.exit('Board did not initialize its isolated database')
            with sqlite3.connect(db_path) as db:
                if db.execute("SELECT value FROM browser_preferences_meta WHERE key='legacy-imported'").fetchone() != ('1',):
                    sys.exit('WebView preference IPC failed')
                tasks = db.execute("SELECT instance_id,json_extract(payload,'$.title'),id FROM tasks ORDER BY instance_id").fetchall()
                if [row[:2] for row in tasks] != [('business','Verify layout'),('personal','Updated example')]:
                    sys.exit('Profile recovery or live update failed')
                if tasks[0][2] == tasks[1][2] or (saved and tasks != saved):
                    sys.exit('Task identity changed across profiles or restart')
                saved = tasks
        finally:
            if app.poll() is None:
                app.terminate()
                try:
                    app.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait()
PY
