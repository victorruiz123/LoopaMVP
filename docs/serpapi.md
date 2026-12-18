# Identifiering via Googles AI-läge (SerpApi)

Från 2026-11-09 identifieras möbeln i säljarflödet av **Googles AI-läge**, som Loopas **server** frågar via SerpApi (`engine=google_ai_mode`). Det är samma frågor, samma flöde och samma kort som det lokala Electron-skalet använder (ett internt testverktyg som inte ligger i repot), men utan att någon behöver ha skalet: servern frågar, webbläsaren behöver inget annat än den vanliga webben. Skickbedömning, pris och annons körs som vanligt efter identifieringen.

Den äldre identifieringen (servern frågar Gemini med webbsök själv, `runIdentify`) finns kvar som **reserv**: den tar över på uppladdningar där SerpApi-flödet inte är på (se *När flödet är på*), och bakom knapparna "Hitta fler" / "Försök igen" på väljarskärmen.


## Flödet

1. **Uppladdningen.** Webben frågar servern `GET /api/serpapi/status`. Är svaret `enabled: true` lägger den in bryggen `web/src/lib/serpApiBridge.ts` (som annars bara Electron-skalet ger via `window.loopaApp`) och märker jobbet som externt. Skickbedömningen (video, skador) och identifieringen körs parallellt, som förut.
2. **Bilden.** Omslagsbilden läggs ut på `/api/serpapi/img/<24 slumpbyte>.jpg` i en halvtimme; SerpApi hämtar den därifrån (`image_url`). Innan en betald fråga går iväg hämtar servern adressen själv (upp till fem försök) och avbryter om den inte går att nå.
3. **Frågorna** står i `server/src/serpapi/prompts.ts`, en genererad fil: den är ett mekaniskt utdrag ur skalets `main.js` (lokalt verktyg), så att frågorna är ord för ord samma som där. `tests/serpapi.test.ts` jämför dem med `main.js` när den filen finns och hoppar annars över jämförelsen. Fråga 1 med bilden, och inget mer före valet: AI-läget väljer själv de fyra förslag det tror mest på och vi ber aldrig om fler i efterhand (2026-12-12; uppföljningsfrågan "fler förslag" är borttagen, `MORE_PROMPT` står kvar i filen bara som skalets utdrag). Därefter måttfrågan **efter att säljaren valt modell** (samma samtal, två försök). **Storleken står i modellnamnet** (`server/src/storlek.ts`): AI-läget ombeds skriva "Zyl Puff Ø70 cm", "Djursholm 3-sits" eller "Impulse (Bred)" när modellen finns i flera storlekar, och får ta flera storlekar av samma modell bland de fyra förslagen. Namnet är kortets nyckel hela vägen; allt som letar sidor och bilder läser namnet UTAN storlek (`basnamn`), och storlekar av samma modell delar en bildsökning.
4. **Korten** byggs av servern ur svaret (samma kod som för skalet: `applyExternalIdentification`). Väljarskärmen väntar i laddningsskärmen tills bilderna är klara (tak 90 s).
5. **Referensbilderna** (`server/src/lankbilder.ts` och `server/src/referensbild.ts`), kedjan **L (A, sedan M) → C → B**:
   - **L** (gratis, steg A och M): länkarna AI-läget redan gav (källistan och adresser i svarets text), alla för modellen och inte bara en. Startar när svaret kommer och körs medan översättningen till kort pågår (`forvarmLankbilder`), så att bilderna oftast är klara när korten är det. Resultatet cachas per jobb på exakt samma indata.
     - **A**, produktsidan först: bara om länken är en riktig produktsida (modellens namn i sökvägen, procentkodade åäö avkodade; inte startsida, kategori, kollektion, annons, prisjämförare, tillbehör eller annan typ) och sidan visar märket OCH modellen. Sidans bilder (JSON-LD, og:image, twitter:image) hämtas och ett jämförande Gemini-val tar den bästa. Bredden på bilden: soffa, bord och säng (naturligt breda) prövas som original (vitt utfyllt till 4:3, bredd/höjd ≤ 2,6), övriga mot bannerspärren (≤ 1,75).
     - **M**, annonssidan sedan (utgångna modeller utan katalogbild): en annons eller auktion (Auctionet, Blocket, Tradera, Sellpy, Vinted …) där märket OCH modellen står i adressen eller titeln; det jämförande valet tillåter då ett vanligt foto (`marknad`) men kräver samma typ och en möbel som syns tydligt. M skrivs aldrig i registret.
   - **C**: Googles bildsök via SerpApi ("märke modell typ produktbild framifrån"). Regler först (märket på raden, ingen prisjämförare, ingen annons, rätt typ), därefter ett jämförande Gemini-val bland högst fem.
   - **B** sist: Gemini med webbsök (≈0,3 kr per modell), bara för modeller som fortfarande saknar bild när appens slutgiltiga lista kommit; upp till tre alternativ i ett anrop; tas bara emot om märket OCH modellen står i bildens eller sidans adress. Annars **"Ingen bild"** — hellre ingen bild än fel bild.
   - **Kategorigrinden** (`server/src/kategorigrind.ts`) sitter i `valjBland`, där alla steg (A, M, C, B) passerar, och i bildtestets Googlerader: en bild får aldrig vara en annan SORTS möbel än kandidatens (se avsnittet nedan).
   - Registret (`register.v6.json`, nyckel `märke|modell|g:<undertyp|typ>`) slås upp först och fylls på med bilder som klarat kontrollerna, och bara för kandidater vars kategori är känd. UI:t säger att bilderna visar modellen, inte exakt den variant som väljs i nästa steg.

