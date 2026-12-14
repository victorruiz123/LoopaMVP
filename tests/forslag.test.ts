// ─── Ett förslag = en modell, och "utgången" ur svarets statusrad (2026-12-12) ───────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: AI-läget skrev "4. STOCKHOLM / STOCKHOLM PREMIUM 3-sitssoffa" med länken "STOCKHOLM PREMIUM 3-sitssoffa Beige på SoffaDirekt". Kortet fick namnet "Stockholm / Stockholm Premium"
// och blev utan bild, trots att Premium-sidan fanns. Texten nedan är det verkliga svaret (server/data/serpapi-log, 2026-12-11).

import { test } from "node:test";
import assert from "node:assert/strict";

const F = await import("../server/src/forslag.js");
const E = await import("../server/src/externalIdentify.js");
const L = await import("../server/src/lankbilder.js");

const SVAR = [
  "Här är de 4 mest sannolika modellerna från SoffaDirekt, rangordnade med den mest troliga först:",
  "1. DJURSHOLM 3-sitssoffa (Beige / Ljusbeige)",
  "Säkerhet: Mycket hög (ca 90–95 %)",
  "Status: Utgången modell (säljs inte längre som 3-sits i ordinarie sortiment, men fåtöljen i samma serie finns kvar).",
  "Motivering: Soffan har de exakta kännetecknen för Djursholm.",
  "Länk: Se Djursholm-serien på SoffaDirekt (länkar till den kvarvarande fåtöljen i serien då 3-sitssoffans produktsida är borttagen).",
  "2. VAXHOLM 3-sitssoffa (Sammet)",
  "Säkerhet: Låg–medel (ca 15–20 %)",
  "Status: Aktuell modell",
  "Motivering: Vaxholm är den aktuella modell som kommer närmast i silhuett.",
  "Länk: VAXHOLM 3-sits Sammet på SoffaDirekt",
  "3. PORTOFINO 3-sitssoffa (Beige)",
  "Status: Aktuell modell",
  "Länk: PORTOFINO 3-sitssoffa Beige på SoffaDirekt",
  "4. STOCKHOLM / STOCKHOLM PREMIUM 3-sitssoffa (Beige / Greige)",
  "Säkerhet: Mycket låg (ca 5 %)",
  "Status: Aktuell modell",
  "Motivering: En av SoffaDirekts mest populära 3-sitssoffor. Den går dock att utesluta eftersom Stockholm-serien har en synlig träram längs hela nederkanten.",
  "Länk: STOCKHOLM PREMIUM 3-sitssoffa Beige på SoffaDirekt",
  "Har du möjlighet att dela en närbild på benen?",
].join("\n");

const LANKAR = [
  "https://www.soffadirekt.se/sv/artiklar/vaxholm-3-sits-sammet-ljusgra.html",
  "https://www.soffadirekt.se/sv/artiklar/stockholm-premium-3-sitssoffa-beige.html",
  "https://www.soffadirekt.se/sv/artiklar/stockholm-3-sits-soffa-velvet-edition-greige.html",
];

test("delaModellnamn: snedstreck och 'eller' delar upp namnet, ett namn förblir ett", () => {
  assert.deepEqual(F.delaModellnamn("Stockholm / Stockholm Premium"), ["Stockholm", "Stockholm Premium"]);
  assert.deepEqual(F.delaModellnamn("Rio eller Nevada"), ["Rio", "Nevada"]);
  assert.deepEqual(F.delaModellnamn("Djursholm"), ["Djursholm"]);
  assert.deepEqual(F.delaModellnamn("Rio / rio"), ["Rio"]);
});

test("fältfallet: 'Stockholm / Stockholm Premium' blir Stockholm Premium, för att förslagets egen länk pekar dit", () => {
  const v = F.valjEnModell("Stockholm / Stockholm Premium", SVAR, LANKAR);
  assert.equal(v.model, "Stockholm Premium");
  assert.deepEqual(v.avvisade, ["Stockholm"]);
});

