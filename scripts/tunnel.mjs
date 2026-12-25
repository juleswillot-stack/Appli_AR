// Essai immédiat sur l'iPhone : sert la version compilée (dist/) et ouvre un tunnel HTTPS
// temporaire (Cloudflare, sans compte). L'adresse, aléatoire, cesse de marcher avec Ctrl+C.
// Le tunnel ne transporte que les fichiers de l'application : aucune image de la caméra.
import { spawn } from 'node:child_process';
import { get } from 'node:http';

const PORT = 4173;
const LOCAL = `http://localhost:${PORT}`;
const children = [];

const windows = process.platform === 'win32';

/** `shell` : indispensable pour npx sous Windows. `detached` : groupe à part, arrêté en entier. */
function run(command) {
  const child = spawn(command, { shell: true, detached: !windows, stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  return child;
}

function stop(code) {
  for (const c of children) {
    if (windows) spawn('taskkill', ['/pid', String(c.pid), '/t', '/f']);
    else {
      try {
        process.kill(-c.pid, 'SIGTERM');
      } catch {
        // Déjà terminé.
      }
    }
  }
  process.exitCode = code;
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    const ok = await new Promise((resolve) => {
      get(LOCAL, (r) => {
        r.resume();
        resolve(r.statusCode === 200);
      }).on('error', () => resolve(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const server = run(`npx vite preview --port ${PORT} --strictPort`);
server.stderr.pipe(process.stderr);
server.on('exit', (code) => {
  if (code) {
    console.error(`\nLe port ${PORT} est peut-être déjà utilisé : ferme l'autre fenêtre, puis relance.`);
    stop(1);
  }
});
if (!(await waitForServer())) {
  console.error('Le serveur local ne répond pas.');
  stop(1);
} else {
  console.log('\nOuverture du tunnel HTTPS…');
  const tunnel = run(`npx --yes cloudflared@0.9.0 tunnel --url ${LOCAL}`);
  let log = '';
  let found = false;
  const read = (chunk) => {
    log = (log + chunk).slice(-8000);
    const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log)?.[0];
    if (!url || found || url.includes('//api.')) return;
    found = true;
    // Simple confort : code à scanner avec l'appareil photo de l'iPhone.
    const qr = run('npx --yes qrcode-terminal@0.12.0');
    qr.stdin.end(`${url}\n`);
    qr.stdout.pipe(process.stdout);
    qr.on('exit', () => {
      console.log(`\n  Sur l'iPhone, scanne ce code ou ouvre dans Safari :\n\n    ${url}\n`);
      console.log(`  Avec les mesures à l'écran :\n\n    ${url}/?debug=1\n`);
      console.log('  L’adresse peut mettre 10 à 20 secondes à répondre. Ctrl+C pour tout arrêter.\n');
    });
  };
  tunnel.stdout.on('data', read);
  tunnel.stderr.on('data', read);
  tunnel.on('exit', () => {
    if (!found) console.error(`Le tunnel ne s'est pas ouvert. Détails :\n${log}`);
    stop(found ? 0 : 1);
  });
}
