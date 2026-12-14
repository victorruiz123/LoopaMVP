#!/bin/bash
#
# Rullar ut på Oracle-maskinen. KÖRS PÅ SERVERN, inte på din dator:
#
#   ssh <oracle>
#   cd /opt/loopa && ./deploy/rulla-ut.sh
#
# VARFÖR SKRIPTET FINNS. Utrullningen var tre steg som gjordes för hand, och den 6 september
# hade två av dem glidit isär: web/dist var byggt från senaste koden medan servern kört ett
# äldre bygge sedan veckor. Symptomen var tysta — sidorna svarade 200 och såg rätt ut i en
# webbläsare — men INGEN av SEO-injektionerna var live, /kop svarade 200 i stället för 301,
# och /sitemap.xml skickade appskalet som text/html. Google rapporterade det som ett fel i
# webbplatskartan, vilket är det sista stället man letar efter en glömd omstart.
#
# Därför gör skriptet alla stegen i ordning OCH kontrollerar efteråt att servern faktiskt kör
# det den just hämtade. En utrullning som inte går att verifiera är en utrullning man tror på.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

TJANST=${TJANST:-loopa-server}
PORT=${PORT:-8799}

steg() { printf '\n\033[1m→ %s\033[0m\n' "$1"; }
fel()  { printf '\033[31m✗ %s\033[0m\n' "$1" >&2; exit 1; }

# ── 1. Hämta koden ──────────────────────────────────────────────────────────
#
# Lokala ändringar stoppar utrullningen i stället för att skrivas över. En redigering gjord
# direkt på servern är nästan alltid en felsökning någon glömt att ta med hem, och att tyst
# kasta den är värre än att stanna.
steg "Hämtar koden"
if [ -n "$(git status --porcelain)" ]; then
  git status --short
  fel "Arbetsträdet på servern är smutsigt. Ta hand om ändringarna ovan först."
fi

FORE=$(git rev-parse HEAD)
git pull --ff-only
EFTER=$(git rev-parse HEAD)

if [ "$FORE" = "$EFTER" ]; then
  echo "Redan på $(git rev-parse --short HEAD) — inget nytt att hämta."
else
  echo "$(git rev-parse --short "$FORE") → $(git rev-parse --short "$EFTER")"
fi

# ── 2. Beroenden, men bara när de ändrats ───────────────────────────────────
#
# npm install på varje utrullning kostar minuter för ingenting. Låsfilerna säger när det
# faktiskt behövs. Vid första körningen (FORE = EFTER) hoppas kontrollen över.
steg "Beroenden"
if [ "$FORE" != "$EFTER" ] && ! git diff --quiet "$FORE" "$EFTER" -- server/package-lock.json server/package.json; then
  echo "server: låsfilen ändrad, installerar"
  npm --prefix server ci
else
  echo "server: oförändrad"
fi
if [ "$FORE" != "$EFTER" ] && ! git diff --quiet "$FORE" "$EFTER" -- web/package-lock.json web/package.json; then
  echo "web: låsfilen ändrad, installerar"
  npm --prefix web ci
else
  echo "web: oförändrad"
fi

# ── 2b. Blockets webbläsare ─────────────────────────────────────────────────
#
# `npm ci` hämtar paketet playwright men INTE Chromium — den hämtas av `playwright install`, som
# ingen körde på servern. Blocket-roboten föll då redan i första steget, med "Executable doesn't
# exist", och det syntes bara som status "error" på jobbet i panelen.
#
# Sökvägen sätts uttryckligen, och samma sökväg står i deploy/oracle/loopa-server.service. Utan
# den hamnar webbläsaren i hemkatalogen hos den som råkar köra skriptet, och tjänsten — som kör som
# opc — letar i sin. Installationen är en no-op när rätt version redan finns.
#
# Provstarten är själva kontrollen: ett paket som laddats ner men saknar systembibliotek startar
# inte, och det ska stoppa utrullningen här — inte visa sig som ett trasigt jobb i morgon. Listan
# över bibliotek finns i deploy/oracle/chromium-beroenden.sh.
steg "Blockets webbläsare"
export PLAYWRIGHT_BROWSERS_PATH=/opt/loopa/ms-playwright
(cd server && npx playwright install chromium)
node -e "require('./server/node_modules/playwright').chromium.launch({args:['--no-sandbox']}).then(b=>{console.log('✓ Chromium startar');return b.close()})" \
  || fel "Chromium startar inte. Kör: sudo ./deploy/oracle/chromium-beroenden.sh — och försök igen."