test("pekar länken på det korta namnet blir det valt, och utan något som helst belägg vinner det mest specifika namnet", () => {
  const plain = SVAR.replace("Länk: STOCKHOLM PREMIUM 3-sitssoffa Beige på SoffaDirekt", "Länk: STOCKHOLM 3-sits soffa Velvet Edition på SoffaDirekt");
  assert.equal(F.valjEnModell("Stockholm / Stockholm Premium", plain, ["https://www.soffadirekt.se/sv/artiklar/stockholm-3-sits-soffa-velvet-edition-greige.html"]).model, "Stockholm");
  assert.equal(F.valjEnModell("Stockholm / Stockholm Premium", "inget om dem", []).model, "Stockholm Premium");
  assert.deepEqual(F.valjEnModell("Djursholm", SVAR, LANKAR), { model: "Djursholm", avvisade: [] });
});

test("utgangenFor: statusraden avgör, per förslag", () => {
  assert.equal(F.utgangenFor(SVAR, "DJURSHOLM"), true);
  assert.equal(F.utgangenFor(SVAR, "Djursholm"), true);
  assert.equal(F.utgangenFor(SVAR, "Vaxholm"), false);
  assert.equal(F.utgangenFor(SVAR, "Stockholm Premium"), false);
  assert.equal(F.utgangenFor(SVAR, "Ancona"), null, "ett namn svaret inte nämner");
  assert.equal(F.utgangenFor("1. Rio 3-sits\nMotivering: liknar.", "Rio"), null, "ingen status: inget besked");
  const tabell = "1\tNORDVIKEN Barstol (svart)\tUtgången\t90 %\n2\tSTEFAN\tAktuell\t10 %";
  assert.equal(F.utgangenFor(tabell, "NORDVIKEN"), true, "tabellformen");
  assert.equal(F.utgangenFor(tabell, "STEFAN"), false);
});

test("parseAlternatives: ett förslag som står som 'A / B' blir TVÅ kort, i den ordning namnen står", () => {
  const alt = E.parseAlternatives([{ model: "STOCKHOLM / STOCKHOLM PREMIUM", why: "x", confidence: "low", sourceUrl: null }], "Djursholm", LANKAR, "SoffaDirekt", SVAR);
  assert.deepEqual(alt.map((a) => a.model), ["STOCKHOLM", "STOCKHOLM PREMIUM"]);
});

test("forslagLista: länken hör bara till det namn den pekar på, och förslag 1 som 'A / B' delas på samma sätt", () => {
  const premium = LANKAR[1];
  const l = E.forslagLista("Djursholm", "high", [{ model: "STOCKHOLM / STOCKHOLM PREMIUM", why: "x", confidence: "low", sourceUrl: premium }], LANKAR, "SoffaDirekt", SVAR);
  assert.equal(l.model, "Djursholm");
  assert.deepEqual(l.alternatives.map((a) => [a.model, a.sourceUrl]), [["STOCKHOLM", null], ["STOCKHOLM PREMIUM", premium]]);
  // Förslag 1 självt skrivet som två namn: det första blir förslag 1, det andra första alternativet, med förslag 1:s säkerhet.
  const f = E.forslagLista("Stockholm / Stockholm Premium", "medium", [{ model: "Vaxholm", why: null, confidence: "low", sourceUrl: null }], LANKAR, "SoffaDirekt", SVAR);
  assert.equal(f.model, "Stockholm");
  assert.deepEqual(f.alternatives.map((a) => [a.model, a.confidence]), [["Stockholm Premium", "medium"], ["Vaxholm", "low"]]);
  assert.deepEqual(f.avvisade, []);
});