## När flödet är på

`serpApiEnabled()` (`server/src/serpapi/session.ts`) avgör, och webben frågar vid **varje** uppladdning. Flödet är på när **alla** stämmer:

- `SERPAPI_API_KEY` är satt,
- en publik adress för bilden går att få fram (`SERPAPI_PUBLIC_URL`, annars `LOOPA_PUBLIC_URL`; `https://loopa.nu` översätts till `https://app.loopa.nu`, eftersom servern nås där och `/api/serpapi/img/` inte är en av Workerns rutter),
- `LOOPA_SERPAPI` inte är `0` (avstängning utan att ta bort nyckeln),
- dygnstaket (`SERPAPI_DAILY_CAP`) inte är nått.

Annars tar uppladdningen den vanliga vägen och säljaren märker ingenting: en saknad nyckel, ett nått tak eller `LOOPA_SERPAPI=0` ger aldrig ett felmeddelande. Orsaken står som en rad `[serpapi] flödet är av: …` i serverloggen. Lokalt (utvecklingsservern eller localhost) syns läget dessutom i panelen nere till vänster redan vid sidladdningen, tillsammans med frågorna och svaren.

Faller SerpApi-flödet **mitt i** en körning (SerpApi nere, tunnel/adress onåbar, taket nått under flödet) får säljaren väljarskärmens ärliga tomma läge med "Hitta fler" (som kör den äldre identifieringen), "Försök igen" och möjligheten att skriva modellnamnet själv.

## Sätta på i drift (Oracle)

I `server/.env` på servern:

```
SERPAPI_API_KEY=…                      # SerpApis nyckel. Aldrig i chatten, aldrig i webbläsaren.
GEMINI_API_KEY=…                       # finns redan; behövs för bildvalet (A, C) och steg B
SERPAPI_PUBLIC_URL=https://app.loopa.nu   # valfritt om LOOPA_PUBLIC_URL=https://loopa.nu (översätts), men tydligare
SERPAPI_DAILY_CAP=…                    # sökningar per dygn och serverprocess (förval 200). Sätt efter planen, se Kostnad.
```

Starta om tjänsten (`rulla-ut.sh`). Kontrollera i loggen att en uppladdning ger rader `[serpapi] prepare: bilden ligger på https://app.loopa.nu/api/serpapi/img/…` och `[serpapi] samtal … slut: … sökningar`. **Provkör en uppladdning efter utrullningen**: det som inte går att prova från en utvecklingsdator är om SerpApi når `app.loopa.nu`. Blockerar Cloudflare (bot-skydd/WAF) SerpApis hämtning av bilden svarar AI-läget utan bild; undanta då sökvägen `/api/serpapi/img/*` från bot-skyddet.

**Vanligaste orsaken till "flödet är av på loopa.nu" är inte WAF utan en saknad Worker-rutt** (2026-11-19: `loopa.nu/api/serpapi/*` låg inte i Cloudflare). Då svarar `loopa.nu/api/serpapi/status` marknadssajtens HTML (`200 text/html`) i stället för JSON, webben tolkar det som "av", och inget syns i serverloggen eftersom förfrågan aldrig når servern. Kontrollera med `curl -s -o /dev/null -w "%{content_type}" https://loopa.nu/api/serpapi/status` (ska vara `application/json`) eller `node deploy/cloudflare/kolla-rutter.mjs`, som `rulla-ut.sh` också kör. Före en Worker-deploy: `node deploy/cloudflare/kolla-rutter.mjs --live` (jämför rutter och kod mot Cloudflare, se `deploy/cloudflare/wrangler.toml` överst).

## Kostnad

- **SerpApi:** 1 kredit per sökning, AI-läget också. En identifiering med fyra namngivna förslag = 1 fråga + 2–5 bildsökningar (storlekar av samma modell delar en sökning; soffor med olika antal sitsar får var sin) + 1 måttfråga ≈ **4–7 krediter** (upp till ~8 om måttfrågan görs om). Mätt 2026-12-12 med fyra soffor: 1 fråga + 4 bildsökningar. Gratisplanen har 250 per månad ≈ 35 identifieringar; en betald plan behövs för drift. Kontrollera aktuell prislista hos SerpApi och räkna om `SERPAPI_DAILY_CAP` efter den.
- **Gemini:** bildvalet är ett anrop per modell (≈0,02 kr), steg B ≈ 0,3 kr per modell som saknar bild (medianen två sökfrågor), översättningen av AI-lägets svar ett anrop. Posterna går in i jobbets kostnadsbok som förut. **SerpApis sökningar ligger INTE i kostnadsboken** (den styr Geminis sökbudget och ska inte påverkas): de räknas per samtal i serverloggen (`[serpapi] samtal … slut`).
- **Taken:** per samtal 12 frågor / 30 bildsökningar (`SERPAPI_MAX_AI_PER_SESSION`, `SERPAPI_MAX_IMAGES_PER_SESSION`), per konto och dygn 30 samtal (`SERPAPI_MAX_SESSIONS_PER_USER`), per server och dygn `SERPAPI_DAILY_CAP`. Räknarna ligger i minnet och nollas vid omstart.

