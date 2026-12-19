#!/bin/sh
# Genera il certificato dell'SP solo se manca. Con il volume `spid-certs` resta lo stesso
# tra rebuild e riavvii: il metadata che l'IdP ha gia' letto non cambia.
set -eu

# Fail-fast: senza questi valori l'adapter partirebbe con default sbagliati (localhost, segreto vuoto).
# Compose li legge per interpolazione: vanno passati con --env-file.
: "${SPID_INTERNAL_SECRET:?SPID_INTERNAL_SECRET mancante (docker compose --env-file server/.env)}"
: "${PUBLIC_BASE_URL:?PUBLIC_BASE_URL mancante (docker compose --env-file server/.env)}"
export ORG_URL="${PUBLIC_BASE_URL%/}/spid"

CERT="${METADATA_PUBLIC_CERT:-./certs/cert.pem}"
KEY="${METADATA_PRIVATE_CERT:-./certs/key.pem}"

if [ ! -s "$CERT" ] || [ ! -s "$KEY" ]; then
  echo "Genero il certificato dell'SP in $CERT"
  mkdir -p "$(dirname "$CERT")" "$(dirname "$KEY")"
  openssl req -nodes -new -x509 -sha256 -days 3650 -newkey rsa:2048 \
    -subj "/C=IT/ST=State/L=City/O=Acme Inc. /OU=IT Department/CN=spid-express.selfsigned.example" \
    -keyout "$KEY" -out "$CERT"
fi

# Da root a `node`: i volumi gia' esistenti hanno la chiave di root (0600), quindi prima si cambia il proprietario.
if [ "$(id -u)" = 0 ]; then
  chown node:node "$CERT" "$KEY"
  exec su-exec node "$0" "$@"
fi

# Il metadata dell'IdP di test si legge una sola volta, all'avvio (un fallimento viene ignorato e /login risponde 505).
# In staging passa dal tunnel (SPID_TESTENV_URL=https://spid-test.<dominio>): si aspetta fino a 90 s che risponda.
if [ -n "${SPID_TESTENV_URL:-}" ]; then
  node -e '
    const u = process.env.SPID_TESTENV_URL.replace(/\/$/, "") + "/metadata";
    const lib = u.startsWith("https") ? require("https") : require("http");
    let n = 0;
    function retry() {
      if (++n >= 30) { console.log("IdP di test non raggiungibile, avvio comunque: " + u); process.exit(0); }
      setTimeout(tryOnce, 3000);
    }
    function tryOnce() {
      let done = false;
      const once = (f) => (...a) => { if (!done) { done = true; f(...a); } };
      const next = once(retry);
      const req = lib.get(u, { rejectUnauthorized: false, timeout: 5000 }, (r) => {
        r.resume();
        if (r.statusCode === 200) { console.log("IdP di test pronto: " + u); process.exit(0); }
        next();
      });
      req.on("error", next);
      req.on("timeout", () => { req.destroy(); next(); });
    }
    tryOnce();
  ' || true
fi

exec "$@"