test("forslagLista: högst fyra kort; namn som inte ryms noteras så att deras sidor ändå inte lånas", () => {
  const alt = [
    { model: "Vaxholm", why: null, confidence: "low", sourceUrl: null },
    { model: "Portofino", why: null, confidence: "low", sourceUrl: null },
    { model: "Stockholm / Stockholm Premium", why: null, confidence: "low", sourceUrl: null },
  ];
  const l = E.forslagLista("Djursholm", "high", alt, LANKAR, "SoffaDirekt", SVAR);
  assert.deepEqual([l.model, ...l.alternatives.map((a) => a.model)], ["Djursholm", "Vaxholm", "Portofino", "Stockholm"]);
  assert.deepEqual(l.avvisade, ["Stockholm Premium"]);
});

test("langreSyskon och namnerSyskon: 'Stockholm Premium' är ett syskon till 'Stockholm', inte tvärtom; sökvägar och filnamn räknas", () => {
  const modeller = ["Djursholm", "Stockholm", "Stockholm Premium"];
  assert.deepEqual(F.langreSyskon("Stockholm", modeller), ["Stockholm Premium"]);
  assert.deepEqual(F.langreSyskon("Stockholm Premium", modeller), []);
  assert.deepEqual(F.langreSyskon("Djursholm", modeller), []);
  assert.deepEqual(F.langreSyskon("Stock", ["Stockholm"]), [], "hela ord, inte delar av ord");
  assert.equal(F.namnerSyskon(["SoffaDirekt Stockholm Premium 3-sitssoffa"], ["Stockholm Premium"]), "Stockholm Premium");
  assert.equal(F.namnerSyskon([null, "https://www.soffadirekt.se/sv/artiklar/stockholm-premium-3-sitssoffa-beige.html"], ["Stockholm Premium"]), "Stockholm Premium");
  assert.equal(F.namnerSyskon(["Stockholm-premium-3-sits.jpg"], ["Stockholm Premium"]), "Stockholm Premium");
  assert.equal(F.namnerSyskon(["SoffaDirekt Stockholm 3-sits soffa Velvet Edition"], ["Stockholm Premium"]), null);
  assert.equal(F.namnerSyskon(["vad som helst"], []), null);
});

test("bildvalet: en bild vars källa säger 'Stockholm Premium' går inte till kortet 'Stockholm' — men väl till kortet 'Stockholm Premium'", async () => {
  const X = await import("../server/src/externalImages.js");
  const rader = [
    { src: "https://cdn.example/a.jpg", alt: "Stockholm Premium 3-sitssoffa Beige | SoffaDirekt", page: "https://www.soffadirekt.se/sv/artiklar/stockholm-premium-3-sitssoffa-beige.html", source: "SoffaDirekt", w: 1000, h: 800 },
    { src: "https://cdn.example/b.jpg", alt: "Stockholm 3-sits soffa Velvet Edition | SoffaDirekt", page: "https://www.soffadirekt.se/sv/artiklar/stockholm-3-sits-soffa-velvet-edition-greige.html", source: "SoffaDirekt", w: 1000, h: 800 },
  ];
  const vanlig = X.pickReferenceRows(rader, "Stockholm", "SoffaDirekt", "soffa", null, "3-sits", ["Stockholm Premium"]).map((r) => r.src);
  assert.deepEqual(vanlig, ["https://cdn.example/b.jpg"]);
  const premium = X.pickReferenceRows(rader, "Stockholm Premium", "SoffaDirekt", "soffa", null, "3-sits", []).map((r) => r.src);
  assert.deepEqual(premium, ["https://cdn.example/a.jpg"]);
});