## Miljövariabler

| Variabel | Förval | Betydelse |
|---|---|---|
| `SERPAPI_API_KEY` | – | Nyckeln. Utan den är flödet av. |
| `SERPAPI_PUBLIC_URL` | `LOOPA_PUBLIC_URL` (loopa.nu → app.loopa.nu) | Adressen SerpApi hämtar bilden från. Lokalt: tunneladressen. |
| `LOOPA_SERPAPI` | på | `0` stänger av flödet (webben tar den vanliga vägen). |
| `LOOPA_SERPAPI_GAST` | (läses inte längre) | Sedan 2026-12-16 är flödet ALLTID öppet för gäster (`serpApiForGuests` i `session.ts` svarar ja), så att alla får samma, riktiga flöde. Förut var svaret nej i drift, och gäster på loopa.nu gick den vanliga vägen medan lokala tester gick via SerpApi. Kostnaden begränsas bara av `SERPAPI_DAILY_CAP`. |
| `SERPAPI_DAILY_CAP` | 200 | Sökningar per dygn och serverprocess. |
| `SERPAPI_MAX_SESSIONS_PER_USER` | 30 | Samtal per konto och dygn. |
| `SERPAPI_MAX_AI_PER_SESSION` / `SERPAPI_MAX_IMAGES_PER_SESSION` | 12 / 30 | Tak per samtal. |
| `SERPAPI_NO_CACHE` | på | `0` låter SerpApi svara ur sin timcache (inte en ny körning). |
| `SERPAPI_AI_LOCATION` | ingen | Plats för AI-läget. **Sätt den inte**: se nedan, den gav fel modell. |
| `SERPAPI_LOCATION` | `Stockholm, Sweden` | Plats för bildsökningarna (`none` = ingen). |
| `SERPAPI_FOLLOWUP_IMAGE` | av | `1` skickar bilden även med uppföljningsfrågorna (behövs inte: samtalet minns den). |
| `LOOPA_SERPAPI_LOG` / `LOOPA_SERPAPI_LOG_DIR` | av | Sparar varje sökning och svar som JSON (utan nyckeln); 10–70 kB per svar, därför av i drift. |
| `LOOPA_REFERENCE_CHAIN` | på | `0` stänger av kedjan A → C → B (då gäller skalets bildsökning med andra försök). |
| `LOOPA_REFERENS_A_MS` / `LOOPA_REFERENS_MAX_SOK` | 20 000 / 3 | Tak för steg L (ms; heter A av hävd) och sökfrågor i steg B. |
| `LOOPA_KATEGORIGRIND` | på | `0` stänger av kategorigrinden (`server/src/kategorigrind.ts`). Nödbroms: grinden stänger vid osäkerhet, så en Gemini som ligger nere ger "ingen bild" i stället för en gissning. |
| `LOOPA_VARIANTGRIND` | på | `0` stänger av variantgrinden (`server/src/variantgrind.ts`). För soffor måste bildens källa (rubrik, adress, filnamn) säga kortets antal sitsar och inget annat utförande (hörnsoffa, divan, bäddsoffa); annars visas ingen bild. |
| `LOOPA_FORSLAGSREGEL` | på | `0` tar bort meningarna sist i frågan till AI-läget: "Varje förslag ska vara en enda modell med ett enda tydligt modellnamn …" och "Välj själv de fyra förslag du tror mest på … skriv ut exakt vilken storlek …" (`FORSLAGSREGLER` i `server/src/serpapi/prompts.ts`). Meningarna är bara mätta i ett fåtal körningar; slå av dem om samma möbel börjar ge andra förslag än förut. Koden delar ändå upp ett "A / B" i två kort, och ett kort får inte låna bild av ett annat korts längre namn (Stockholm / Stockholm Premium). Appskalets `main.js` har inte meningen. |
| `LOOPA_AIMODE_MARKNADSLANK` | av | `1` lägger en mening till identifieringsfrågan som ber om en annonslänk när produktsida saknas (`serpapi/lankfraga.ts`). Av som förval: frågorna är mätta mot rätt modell först. Jämför före påslag. |
| `SERPAPI_ENDPOINT`, `SERPAPI_SKIP_REACHABILITY` | – | Bara för test (låtsas-SerpApi; hoppa över bildkontrollen). |

## Mätt mot riktiga svar

