// Finds installed apps by reading each app's umbrel-app.yml. Runs in its own
// container without network access; app data is mounted read-only. Only the app
// id, name and port are passed on.
import fs from 'node:fs'
import {parseManifest} from './lib.mjs'

const APPS = process.env.APPS_DIR ?? '/apps'
const OUT = process.env.OUT_FILE ?? '/out/apps.json'
let last

function scan() {
  try {
    const found = []
    for (const id of fs.readdirSync(APPS).sort()) {
      let text
      try { text = fs.readFileSync(`${APPS}/${id}/umbrel-app.yml`, 'utf8') } catch { continue }
      const app = parseManifest(id, text)
      if (app) found.push(app)
    }
    const next = JSON.stringify(found)
    if (next === last) return
    fs.writeFileSync(`${OUT}.tmp`, next)
    fs.renameSync(`${OUT}.tmp`, OUT)
    last = next
    console.log(`found ${found.length} apps`)
  } catch (e) { console.error(`scan failed: ${e.message}`) }
}
scan()
setInterval(scan, Number(process.env.SCAN_MS ?? 30000))
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))