test("frågan till AI-läget säger EN modell per förslag, storleken i namnet och att AI-läget väljer själv — och kan stängas av", async () => {
  const P = await import("../server/src/serpapi/prompts.js");
  const fraga = P.PROMPT("SoffaDirekt", "soffa");
  assert.ok(fraga.endsWith(P.FORSLAGSREGLER), "meningarna står sist, efter de uppmätta delarna");
  assert.ok(fraga.includes(P.EN_MODELL_PER_FORSLAG) && fraga.includes(P.STORLEK_I_NAMNET));
  assert.ok(fraga.startsWith("Soffan på dessa bilder är från SoffaDirekt. Ge 4 förslag på vilka SoffaDirekt soffor den kan vara, den mest sannolika först"), "de uppmätta delarna är orörda");
  // Storleken: diameter, antal sitsar och bredd ska stå i förslagets namn, och flera storlekar av samma modell får dela de fyra platserna.
  assert.ok(P.STORLEK_I_NAMNET.includes("Välj själv de fyra förslag du tror mest på"));
  assert.ok(P.STORLEK_I_NAMNET.includes("diametrar") && P.STORLEK_I_NAMNET.includes("antal sitsar") && P.STORLEK_I_NAMNET.includes("bredder"));
  assert.ok(P.STORLEK_I_NAMNET.includes('"Zyl Puff Ø70 cm"') && P.STORLEK_I_NAMNET.includes('"Djursholm 3-sits"') && P.STORLEK_I_NAMNET.includes('"Impulse (Bred)"'));
  assert.ok(P.STORLEK_I_NAMNET.includes("osäker på vilken storlek") && P.STORLEK_I_NAMNET.includes("flera storlekar av samma modell"));
  assert.ok(P.MORE_PROMPT("SoffaDirekt", "soffa", ["Djursholm"]).endsWith(P.EN_MODELL_PER_FORSLAG), "uppföljningsfrågan används inte längre av servern, men skalets utdrag är orört");
  process.env.LOOPA_FORSLAGSREGEL = "0";
  try {
    assert.ok(!P.PROMPT("SoffaDirekt", "soffa").includes("enda modell"));
    assert.ok(!P.PROMPT("SoffaDirekt", "soffa").includes("Välj själv de fyra"));
    assert.ok(!P.MORE_PROMPT("SoffaDirekt", "soffa", ["Djursholm"]).includes("enda modell"));
  } finally {
    delete process.env.LOOPA_FORSLAGSREGEL;
  }
});

test("måttfrågan: har namnet en storlek gäller den och får inte bytas; utan storlek är frågan som förut", async () => {
  const P = await import("../server/src/serpapi/prompts.js");
  const med = P.SPEC_PROMPT("Bolia", "Zyl Puff Ø70 cm", null);
  assert.ok(med.startsWith("Anta att möbeln på bilderna är Bolia Zyl Puff Ø70 cm."));
  assert.ok(med.includes("Storleken i namnet är redan vald och gäller: ändra den aldrig"));
  assert.ok(!P.SPEC_PROMPT("Bolia", "Zyl Puff", null).includes("Storleken i namnet"), "utan storlek i namnet: frågan som förut");
});

test("lankarForKort: ett längre namn som innehåller mitt är en annan modell — Premium-sidan blir inte kortet 'Stockholms' sida", () => {
  const modeller = ["Djursholm", "Stockholm", "Stockholm Premium"];
  const premium = "https://www.soffadirekt.se/sv/artiklar/stockholm-premium-3-sitssoffa-beige.html";
  const vanlig = "https://www.soffadirekt.se/sv/artiklar/stockholm-3-sits-soffa-velvet-edition-greige.html";
  assert.deepEqual(L.lankarForKort([premium, vanlig], "Stockholm", modeller), [vanlig]);
  assert.deepEqual(L.lankarForKort([premium, vanlig], "Stockholm Premium", modeller), [premium], "och tvärtom: den vanliga modellens sida är inte Premiums");
});