- **Bilden som URL fungerar** (2026-11-07, IKEA SÖDERHAMN, 10 sökningar). Ett foto av en SÖDERHAMN-soffa gav SÖDERHAMN som förslag 1 (ca 90–95 %) i tre körningar av tre. Uppföljningen minns bilden: fråga 2 och måttfrågan går med `subsequent_request_token` utan ny bild.
- **Plats (VIKTIGT):** AI-läget får `hl=sv` och `gl=se` men **ingen `location`**. Med `location=Stockholm, Sweden` (SerpApi kodar den till en `uule`) kom Sits Impulse i 0 av 7 körningar på samma foto och samma fråga, och källorna var ofta brittiska. Utan `location` kom Impulse i 5 av 5, som på webben. Bildsökningarna (`google_images`) behåller `location`. Utan `location` saknas `references` i svaret; länkarna hämtas då ur `text_blocks` (`snippet_links`).
- **Svarets form** skiljer från sidans text och normaliseras i `render.ts` (`markdownToText`): markdown-escapes, källhänvisningar `[0]`, punktmarkörer och SerpApis "References"-lista bort. Utan det hittade namnläsningen 0 förslag. Prov mot tre sparade riktiga svar: `tests/fixtures/serpapi/`.
- **Namnläsningen** läste raden "Hur säker är jag:" som ett modellnamn ("Hur"); "Hur" ligger nu i skip-listan i `main.js` (rad 101).
- **Måttfrågan** svarade 3 av 4 gånger; en gång svarade Google "Det verkar inte finnas något svar för den här sökningen" (samma beteende som skalet). Flödet försöker två gånger och faller sedan tillbaka på Loopas egen specsökning.
- **Referensbilder:** mätt på 10 modeller var Googles förstabild fel typ/märke/begagnad i 7, därför väljer reglerna och det jämförande valet i stället för förstabilden. Skarpt testat på två möbler (2026-11-09): NORDVIKEN fick rätt bild (via B), Brandon fick ingen i det testet (C hade inget att välja bland, B:s enda förslag gick inte att hämta; B tar sedan dess upp till tre alternativ — **inte omkört skarpt**).

## Latens (mätt 2026-11-25, nio lokala körningar med bildtestet på)

Ur `server/data/serpapi-log`, `server/data/research-traces` och jobbens uppgiftstider:

- **Identifieringen** (uppladdning → kort): 27–47 s. Därav AI-lägets första fråga 12–33 s (SerpApis `total_time_taken`, median ≈17 s) och översättningen till kort (`external-identify`) 10–20 s (median 11 s: 4–13 s till första token, 4–8 s att skriva ut svaret). Förberedelsen före frågan (bilden ut, möbeltypen ur fotot) 1,5–5 s.
- **Specsteget** (val av modell → annons): 82–144 s. Med bildtestet (`LOOPA_AIMODE_BILDTEST=1`) ställs ingen måttfråga, så varje annons går Loopas egen specsökning: ett Gemini-anrop med fem foton, webbsök och sidläsning på 66–129 s (tänkande 18–88 s, utskrift 12–21 s, sidläsning 5–15 s), därefter sidverifiering och annonstext 9–16 s. Utan bildtestet (2026-11-12): 28–38 s (måttfrågan ≈17 s + översättning 11–13 s + verifiering och text ≈8 s).

Åtgärdat 2026-12-08, utan att ändra vad som väljs:
- Översättningen av identifieringssvaret skriver bara ut förslagens fält (`oversattning` i `externalIdentify.ts`). Mått, material och källor blev alltid tomma (frågan ber inte om dem) och kastades efter valet; de var ≈40 % av utskriften. Finns ett avsnitt "MÅTT OCH MATERIAL" gäller hela schemat som förut. Kontrollera mot sparade svar med `npx tsx scripts/bench-oversattning.ts` (betalda anrop, se skriptets huvud).
- Bildtestets kortbilder: originalen hämtas medan svaret översätts (`forvarmGoogleBilder`), och valets två försök per modell hämtas samtidigt men väljs i samma ordning som förut.

## Kortbilder ur länkar (steg L, mätt 2026-12-09)

Provkört mot de åtta sparade svaren (29 modeller) med riktig nätverkshämtning av sidor och bilder men ett enkelt bildval i stället för Gemini (så kvaliteten av det jämförande valet är **inte** mätt här):

- Före rättningarna fick 8 av 29 modeller bild i steg A. Två saker fällde resten: procentkodade åäö i adressen (`skaft%C3%B6`, `%C3%B6land`: Skaftö, Öland, Sandö, Svanö avvisades som produktsidor) och bannerspärren (1,75), som fällde Mios soffbilder på 1200×647 (1,85).
- Efter: 18 av 29 (16 produktsida, 2 annons) på 0,05–3,5 s per svar. De övriga 11 är modeller där AI-läget inte gav någon länk (Nevada, Everyday, Gotland, SKOGSTA, HÖGVED …), sidor bakom Cloudflare-prov (stegbo.se), sidor utan bilder i og:image/JSON-LD (bonusmobler.se: bara lat-laddade bilder i en karusell med andra produkter; en allmän `<img>`-reserv hade riskerat fel möbel och bygger vi inte), döda annonser (Blocket 404) och en auktion som rätt nog avvisas för att titeln inte nämner modellen. De går vidare till C och B som förut.
- Länkarna i svaren: ungefär två av tre modeller har en produktlänk med namnet i adressen; de som saknar en är nästan alltid utgångna modeller, där AI-läget ger en auktionslänk (Auctionet) eller ingen alls. Markdownens skiljetecken ger trasiga dubblettadresser (`sit/-down/-3`, ett bakåtstreck sist): `rensaLankar` reparerar dem.