# ── 3. Frontend ─────────────────────────────────────────────────────────────
#
# Servern skickar web/dist (static.ts). Utan det här steget serveras gårdagens gränssnitt av
# dagens server, vilket är exakt den halva glidningen som gömde felet i september.
steg "Bygger frontend"
npm --prefix web run build

# ── 4. Servern ──────────────────────────────────────────────────────────────
#
# Ingen byggning: tjänsten kör `tsx src/server.ts` mot källkoden (se loopa-server.service).
# Omstarten är alltså det enda som får den att läsa den nya koden — och det är det steg som
# glömdes bort.
steg "Startar om $TJANST"
sudo systemctl restart "$TJANST"

# ── 5. Kontrollen ───────────────────────────────────────────────────────────
#
# Mot 127.0.0.1 och inte mot app.loopa.nu: här prövas SERVERN, och ett svar via Cloudflare
# kan komma ur deras cache eller från deras egna regler. Den publika kontrollen kommer sist,
# och den prövar en annan sak.
steg "Väntar på att servern svarar"
for i in $(seq 1 30); do
  if curl -sf -o /dev/null "http://127.0.0.1:$PORT/butik"; then break; fi
  [ "$i" = 30 ] && fel "Servern svarar inte på port $PORT. Läs: journalctl -u $TJANST -n 50"
  sleep 1
done
echo "Servern svarar."

steg "Kontrollerar att den kör den nya koden"
BRISTER=0

# Webbplatskartan MÅSTE vara XML. Är den text/html föll förfrågan igenom till appskalet, vilket
# betyder att rutten inte finns i koden som kör — alltså att omstarten inte tog.
# GET och inte HEAD. Rutterna är skrivna `req.method === "GET"` (server.ts), så en HEAD-förfrågan
# faller igenom till 404 i JSON — kontrollen hade underkänt även en helt korrekt utrullning.
# `-o /dev/null` kastar kroppen; `-D -` behåller huvudena.
TYP=$(curl -s -o /dev/null -D - "http://127.0.0.1:$PORT/sitemap.xml" | tr -d '\r' | awk -F': ' 'tolower($1)=="content-type"{print $2}')
case "$TYP" in
  application/xml*) echo "✓ /sitemap.xml svarar $TYP" ;;
  *) echo "✗ /sitemap.xml svarar '$TYP', väntade application/xml"; BRISTER=1 ;;
esac

# Sidhuvudet injiceras på servern (seo.ts). Saknas canonical kör servern gammal kod, oavsett
# vad git säger — det var precis så den gamla utrullningen såg ut.
if curl -s "http://127.0.0.1:$PORT/butik" | grep -q 'rel="canonical"'; then
  echo "✓ /butik bär sitt sidhuvud"
else
  echo "✗ /butik saknar canonical — SEO-injektionen kör inte"; BRISTER=1
fi

if [ "$(curl -so /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/kop")" = "301" ]; then
  echo "✓ /kop omdirigerar"
else
  echo "✗ /kop omdirigerar inte"; BRISTER=1
fi