// Fältsvaret 2026-12-12 (första körningen med regeln "ett modellnamn per förslag"): AI-läget skrev Stockholm och Stockholm Premium som TVÅ rubriker.
const SVAR_TVA_RUBRIKER = [
  "Baserat på soffans design är detta de fyra mest sannolika modellerna från SoffaDirekt:",
  "## 1. Djursholm 3-sitssoffa",
  "- Status: Utgången modell (säljs inte längre som soffa hos SoffaDirekt).",
  "- Säkerhet: 85 % – Exakt den soffa som syns på bilden.",
  "- Länk: Djursholm-serien på SoffaDirekt",
  "## 2. Stockholm 3-sits soffa Velvet Edition",
  "- Status: Aktuell modell.",
  "- Säkerhet: 10 % – Samma grundform.",
  "- Länk: STOCKHOLM 3-sits soffa Velvet Edition Greige",
  "## 3. Stockholm Premium 3-sitssoffa",
  "- Status: Aktuell modell.",
  "- Säkerhet: 3 % – En egen modellvariant i Stockholm-serien.",
  "- Länk: STOCKHOLM PREMIUM 3-sitssoffa Beige",
  "## 4. Vaxholm 3-sits",
  "- Status: Aktuell modell.",
  "- Säkerhet: 2 % – Liknar bilden.",
  "- Länk: VAXHOLM 3-sits Sammet Ljusgrå",
  "Har du möjlighet att dela en bild rakt framifrån?",
].join("\n");

test("countProposals: två rubriker med samma förstaord ('Stockholm', 'Stockholm Premium') är två förslag, inte ett — ingen onödig uppföljning", async () => {
  const P = await import("../server/src/serpapi/prompts.js");
  assert.deepEqual(P.proposalNames(SVAR_TVA_RUBRIKER, "SoffaDirekt"), ["Djursholm", "Stockholm", "Vaxholm"], "namnläsningen är som förut");
  assert.equal(P.countProposals(SVAR_TVA_RUBRIKER, "SoffaDirekt"), 4);
  // Ett svar med tre olika namn och tre rubriker är fortfarande tre.
  assert.equal(P.countProposals("1. Rio\n2. Nevada\n3. Oslo\nAI kan göra misstag", "SoffaDirekt"), 3);
  // Uppföljningens egen numrering ("5.") läggs till de fyra.
  assert.equal(P.countProposals(SVAR_TVA_RUBRIKER + "\n=== FLER FÖRSLAG (svar på en uppföljningsfråga) ===\n## 5. Ancona 3-sitssoffa\n- Status: Aktuell modell.", "SoffaDirekt"), 5);
});

test("översättningens regel: en variant med eget namn och egen rubrik är ett eget förslag, och två namn på en rad ska behållas båda", async () => {
  const sys = E.oversattning(SVAR_TVA_RUBRIKER).system;
  assert.ok(sys.includes("ta med båda"), "Stockholm och Stockholm Premium är två modeller");
  assert.ok(sys.includes("åtskilda av \" / \""), "'A / B' behålls i modellfältet, så att koden kan dela upp det");
  assert.ok(sys.includes('Samma modell i en annan STORLEK ("Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm"'), "olika storlekar av samma modell är ett eget förslag var");
  assert.ok(sys.includes("Samma modell som en annan möbeltyp utan egen storleksbeteckning") && sys.includes("NORDVIKEN barstol"), "men barstol/matstol (en annan möbeltyp) är fortfarande en modell");
  assert.ok(!sys.includes("Samma modell i annan storlek, höjd eller variant är INTE ett eget förslag"), "den gamla regeln som slog ihop storlekar är borta");
});

test("två rubriker blir två kort med var sitt namn, och syskonspärren skiljer dem åt", () => {
  const l = E.forslagLista("Djursholm", "high", [
    { model: "Stockholm", why: null, confidence: "low", sourceUrl: LANKAR[2] },
    { model: "Stockholm Premium", why: null, confidence: "low", sourceUrl: LANKAR[1] },
    { model: "Vaxholm", why: null, confidence: "low", sourceUrl: LANKAR[0] },
  ], LANKAR, "SoffaDirekt", SVAR_TVA_RUBRIKER);
  assert.deepEqual([l.model, ...l.alternatives.map((a) => a.model)], ["Djursholm", "Stockholm", "Stockholm Premium", "Vaxholm"]);
  assert.deepEqual(l.alternatives.map((a) => a.sourceUrl), [LANKAR[2], LANKAR[1], LANKAR[0]]);
  const kort = ["Djursholm", "Stockholm", "Stockholm Premium", "Vaxholm"];
  assert.deepEqual(F.langreSyskon("Stockholm", kort), ["Stockholm Premium"]);
  // Varje korts rubrik och status hittas var för sig.
  assert.equal(F.utgangenFor(SVAR_TVA_RUBRIKER, "Djursholm"), true);
  assert.equal(F.utgangenFor(SVAR_TVA_RUBRIKER, "Stockholm Premium"), false);
});