## Kategorigrinden: rätt SORTS möbel (2026-12-09)

Fältprov: kortet för Soffadirekt Stockholm (en soffa) visade en fåtölj. Märke och modellnamn stämde — butiken säljer en Stockholm i flera kategorier, och sidans titel, adress och bildnamn nämner modellen oavsett vad bilden visar. Orsaker som hittades:

1. **Märkesnamnet läste som kategori.** "Soffadirekt" innehåller "soffa", så varje titel med butiksnamnet ("Stockholm fåtölj | Soffadirekt") lästes som {fåtölj, soffa} och motsade aldrig en soffa. Modellnamn har samma fälla ("Bordeaux" → bord, "Stolpe" → stol). `utanNamn` plockar bort märke, modell och sajtnamn ur texten innan kategorin läses (steg A/M, C och bildtestet; `arProduktsida` läste förut "bord" i Bordeaux som ett bord och avvisade en riktig soffsida).
2. **Valets instruktion** sa "en soffa (inte en soffa, ett bord …)" åt en soffa: förbudslistan nämnde den egna kategorin. Nu står kategorin först, med en förklaring av gränsen (fåtölj = en person, soffa = två eller fler sitsar; undertypen "barstol" förklarad), och listan är de ANDRA kategorierna.
3. **Steg C hade tappat bildkontrollen** när kedjan kom (2026-11-09): den gamla vägen frågade en bildbedömare om huvudmotivet, den nya litade bara på valet. Steg L (A/M) och bildtestets Googlerader hade bara textregler.

Tre försvar, billigast först, och bara det sista är ett omdöme om själva bilden:

1. **Texten (gratis):** bildens filnamn, sidans titel/adress/brödsmula/JSON-LD-produktnamn. Säger de entydigt en ANNAN kategori sorteras bilden eller sidan bort före nedladdning/val. Nämns flera kategorier eller ingen avgör bilden. JSON-LD-bilder ur "relaterade/liknande" produkter räknas inte som sidans egna.
2. **Bilden:** efter valet granskas vinnaren av ett FRISTÅENDE bildomdöme (`bedomReferensbild`, ett litet anrop, cachat på innehållet, högst 8 samtidiga) vars motiv jämförs i kod med kandidatens kategori — ett fritt resonemang kan inte godkänna en fåtölj som soffa. Faller vinnaren ut görs valet om bland resten (högst tre varv). I bildtestet granskas varje bild som kan väljas, i Googles ordning.
3. **Osäkert = ingen bild**, om inte bildens egen text säger EN kategori och det är den rätta. En bedömning som inte gick att göra (tidsgräns, belastning) släpper alltså inte igenom en gissning.

Kategorin kommer från säljarens egen bild (`typFranFoto`); saknas den läses den ur svaret (`rostaTyp`) som sista utväg. Är den ändå okänd finns inget att jämföra med: grinden släpper då igenom och loggar det (`kategorin är okänd`), och bilden skrivs inte in i registret. **Registret är nytt (`register.v6.json`)**: de gamla posterna valdes utan kontrollen och gäller inte längre; modellerna letas upp på nytt vid nästa användning.

Kostnad: ett litet bildanrop per modell och källa (≈0,005 kr, cachat), plus ett nytt val bara när grinden avvisar. I loggen: rader märkta `[kategori]` ("avvisad — bilden visar fatolj, vi söker soffa") visar varje avvisad bild. Provkört i testerna (`tests/kategorigrind.test.ts`, 21 prov, bland dem ett per källa och ett mutationsprov: utan grinden faller sex av dem) och återspelat mot de åtta sparade svaren med oförändrad träffsiffra (19 av 29 modeller får bild i L, texten kastar inte ut riktiga produktsidor). Bildomdömets träffsäkerhet på riktiga bilder är **inte mätt** (kräver betalda anrop): mät den på sparade kandidatbilder av samma namn i två kategorier innan du lutar dig mot den.

## Prissättning via AI-läget (2026-12-16)

Prisförslaget (snabb / rekommenderat / högt) kommer sedan 2026-12-16 från Googles AI-läge i stället för den gamla Python-motorn. `server/src/serpapi/pris.ts` ställer EN textfråga (ingen bild, inga uppföljningar) om vad exakt den här modellen annonseras för begagnad i Sverige, med skick och skador i frågan, och läser tre tal ur en sista rad i fast format (`PRIS: snabb=…; rekommenderat=…; högt=…; nypris=…; säkerhet=…`). Rekommenderat ska vara ett rättvist pris i den LÄGRE delen av det rimliga (vi utgår från snabb försäljning), snabb ger en riktigt snabb försäljning, högt maximerar intäkten.