# Kampanjlänkarna (server/src/data/kampanjer.ts). En okänd kod ska ge 302 till roten — svarar
# servern 200 med appskalet i stället finns vägen inte i koden som kör.
if [ "$(curl -so /dev/null -w '%{http_code} %{redirect_url}' "http://127.0.0.1:$PORT/k/xxxxx")" = "302 http://127.0.0.1:$PORT/" ]; then
  echo "✓ /k/KOD svarar"
else
  echo "✗ /k/KOD svarar inte som kampanjlänk"; BRISTER=1
fi

[ "$BRISTER" = 0 ] || fel "Servern kör inte den kod som just hämtades. Läs: journalctl -u $TJANST -n 50"

# ── 6. Vägen ut, genom Cloudflare ───────────────────────────────────────────
#
# Egen kontroll, för det är en ANNAN fråga: servern kan vara helt rätt medan Cloudflare svarar
# i dess ställe. Deras hanterade robots.txt gör just det — den fångar adressen innan den når
# hit, och vår egen fil syns då aldrig utåt hur rätt den än är.
steg "Kontrollerar den publika vägen"
PUBLIK=${PUBLIK:-https://app.loopa.nu}
# -L följer omdirigeringar. Utan den mätte kontrollen fel sak så fort en domänflytt pågick: den
# gamla domänen svarar 301 och grepet såg en tom kropp, vilket rapporterades som en saknad
# Sitemap-rad — ett larm om ett fel som inte fanns.
if curl -sL --max-time 20 "$PUBLIK/robots.txt" | grep -qi '^sitemap:'; then
  echo "✓ $PUBLIK/robots.txt pekar ut webbplatskartan"
else
  echo "⚠ $PUBLIK/robots.txt saknar Sitemap-rad."
  echo "  Cloudflare serverar troligen sin egen robots.txt. Stäng av den hanterade filen"
  echo "  (Cloudflare → Settings → Content Signals / robots.txt) så tar vår egen över."
fi

# Kampanjlänkarna når servern bara om Cloudflare-routern äger /k/* — en rutt i
# deploy/cloudflare/wrangler.toml som INTE rullas ut av det här skriptet. Saknas den svarar
# marknadssajten och skickar besökaren till /company: varje affisch och varje Instagram-länk leder
# då fel, och mätningen ser ingenting. Därför prövas vägen utifrån.
MARKNAD=${MARKNAD:-https://loopa.nu}
KAMPANJ=$(curl -s -o /dev/null --max-time 20 -w '%{http_code} %{redirect_url}' "$MARKNAD/k/xxxxx")
case "$KAMPANJ" in
  "302 $MARKNAD/") echo "✓ $MARKNAD/k/KOD når servern" ;;
  *)
    echo "⚠ $MARKNAD/k/KOD når inte servern (svarade: $KAMPANJ)."
    echo "  Cloudflare-rutten för kampanjlänkarna saknas. Lägg den i Cloudflare (loopa-router → Domains & Routes)"
    echo "  eller kör på en dator med wrangler — men FÖRST: cd deploy/cloudflare && node kolla-rutter.mjs --live"
    echo "  (en deploy från en kopia som släpar efter live skriver över live-koden och tar bort rutter)."
    ;;
esac

# ALLA appens API-rutter, inte bara /k/. 2026-11-19 saknades /api/serpapi/* live: loopa.nu/api/serpapi/status
# svarade marknadssajtens HTML, webben läste det som "SerpApi av" och uppladdningen föll tyst tillbaka på
# den gamla identifieringen. Servern var rätt rullad och nyckeln satt — och inget syntes i serverloggen,
# för förfrågan nådde aldrig hit. Kontrollen begär varje /api/-rutt i wrangler.toml utifrån och slår larm
# om någon får text/html. Bara en varning: själva utrullningen av SERVERN är då rätt.
if command -v node >/dev/null 2>&1 && [ -f deploy/cloudflare/kolla-rutter.mjs ]; then
  # Utskriften fångas först: med `set -o pipefail` skulle skriptets egen exit 1 annars göra att en
  # pipeline med träff i grep räknades som "inga brister" — ett falskt grönt på precis det som ska fångas.
  ROUTER=$(MARKNAD="$MARKNAD" node deploy/cloudflare/kolla-rutter.mjs || true)
  if echo "$ROUTER" | grep -E '^(✗|\?|⚠)'; then
    echo "⚠ Cloudflare-routern har brister (se ovan). Läs deploy/cloudflare/wrangler.toml, överst."
  else
    echo "✓ Alla API-rutter når servern via $MARKNAD"
  fi
else
  echo "⚠ Hoppar över routerkontrollen (node eller deploy/cloudflare/kolla-rutter.mjs saknas)."
fi

printf '\n\033[32m✓ Utrullat: %s\033[0m\n' "$(git rev-parse --short HEAD)"