test("översättningens namnregel: modellfältet är namnet PLUS storleken (sitsar, diameter, bredd), aldrig tyg eller färg, och 'Premium' hör till namnet", () => {
  const sys = E.oversattning(SVAR_TVA_RUBRIKER).system;
  assert.ok(sys.includes('"2. Stockholm 3-sits soffa Velvet Edition" → "Stockholm 3-sits"'), "tyget (Velvet Edition) lämnas ut men storleken står kvar");
  assert.ok(sys.includes('"3. Stockholm Premium 3-sitssoffa" → "Stockholm Premium 3-sits"'));
  assert.ok(sys.includes('"1. Zyl Puff Ø70 cm" → "Zyl Puff Ø70 cm"') && sys.includes('"4. Sits Impulse Bred fåtölj" → "Impulse (Bred)"'));
  assert.ok(sys.includes("Anger rubriken ingen storlek skriver du ingen") && sys.includes("byt aldrig storlek"));
});

// ─── Storleken i namnet: Zyl Puff Ø70 / Ø50 / Ø90 cm och Djursholm 3-sits / 4-sits (2026-12-12) ─────────────────────────────────────────────────────────────────────────

/** Det verkliga svaret (Bolia, en sittpuff): tre diametrar av samma modell och en utgången modell. */
const SVAR_PUFF = [
  "Sittpuffen på bilden är med största sannolikhet Zyl Puff Ø70 cm från Bolia.",
  "Zyl Puff Ø70 cm",
  "Status: Aktuell modell",
  "Säkerhet: Mycket hög (cirka 85 %)",
  "Zyl Puff Ø50 cm",
  "Status: Aktuell modell",
  "Säkerhet: Medelhög (cirka 12 %)",
  "Zyl Puff Ø90 cm",
  "Status: Aktuell modell",
  "Säkerhet: Låg (cirka 2 %)",
  "Grace Puff",
  "Status: Utgången modell",
  "Säkerhet: Mycket låg (cirka 1 %)",
].join("\n");

test("storlek.ts: namnet delas i namn och storlek, och storleken skrivs på ett enda sätt", async () => {
  const S = await import("../server/src/storlek.js");
  assert.deepEqual(S.delaStorlek("Zyl Puff Ø70 cm"), { bas: "Zyl Puff", storlek: ["Ø70 cm"] });
  assert.deepEqual(S.delaStorlek("Zyl Puff ø 70"), { bas: "Zyl Puff", storlek: ["Ø70 cm"] }, "ø och utan enhet: samma namn som Ø70 cm");
  assert.deepEqual(S.delaStorlek("Djursholm 3-sitssoffa"), { bas: "Djursholm", storlek: ["3-sits"] });
  assert.deepEqual(S.delaStorlek("Djursholm 3 sits"), { bas: "Djursholm", storlek: ["3-sits"] });
  assert.deepEqual(S.delaStorlek("Djursholm 2,5-sits"), { bas: "Djursholm", storlek: ["2,5-sits"] });
  assert.deepEqual(S.delaStorlek("Impulse (Bred)"), { bas: "Impulse", storlek: ["(Bred)"] });
  assert.deepEqual(S.delaStorlek("Impulse Bred"), { bas: "Impulse", storlek: ["Bred"] });
  assert.deepEqual(S.delaStorlek("Brandon"), { bas: "Brandon", storlek: [] });
  assert.deepEqual(S.delaStorlek("Luna 70"), { bas: "Luna 70", storlek: [] }, "ett tal utan enhet är en del av namnet");
  assert.deepEqual(S.delaStorlek("Bred"), { bas: "Bred", storlek: [] }, "ett namn som bara är ett storleksord behålls");
  assert.deepEqual(S.delaStorlek("Impulse (med breda armstöd)"), { bas: "Impulse", storlek: [] }, "en kommentar i parentes är ingen storlek");
  assert.equal(S.basnamn("Stockholm Premium 3-sits"), "Stockholm Premium");
  assert.equal(S.medStorlek("Djursholm 3 sitssoffa"), "Djursholm 3-sits");
  assert.equal(S.harStorlek("Zyl Puff Ø70 cm"), true);
  assert.equal(S.harStorlek("Zyl Puff"), false);
  assert.equal(S.sammaBasnamn("Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm"), true);
  assert.equal(S.sammaBasnamn("Stockholm 3-sits", "Stockholm Premium 3-sits"), false);
});