- **Ett oläsligt svar är aldrig ett gissat tal, men säljaren står aldrig utan pris.** `tolkaPris` kastar fortfarande ett svar utan tre tal, i fel ordning, med mer än sex gångers spann eller `PRIS: okänt`; det som händer sedan är den ALLTID-ETT-PRIS-kedjan nedan.
- **Kostnad:** en sökning är ca 0,2 kr och räknas mot dygnstaket `SERPAPI_DAILY_CAP`. I säljflödet kostar en modell som inte finns i prisminnet tre sökningar (ca 0,6 kr) första gången och därefter noll i 14 dygn (se "Jämn prissättning" nedan); det enkla läget i prisprovet kostar en sökning per fråga. Den spekulativa och den slutliga prisfrågan för samma möbel delar en beräkning.
- **Gamla motorn:** `PRICE_SOURCE=engine` använder den som förut (och faller då på kategoripriset om den inte ger något). Annars provas den bara som reserv, efter nödfrågan, när `PRICE_ENGINE_URL` är satt med flit.
- **Texten till säljaren** säger att det är en uppskattning av vad liknande möbler ANNONSERAS för — aldrig "sålda priser" och inget löfte om tid (kunskapsfilens regler).
- **Prisprovet** (`npm run prisprov` eller `starta-prisprov.cmd`, sidan `http://localhost:8800/pristest`): prova prissättningen ensam, med reglaget grönt (snabbt) till vänster och rött (långsamt) till höger, AI-lägets motivering, källor, svarstid och en historik som visar variationen mellan körningar. Startar inget annat än sig självt, svarar bara till den egna datorn och bara med `LOOPA_PRISPROV=1`. Även den vanliga servern serverar sidan på `/pristest` om den startas med den flaggan.

### Jämn prissättning: samma möbel, samma pris (2026-12-16/17)

Googles AI-läge svarar olika varje gång. Mätt: samma enkla fråga gav för Bolia Zyl Puff rekommenderat 750–1 200 kr över sex körningar (21 %). Lösningen är lagrad (`server/src/serpapi/prisminne.ts`, `estimatePrice` går via `hamtaPris`):

1. **Ett rutnät i en fråga** (`prisRutnatPrompt`): priserna för alla fyra skick i ett svar. Skicket väljer rad; "Okej skick" kan inte hamna över "Bra skick".
2. **Tre prov och median** (`PRIS_PROVTAGNINGAR`, 1–5, förval 3). Vid jämnt antal gäller det lägre mittvärdet.
3. **Minne per modell** (`PRISMINNE_DAGAR`, förval 14 dygn, fil `prisminne.jsonl`, en rad per beräkning). Nyckeln är den IDENTIFIERADE modellen (`prisNyckel`: märke + modell, gemener, utan diakriter — Poäng = POANG), inte bildernas pixlar. Samma modell ger därför samma pris oavsett vems foton som visade den, och nya foton ändrar ingenting så länge identifieringen landar på samma modell. En bildkod hade inte hjälpt mot just det fallet.
4. **En pågående beräkning per modell** delas av samtidiga frågor (spekulativt + slutligt pris, två säljare): tre sökningar, inte sex.
5. **Provens ackumulering** (`PRIS_POOL`, förval 9; `PRISMINNE_POOL_DAGAR`, förval 60): en omräkning lägger sina tre prov till de gamla i stället för att ersätta dem, så en enstaka avvikande körning inte kan flytta priset och en bestående förändring gör det efter två omräkningar. `PRIS_POOL=3` stänger av det.
6. **Reservpris** (`PRISMINNE_RESERV_DAGAR`, förval 90): misslyckas en omräkning (tak, nät, oläsligt) får det utgångna priset stå, hellre än "inget pris". "Färskt" i prisprovet har ingen reserv.

**Mätt 2026-12-17 mot riktiga svar** (fyra oberoende beräkningar à tre prov, Bolia Zyl Puff, Bra skick, rekommenderat): medianerna blev 800, 1 000, 1 000 och 850 kr (±11 %, `säkerhet=låg`, nypris 3 499). Medianen av tre jämnar alltså ut mindre än man väntar sig: proven INOM en körning låg närmare varandra än proven MELLAN körningar (de samtidiga frågorna är delvis korrelerade). Det som gör priset stabilt för säljarna är minnet (punkt 3) och ackumuleringen (5), inte medianen ensam. Två prov av 18 kom tillbaka utan svar (`Googles AI-läge hade inget svar på prisfrågan`); medianen tar de som gick. Riktig omräkning (IKEA Poäng, klockan 15 dygn fram): 3 nya + 2 äldre prov gav n=5, och dagen efter kom samma tal ur minnet utan sökning.