test("cleanModelName: storleken ligger kvar (och rensas på ett sätt), produkttypen och kommentarerna går", () => {
  assert.equal(E.cleanModelName("Bolia Zyl Puff Ø70 cm", "Bolia"), "Zyl Puff Ø70 cm");
  assert.equal(E.cleanModelName("SoffaDirekt Djursholm 3-sitssoffa", "SoffaDirekt"), "Djursholm 3-sits");
  assert.equal(E.cleanModelName("Djursholm soffa 3-sits", "SoffaDirekt"), "Djursholm 3-sits", "typordet före storleken rensas också");
  assert.equal(E.cleanModelName("Sits Impulse (Bred)", "Sits"), "Impulse (Bred)");
  assert.equal(E.cleanModelName("Sits Impulse (med breda armstöd)", "Sits"), "Impulse", "kommentaren i parentes är kvar borta");
  assert.equal(E.cleanModelName("Sits Brandon Armchair", "Sits"), "Brandon");
});

test("delaModellnamn: en del som bara är en storlek ärver namnet ('Ø70 / Ø50 cm', '3-sits eller 4-sits')", () => {
  assert.deepEqual(F.delaModellnamn("Zyl Puff Ø70 cm / Ø50 cm"), ["Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm"]);
  assert.deepEqual(F.delaModellnamn("Djursholm 3-sits eller 4-sits"), ["Djursholm 3-sits", "Djursholm 4-sits"]);
  assert.deepEqual(F.delaModellnamn("Stockholm 3-sits / Stockholm Premium 3-sits"), ["Stockholm 3-sits", "Stockholm Premium 3-sits"]);
});

test("forslagLista: tre diametrar av samma modell blir tre kort, inte ett — bredvid den utgångna", () => {
  const l = E.forslagLista(
    "Zyl Puff Ø70 cm",
    "high",
    [
      { model: "Zyl Puff Ø50 cm", why: null, confidence: "medium", sourceUrl: null },
      { model: "Zyl Puff Ø90 cm", why: null, confidence: "low", sourceUrl: null },
      { model: "Grace Puff", why: null, confidence: "low", sourceUrl: null },
    ],
    [],
    "Bolia",
    SVAR_PUFF,
  );
  assert.deepEqual([l.model, ...l.alternatives.map((a) => a.model)], ["Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm", "Zyl Puff Ø90 cm", "Grace Puff"]);
  assert.deepEqual(l.avvisade, []);
  // Samma modell i olika storlekar är inga syskon: ingen storlek får en bild att avvisas för att en annan storlek nämns.
  const kort = [l.model, ...l.alternatives.map((a) => a.model)];
  assert.deepEqual(F.langreSyskon("Zyl Puff Ø70 cm", kort), []);
  // Varje korts rad och status hittas på det HELA namnet.
  assert.equal(F.utgangenFor(SVAR_PUFF, "Zyl Puff Ø50 cm"), false);
  assert.equal(F.utgangenFor(SVAR_PUFF, "Grace Puff"), true);
});

test("syskon: 'Stockholm 3-sits' och 'Stockholm Premium 3-sits' är syskon trots att storleken står mitt emellan", () => {
  const kort = ["Djursholm 3-sits", "Stockholm 3-sits", "Stockholm Premium 3-sits", "Stockholm Premium 4-sits"];
  assert.deepEqual(F.langreSyskon("Stockholm 3-sits", kort), ["Stockholm Premium"], "namnet utan storlek, en gång");
  assert.deepEqual(F.langreSyskon("Stockholm Premium 3-sits", kort), []);
  assert.equal(F.namnerSyskon(["SoffaDirekt Stockholm Premium 3-sitssoffa"], ["Stockholm Premium"]), "Stockholm Premium");
});

test("sidor och adresser nämner modellen, inte storleken: 'Zyl Puff Ø70 cm' hittar zyl-puff", async () => {
  const R = await import("../server/src/referensbild.js");
  const X = await import("../server/src/externalImages.js");
  const c = { brand: "Bolia", model: "Zyl Puff Ø70 cm", productType: null, undertyp: null };
  assert.equal(R.arProduktsida("https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/", c), true);
  assert.equal(R.arProduktsida("https://www.bolia.com/sv-se/produkter/puffar/grace-puff/", c), false);
  assert.equal(R.sidanArModellen(c, { slutUrl: "https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/", titlar: ["Zyl Puff | Bolia"], jsonldMarke: "Bolia" }), true);
  assert.equal(R.belaggIAdress(c, ["https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/"]), true);
  assert.equal(E.pickModelPage(["https://www.bolia.com/sv-se/produkter/puffar/grace-puff/", "https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/"], "Zyl Puff Ø70 cm", "Bolia"), "https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/");
  assert.deepEqual(
    L.lankarForKort(["https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/", "https://www.bolia.com/sv-se/produkter/puffar/grace-puff/"], "Zyl Puff Ø70 cm", ["Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm", "Grace Puff"]),
    ["https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/"],
    "Zyl Puff-sidan är kortets, Grace-sidan en annan modells; en annan storlek av samma modell är ingen 'annan' modell",
  );
  const rader = [
    { src: "https://cdn.example/zyl.jpg", alt: "Zyl Puff | Bolia", page: "https://www.bolia.com/sv-se/produkter/puffar/zyl-puff/", source: "Bolia", w: 1000, h: 1000 },
    { src: "https://cdn.example/grace.jpg", alt: "Grace Puff | Bolia", page: "https://www.bolia.com/sv-se/produkter/puffar/grace-puff/", source: "Bolia", w: 1000, h: 1000 },
  ];
  for (const m of ["Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm", "Zyl Puff Ø90 cm"]) {
    assert.deepEqual(X.pickReferenceRows(rader, m, "Bolia", null).map((r) => r.src), ["https://cdn.example/zyl.jpg"], `${m} får Zyl-bilden`);
  }
});

test("utförandet ur namnet: 'Djursholm 3-sits' kräver 3-sits även när svaret nämner både 3- och 4-sits", async () => {
  const V = await import("../server/src/variantgrind.js");
  const svar = ["1. Djursholm 3-sitssoffa", "Status: Utgången modell", "2. Djursholm 4-sitssoffa", "Status: Utgången modell"].join("\n");
  const namn = ["Djursholm 3-sits", "Djursholm 4-sits"];
  assert.equal(V.utforandeForKandidat(svar, namn[0], namn), "3-sits");
  assert.equal(V.utforandeForKandidat(svar, namn[1], namn), "4-sits");
  // Rubriken skriver längre än namnet ("3-sitssoffa"): status och rubrik hittas ändå.
  assert.equal(F.utgangenFor(svar, "Djursholm 4-sits"), true);
  assert.equal(F.forslagsblock(svar, "Djursholm 3-sits")[0], "1. Djursholm 3-sitssoffa");
});