**Känd lucka:** samma möbel under två NAMN ("Zyl" och "Zyl Puff Ø50 cm") blir två minnen. De slås medvetet inte ihop automatiskt (ett felaktigt samgående ger fel pris på en annan möbel); `liknandeNycklar` loggar `ny modell "…" liknar sådant som redan finns` så att det går att se hur ofta det händer. Måttminnets `modellNyckel` har samma svaghet för diakriter ("Poäng" blir "poa ng"); den är orörd eftersom sparade nycklar då skulle bli oåtkomliga. Variation i SKICKET (Gemini graderar två fotoserier olika) ger en annan rad i rutnätet och ligger utanför det här.

### Spann, alltid ett pris och gränser för säljaren (2026-12-17)

**Större spann mellan rekommenderat och snabb.** Frågan ber om snabb ≈ 30 % under rekommenderat och högt ≤ ≈ 40 % över. Svaret får ändå aldrig ligga närmare än så: `justeraSpann` (pris.ts) sänker snabb till högst 70 % av rekommenderat (`PRIS_SNABB_ANDEL`) och högt till högst 140 % (`PRIS_HOGT_ANDEL`), bara nedåt, och görs vid LÄSNING (`tillSvar`), så minnet lagrar AI-lägets råa tal och ändrade andelar slår igenom direkt.

**Ett pris ALLTID** (`estimatePrice`, pricing.ts), i ordning:
1. prisminnet (14 dygn, reserv 90),
2. de tre rutnätsfrågorna,
3. **nödfrågan**: en enda sökning efter ett oläsligt/tomt svar, med "du MÅSTE ange priser … svara aldrig okänt" (`nod: true`). Säkerhet tvingas till `låg`, posten gäller ett dygn och går aldrig in i ackumuleringen. Ställs inte efter ett SerpApi-fel, tak eller nätfel (där hjälper en fråga till inte), och inte om anroparen avbrutit,
4. den gamla Python-motorn om `PRICE_ENGINE_URL` är satt,
5. **kategoripriset** (`kategoripris.ts`): en grov tabell per möbeltyp i Bra skick (fåtölj 1 000, soffa 2 500, stol 450, bord 1 000, säng 1 500, annan 700 kr) gånger skickfaktor (Nyskick 1,35 / Mycket bra 1,15 / Bra 1 / Okej 0,7). Tabellen är **egna uppskattningar, inte mätta**. Sparas aldrig i minnet.

`PriceEstimate.basis` är `"nodfraga"` eller `"kategori"` för steg 3 och 5 (annars tomt) och styr texten i `PriceScreen` ("Vi hittade inga annonser för just den här modellen, så det här är en grov uppskattning …"). En omprissättning byter aldrig ett riktigt pris mot en gissning: `repriceResult` behåller det gamla och skriver "Priset kunde inte räknas om just nu." Utan identifierad modell (`identity.model`) finns fortfarande inget pris att räkna ut och svaret är null.

**Gränser för vad säljaren får välja** (`server/src/priceLimits.ts`, speglad i `web/src/lib/priceLimits.ts`; `tests/pris-granser.test.ts` kräver att de är lika):
- **Högsta pris / startpris** ≤ max(rekommenderat, min(AI-högt, 140 % av rekommenderat)), avrundat nedåt till reglagets steg (10 kr, 50 över 6 000). Viktigast: vi vill att möblerna blir sålda.
- **Lägsta pris** ≥ max(150 kr, 60 % av snabb), avrundat uppåt till steget, men aldrig över startpriset. Loopa tar 20 % (max 1 000 kr) så ett för lågt golv gör försäljningen knappt värd att göra.
- Konstanterna (`HOGT_TAK_ANDEL`, `GOLV_ANDEL_AV_SNABB`, `GOLV_MIN_KR`) styrs inte av miljövariabler.
- **Servern vaktar**: `tillampaPrisplan` (prisstegets POST och säljguiden) svarar 400 med "Högsta pris för den här möbeln är … kr …" respektive "Lägsta pris … kr …". Adminpanelen går förbi (anropar `makePriceLadder` direkt). Efter en omprissättning dras en ännu ej startad plan in i de nya gränserna (`begransaPlan`, efter att stolspaketets pris skalats); en plan vars annons redan ligger uppe rörs inte.
- **Reglagen** (`PriceLadderPicker`): två skilda gröna→röda staplar, "Högsta pris (startpris)" och "Lägsta pris", var och en med skala "säljs snabbt / säljs långsamt", raden "För att din möbel ska bli såld kan du välja mellan X och Y", och ett skuggat spärrat område på golvstapeln till höger om startreglaget. Skrivs ett tal utanför gränsen dras det in med en förklaring.

**Provat 2026-12-17:** ett riktigt anrop (Bolia Zyl Puff, 3 prov à 3 tal → snabb 600 / rek 850 / högt 1 190, gränser 360–1 190) och ett påhittat modellnamn ("Qwzx Flurb 9000": tre rutnätsprov utan svar, nödfrågan gav 560 / 800 / 1 120, `basis=nodfraga`, säkerhet låg; 4 sökningar). Mot en isolerad server (egen port, eget jobb med pris 600/850/1 190): start 9 000 och 1 250 → 400, 1 190 → 200; golv 50 och 350 → 400, 360 → 200; en annan gästs token → 404. Reglagen provade i webbläsare (Playwright): skrivet 9 000 blir 1 190, 50 blir 360, ett sparat 9 000/50 dras in till 1 190/360.

**Ren text gav tomma svar (2026-12-17), och hur prisfrågan ställs nu.** Förmiddagen igenom svarade AI-läget på prisfrågor som ren text (hl=sv, gl=se). Senare på dagen gav varje sådan fråga en Google-sida med "Något gick fel och ett AI-svar genererades inte"; SerpApi svarade "Success" med tomt innehåll på ca 1,5 s och drog en sökning. Det gällde också `Vad är huvudstaden i Frankrike?`, så felet låg hos Google och inte i frågan. Mätt (en sökning vardera): hl=en/gl=se, hl=sv/gl=us och en engelsk fråga med sv/se var tomma; hl=en/gl=us gav ett fullständigt rutnät men tog 15–120 s (tre parallella prov nådde tidsgränsen 90 s och prisfrågan föll tillbaka på kategoripriset); **frågan med säljarens foto bifogat (`image_url`, hl=sv/gl=se) svarade på 5–13 s varje gång**, som identifieringens bildfrågor och uppföljningar hela tiden gjort. Prisfrågan ställs därför i ordning (`VARIANTER` i `serpapi/pris.ts`): **1.** med omslagsfotot bifogat (`publiceraBild` i `serpapi/session.ts` lägger ut det på samma öppna adress som identifieringens bild; kräver SERPAPI_PUBLIC_URL), **2.** ren text sv/se, **3.** ren text en/us. Ger en variant ett TOMT svar provas nästa; den som fungerade blir förstahandsval för det slaget av fråga (med/utan foto) i `PRIS_RESERV_MIN` minuter (förval 60) så att vi inte betalar en tom sökning per fråga. Ett fel från SerpApi (nyckel, tak, nät, tidsgräns) byter inte variant. `PRIS_RESERVSPRAK=0` stänger alla alternativ (bara ren text sv/se, som förut). Fotot kommer ur jobbet (`omslagBase64` i `pipeline/identify.ts`); frågor utan foto (prisprovet, `/api/price`) går ren text. Mätt mot riktig tjänst med fotot: IKEA SÖDERHAMN, tre prov på 5–13 s, Bra skick 1 260/1 800/2 500, 1 400/2 000/2 700 och 1 500/2 200/2 900 → median 1 400/2 000/2 700; säljaren med skicket "mycket bra" fick snabb 1 750 / rek 2 500 / högt 3 300 och intervallet 1 050–3 300 att välja i. Olika säljares foton av samma modell ger lite olika prov, men minnet per modell står för stabiliteten. **Obs:** fotot skickas till Googles AI-läge, som identifieringen redan gör.

**Inte löst:** samma möbel under två namn, olika skickbedömning av två fotoserier, och möbler utan märke får inget minne (prisnyckeln saknar då märke).

## Vad som inte är mätt

1. **Hela flödet från start till annons med bildraderna:** bildraderna är provade lokalt på några få möbler. Måttfrågan efter den längre identifieringsfrågan är bara provad mot en låtsas-SerpApi, och priset har inte kunnat provas lokalt (prismotorns data saknas). Gör en uppladdning från start till annons före utrullning till användare.
2. **Andra möbeltyper** än fåtöljer, soffor och barstolar (bord, skåp) är inte provade; steg A–C har bara körts mot Sits och IKEA.
3. **Steg A från Oracles IP** kan få fler 403 från butikssidor än från en hemadress.
4. **SerpApis tolkning** av Googles svar är inte sidans text; samma bild ger olika förslag 2–4 från körning till körning (det gör skalet också).
5. **Bildrättigheter:** referensbilderna hämtas från märkenas och återförsäljarnas sidor och visas bara för säljaren i väljaren (inte i annonsen).

## Prova

SerpApi hämtar omslagsbilden från serverns publika adress, så flödet kan inte köras mot en server som bara nås på localhost. Lokalt behövs en tunnel som släpper igenom enbart `/api/serpapi/img/<nyckel>` (inte hela servern) och en `SERPAPI_PUBLIC_URL` som pekar på den; utan det avbryter servern innan en betald fråga går iväg med "Bilden går inte att nå utifrån". Verktygen för en sådan lokal provinstans ligger inte i repot.

Servern skriver `[serpapi]`, `[referens]` och `[bild]` i konsolen (vilket steg som gav varje bild, vad varje samtal kostade i sökningar). `LOOPA_SERPAPI_LOG=1` sparar dessutom varje sökning och svar som JSON under `server/data/serpapi-log/`.

I webben: öppna sidan med `?serpapi=1` en gång så visas granskningspanelen "AI-lägets samtal" nere till vänster (frågor, svar, SerpApi-sökningens id och Googles adress); `?serpapi=0` stänger av den. Säljare ser den aldrig.

`npx tsx --test tests/serpapi.test.ts tests/referensbild.test.ts` kör proven utan nät.
