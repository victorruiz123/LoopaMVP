import { supabase } from "./lib/supabase";
import { t } from "./lib/i18n";
import { inApp, onlyIdentifySpecs } from "./lib/appBridge";
import { sparadPartner } from "./lib/partner";
import type { AdText, AdminAnnonsDetalj, AdminAnnonser, AdminKontoDetalj, RaderingsResultat, RaderingsUnderlag, AdminUsers, AnnonsAndring, CardAnswer, ConditionJob, JobSummary, Damage, ConditionResult, DebugTrace, ListingAttribute, FurnitureIdentity, ModelCandidate, PriceEstimate, PriceLadder, PublicCard, TraderaState, TraderaPost, TraderaPosten, RobotHalsaSvar, AdminOrdrar, AdminOrderDetalj, OrderAtgard, DataSvar, DataObjekt, TrafikSvar, Kundresa, KundresaLive, KundresaTidslinje, Kampanj, Kampanjer, Oversikt, ResorSvar, Resa, Mal, Samtal, AdminEfterlysning, EfterlysningKandidat, AdminFeedbackSvar, MinInbjudan, MinAffiliate, MinaCredits, ErsattningsTyp, AdminAffiliateRad, UtbetalningsRad,
  UtskickLista,
  UtskickLage,
} from "./types";
import type { UploadShot } from "./lib/photoGuide";

/**
 * Varje anrop bär säljarens Supabase-token.
 *
 * Det är den servern knyter jobbet till ett konto med — utan huvudet vet den inte vems annons
 * som skapas, och profilen skulle antingen bli tom eller visa allas möbler.
 *
 * Bild-URL:erna (imageUrl/cropUrl) går utanför den här vägen: de sätts som src på <img> och kan inte
 * bära huvuden. De ligger kvar öppna, precis som förut.
 */
export class AuthRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthRequiredError";
  }
}

/**
 * Marginalen på en token innan den räknas som förbrukad.
 *
 * Uppladdningen bär sex bilder och tar sekunder. En token med tio sekunder kvar hinner gå ut mellan
 * att huvudet sätts och att servern läser det, och då är felet omöjligt att förstå för säljaren:
 * anropet såg giltigt ut när det skickades.
 */
const TOKEN_MIN_TTL_S = 60;

/**
 * En token som håller hela anropet — annars en inloggning.
 *
 * `getSession` förnyar av sig själv när den hinner, men på en telefon hinner den inte alltid:
 * intervallet i AuthProvider fryser med skärmen, och en säljare som filmat ett varv med appen öppen
 * kan stå här med en död token. Därför prövas hållbarheten uttryckligen och förnyelsen begärs för
 * hand innan anropet går iväg, i stället för att servern får svara 401 på ett varv som redan är
 * filmat.
 */
async function accessToken(): Promise<string> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const expires = session?.expires_at;
  if (session?.access_token && (expires === undefined || expires - TOKEN_MIN_TTL_S > Date.now() / 1000)) {
    return session.access_token;
  }
  try {
    const {
      data: { session: renewed },
    } = await supabase.auth.refreshSession();
    if (renewed?.access_token) return renewed.access_token;
  } catch {
    // Förnyelsen gick inte att göra — samma utfall som att det inte fanns någon session alls.
  }
  throw new AuthRequiredError(t("Inloggningen har tagit slut."));
}

/**
 * Gästen: säljaren som ännu inte har ett konto.
 *
 * Kontot frågas efter först när annonsen ska läggas upp. Fram till dess bär anropen en gästtoken i
 * stället för en Supabase-token, och jobben ägs av gästen. `claimGuestJobs` flyttar dem till kontot
 * när det finns. Token sparas i webbläsaren så att en omladdning inte tappar bort det som filmats.
 */
const GUEST_KEY = "loopa.guest";

function readGuestToken(): string | null {
  try {
    return localStorage.getItem(GUEST_KEY);
  } catch {
    return null;
  }
}

/** Hämtar en gästtoken om det inte redan finns en. Anropas av flödet innan första jobbet skapas. */
export async function ensureGuest(): Promise<void> {
  if (readGuestToken()) return;
  const res = await fetch("/api/guest", { method: "POST" });
  const { token } = await json<{ token: string }>(res);
  try {
    localStorage.setItem(GUEST_KEY, token);
  } catch {
    // Utan lagring lever gästen bara i den här fliken — det räcker för ett flöde.
    memoryGuest = token;
  }
}
let memoryGuest: string | null = null;
const guestToken = () => readGuestToken() ?? memoryGuest;

/** Glömmer den lagrade gästtoken (servern nekade den): nästa anrop hämtar en ny gäst. */
function forgetGuest(): void {
  try {
    localStorage.removeItem(GUEST_KEY);
  } catch {
    // Ingen lagring att städa.
  }
  memoryGuest = null;
}

/** Säljaren har nu ett konto: gästens jobb flyttas dit, och gästtoken slängs. */
export async function claimGuestJobs(): Promise<void> {
  const guest = guestToken();
  if (!guest) return;
  const res = await authFetch("/api/guest/claim", { method: "POST", headers: { "x-loopa-guest": guest } });
  await json(res);
  try {
    localStorage.removeItem(GUEST_KEY);
  } catch {
    // Ingen lagring att städa.
  }
  memoryGuest = null;
}

/** Sätter kontots token om säljaren är inloggad, annars gästens. Kastar om ingen av dem finns. */
async function setAuthHeader(headers: Headers): Promise<void> {
  try {
    headers.set("Authorization", `Bearer ${await accessToken()}`);
  } catch {
    // Ingen inloggning: flödet körs som gäst fram till annonsen. Se `ensureGuest`.
    await ensureGuest();
    headers.set("x-loopa-guest", guestToken()!);
  }
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  await setAuthHeader(headers);
  let res = await fetch(input, { ...init, headers });
  /**
   * En GÄST vars token servern nekar: tokenen har gått ut, eller servern har bytt nyckel (en omstart utan fast MEDIA_COOKIE_SECRET, eller en ny hemlighet i drift). Utan det här
   * ligger den lagrade tokenen kvar i webbläsaren och varje anrop får 401 för alltid — "SerpApi AV, servern svarade 401". Ett nytt gästpass och ETT nytt försök; jobb som ägdes av
   * det gamla passet är ändå onåbara (servern känner inte igen det).
   */
  if (res.status === 401 && !headers.has("Authorization") && headers.has("x-loopa-guest")) {
    // En 401 kan också betyda "den här vägen kräver konto" — då är gästen giltig och får inte slängas. /api/session släpper in varje giltig gäst: nekar den också är det tokenen som är fel.
    const prov = await fetch("/api/session", { method: "POST", headers: { "x-loopa-guest": headers.get("x-loopa-guest") as string } }).catch(() => null);
    if (prov && prov.status === 401) {
      forgetGuest();
      const igen = new Headers(init.headers);
      await setAuthHeader(igen);
      res = await fetch(input, { ...init, headers: igen });
    }
  }
  /**
   * 401 här betyder att token fanns och såg giltig ut för klienten, men fick nej av Supabase — en
   * session som återkallats någon annanstans, till exempel av en utloggning på en annan enhet
   * (`signOut` går med scope "global"). Den lokala kopian ser hel ut och kan ligga kvar i timmar,
   * så appen skulle fortsätta visa säljaren som inloggad och få nej på varje anrop.
   *
   * Den städas därför bort HÄR, lokalt: utan det är felet outtömligt, och "försök igen" är ett löfte
   * som aldrig kan infrias. Bara den lokala kopian — servern har redan gjort sitt.
   */
  if (res.status === 401) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    throw new AuthRequiredError(t("Inloggningen har tagit slut."));
  }
  return res;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** Client-curated shot — already selected/captured, ready to send as-is. */
export interface CapturedShot {
  dataUrl: string;
  viewLabel: string | null;
  source: "video" | "manual";
  /**
   * Satt bara på omslagsbilden, den enda bild säljaren blir ombedd att komponera.
   *
   * Servern läser fältet på två ställen och bedömningen är inte ett av dem: bilden hålls utanför
   * inspektionsanropet (den kostar annars sekunder säljaren står och väntar) och den vinner
   * omslagsvalet om urklippet av den håller måttet. Se `role` på CapturedImage i server/src/types.ts.
   */
  role?: "cover";
}

export async function createJob(
  images: CapturedShot[],
  identity: FurnitureIdentity | null,
  /**
   * Affären skanningen tillhör (Trygg affär), när säljaren kommit hit via en inbjudan.
   *
   * Måste följa med VID SKAPANDET, inte sättas efteråt: fältet är det som håller jobbet utanför
   * Butik och utanför det publika kortet (se ConditionJob.dealId), och ett jobb som märks i efterhand
   * har hunnit vara publikt däremellan. Servern kontrollerar att anroparen faktiskt är affärens
   * säljare innan den godtar id:t.
   */
  dealId: string | null = null,
  /** Avbryter uppladdningen. StartingJob sätter en tidsgräns med den — se där. */
  signal?: AbortSignal,
): Promise<{ jobId: string; imageCount: number }> {
  const res = await authFetch("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // Är SerpApi-flödet (eller appskalet) på, identifierar Googles AI-läge modellen och servern söker inte själv (lib/serpApiBridge.ts, lib/appBridge.ts).
    body: JSON.stringify({
      images,
      brand: identity?.brand ?? null,
      model: identity?.model ?? null,
      dealId,
      // Partnern säljaren kom via (lib/partner.ts), så att panelen kan räkna möbler filmade via länken.
      partner: sparadPartner()?.slug ?? null,
      ...(inApp() ? { externalIdentify: true, ...(onlyIdentifySpecs() ? { identifyOnly: true } : {}) } : {}),
    }),
    signal,
  });
  return json(res);
}

/**
 * Servern avvisade uppladdningen för att den hade för få olika bilder. Ett läge klienten kan visa ("du behöver
 * 1 bild till"), inte ett fel — därför en egen typ, och inte en vanlig Error med en feltext.
 */
export class TooFewImagesError extends Error {
  constructor(
    public min: number,
    public got: number,
  ) {
    super(t("Vi behöver minst {antal} olika bilder (fick {fick}).", { antal: min, fick: got }));
    this.name = "TooFewImagesError";
  }
}

/**
 * Ett RENT SKICKTEST: bara besiktningen. Ingen identifiering, inga mått, ingen annonstext, inget pris — servern
 * ignorerar märke och modell och sätter de tre andra uppgifterna som avbrutna (se `conditionOnly` i
 * server/src/jobCreate.ts). Används av skicktestsidan (web/skicktest.html) och av ingenting annat.
 *
 * Servern kräver fotoguidens minimum, fem bilder, och svarar annars med `too_few_images`.
 */
export async function createConditionOnlyJob(
  images: UploadShot[],
  signal?: AbortSignal,
): Promise<{ jobId: string; imageCount: number; dropped?: number }> {
  const res = await authFetch("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ images, conditionOnly: true }),
    signal,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string; min?: number; got?: number };
    if (body.code === "too_few_images" && typeof body.min === "number") throw new TooFewImagesError(body.min, body.got ?? 0);
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return res.json();
}

/** Svaret från Googles AI-läge, till servern som översätter det till kandidater. `failed`: frågan kom inte fram till något svar. */
export async function postExternalIdentification(
  jobId: string,
  payload:
    | { answer: string; links: string[]; specsPending?: boolean; imagesPending?: boolean; furnitureType?: string; forslagLankar?: Array<{ rubrik: string; lankar: string[] }> }
    | { failed: string },
): Promise<{ items: Array<{ model: string; productType: string | null; undertyp?: string | null }> }> {
  const res = await authFetch(`/api/jobs/${jobId}/external-identification`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await json<{ items?: Array<{ model: string; productType: string | null; undertyp?: string | null }> }>(res);
  return { items: body.items ?? [] };
}

/** Möbeltypen ur säljarens omslagsbild ("fåtölj"), så att frågan till AI-läget kan säga vad det är. Null när den inte går att avgöra. */
export async function fetchFurnitureType(jobId: string): Promise<string | null> {
  const res = await authFetch(`/api/jobs/${jobId}/furniture-type`, { method: "POST" });
  const body = await json<{ type?: string | null }>(res);
  return body.type ?? null;
}

/**
 * Variant, mått, material och nypris för modellen säljaren valde (uppföljningsfrågan efter valet). `failed`: frågan gav inget svar. `model`: modellen frågan gällde, så att
 * servern kan ignorera ett sent svar på en tidigare fråga.
 */
export async function postExternalSpecs(jobId: string, payload: ({ answer: string; links: string[] } | { failed: string }) & { model: string }): Promise<void> {
  const res = await authFetch(`/api/jobs/${jobId}/external-specs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  await json(res);
}

/** Referensbilder ur Googles bildsök, rådata per modell. Servern väljer och kontrollerar dem. */
export async function postExternalImages(jobId: string, groups: Array<{ model: string; rows: unknown[] }>, final = true): Promise<{ set: string[]; none: string[] }> {
  const res = await authFetch(`/api/jobs/${jobId}/external-images`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groups, final }) });
  const body = await json<{ set?: string[]; none?: string[] }>(res);
  return { set: body.set ?? [], none: body.none ?? [] };
}

/**
 * Prisförslag på bara märke och modell, utan jobb och utan bilder.
 *
 * Startas i samma ögonblick som säljaren lämnar startsidan och löper medan de filmar. Prismotorn
 * svarar på ungefär 5-11 s; en varvfilmning tar 30-40. Priset är alltså framme innan de ens tryckt
 * stopp, och ligger färdigt när prisvyn öppnas.
 */
export async function fetchPrice(identity: FurnitureIdentity): Promise<PriceEstimate> {
  const res = await authFetch("/api/price", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ brand: identity.brand, model: identity.model }),
  });
  const body = await json<{ price: PriceEstimate }>(res);
  return body.price;
}

/** Säljarens modellval. Startar fas 2: annonsen byggs på valet och priset räknas när skicket är klart. */
export async function selectModel(
  jobId: string,
  choice: { candidate?: ModelCandidate; manualModel?: string },
  /** Frågas AI-läget efter varianten, måtten, materialet och nypriset för valet väntar servern in svaret (postExternalSpecs) i stället för att söka själv. */
  opts: { externalSpecs?: boolean } = {},
): Promise<void> {
  const res = await authFetch(`/api/jobs/${jobId}/model`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...choice, ...(opts.externalSpecs ? { externalSpecs: true } : {}) }),
  });
  await json(res);
}

/**
 * "Ingen av dem" — be om fyra nya modellförslag.
 *
 * Servern svarar så fort jobbet står i sökläge och söker vidare i bakgrunden, så anropet är kort och
 * skärmen kan visa väntan direkt. De avfärdade förslagen ligger på jobbet och skickas därifrån som
 * förbudslista — klienten behöver inte bära listan, och en omladdning tappar den inte.
 */
export async function findMoreModels(jobId: string): Promise<void> {
  const res = await authFetch(`/api/jobs/${jobId}/model/more`, { method: "POST" });
  await json(res);
}

/**
 * Säljarens svar om pälsdjur, lukt — och för stolar hur många som säljs.
 *
 * Ställs medan annonsen byggs och sparas på jobbet, inte i webbläsaren: det är annonstexten som ska
 * bära dem, och den sätts samman på servern vid publiceringen — långt efter att den här fliken är
 * stängd.
 */
export async function saveDisclosures(
  jobId: string,
  svar: { pets: boolean; smell: boolean; smellNote?: string | null; chairCount?: number | null },
): Promise<void> {
  const res = await authFetch(`/api/jobs/${jobId}/disclosures`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(svar),
  });
  await json(res);
}

/** Kör om pipelinen på de bildrutor jobbet redan har — ingen ny filmning, ingen ny uppladdning. */
export async function retryJob(jobId: string): Promise<{ jobId: string; imageCount: number }> {
  const res = await authFetch(`/api/jobs/${jobId}/retry`, { method: "POST" });
  return json(res);
}

/**
 * Säljarens prisspann: startpriset annonsen läggs upp med, och golvet den veckovisa sänkningen
 * stannar på.
 *
 * Sparas på jobbet, inte i webbläsaren: det är servern som sänker priset varje vecka, långt efter att
 * den här fliken är stängd.
 */
export async function savePricePlan(
  jobId: string,
  plan: { startPrice: number; floorPrice: number; weeklyDropPct?: number },
): Promise<PriceLadder> {
  const res = await authFetch(`/api/jobs/${jobId}/price-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(plan),
  });
  const body = await json<{ ladder: PriceLadder }>(res);
  return body.ladder;
}

/**
 * Var utläggningen står, och vad som skulle läggas ut.
 *
 * Pollas medan status är "publishing": Tradera köar annonsen och kön tar 10-60 s, så servern svarar
 * direkt och arbetar vidare i bakgrunden. Namnet på anropet är marknadsplatsens, för det är den
 * servern talar med — men det säljaren beställer är en försäljning, se SellWithLoopa.
 */
export async function getTraderaState(jobId: string, partner: string | null = null): Promise<TraderaState> {
  // Partnern säljaren kom via (lib/partner.ts): då räknar servern villkoren med 0 % provision.
  const res = await authFetch(`/api/jobs/${jobId}/tradera${partner ? `?partner=${encodeURIComponent(partner)}` : ""}`);
  return json(res);
}

/** Lägger ut möbeln till salu: en riktig Tradera-annons på Loopas konto. Svarar innan den är uppe. */
export async function publishToTradera(
  jobId: string,
  opts: { anvandGratis?: boolean; partner?: string | null; ersattning?: ErsattningsTyp | null; namn?: string | null } = {},
): Promise<TraderaState> {
  const res = await authFetch(`/api/jobs/${jobId}/tradera`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ anvandGratis: opts.anvandGratis === true, partner: opts.partner ?? null, ersattning: opts.ersattning ?? null, namn: opts.namn ?? null }),
  });
  return json(res);
}

/** Massproductions-credits: summan och en post per möbel. Se server/src/massproductions.ts. */
export async function getMinaCredits(): Promise<MinaCredits> {
  return json(await authFetch("/api/salj/credits"));
}

// ---- inbjudningar (/api/salj/inbjudan) ----

export async function getMinInbjudan(): Promise<MinInbjudan> {
  return json(await authFetch("/api/salj/inbjudan"));
}

/**
 * Vem som bjöd in, för landningssidan. UTAN inloggning — den som öppnar länken har sällan ett konto.
 * Null när koden inte finns; sidan visar då sin vanliga rubrik.
 */
export async function hamtaInbjudare(kod: string): Promise<{ namn: string | null } | null> {
  const res = await fetch(`/api/salj/inbjudan/fran/${encodeURIComponent(kod)}`);
  if (!res.ok) return null;
  return res.json();
}

/** Vem som bjöd in det inloggade kontot, så länge inbjudan är öppen (första annonsen inte upplagd). */
export async function hamtaMinInbjudare(): Promise<{ oppen: boolean; namn: string | null }> {
  return json(await authFetch("/api/salj/inbjudan/inbjuden"));
}

/** En ny gratisförsäljning som inbjudaren inte sett än. Driver popupen. */
export async function hamtaNyKredit(): Promise<{
  kredit: { id: string; kalla: "inbjudan" | "gava"; van: string | null; garUt: string } | null;
}> {
  return json(await authFetch("/api/salj/inbjudan/nytt"));
}

/** Popupen är stängd och visas inte igen. */
export async function markeraKreditVisad(id: string): Promise<void> {
  await authFetch(`/api/salj/inbjudan/visad/${encodeURIComponent(id)}`, { method: "POST" });
}

/** Den nyss registrerade kom via en länk. Utfallet spelar ingen roll för klienten — koden töms oavsett. */
export async function gorInbjudningsansprak(kod: string): Promise<{ utfall: string }> {
  return json(
    await authFetch("/api/salj/inbjudan/ansprak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kod }),
    }),
  );
}

// ---- affiliate (/api/salj/affiliate, /api/admin/affiliate) ----

/** Användarens affiliate-länk och vad den gett. Skapar koden första gången. */
export async function getMinAffiliate(): Promise<MinAffiliate> {
  return json(await authFetch("/api/salj/affiliate"));
}

/** Den nyss registrerade kom via en affiliate-länk. Koden töms oavsett utfall. */
export async function gorAffiliateAnsprak(kod: string): Promise<{ utfall: string }> {
  return json(
    await authFetch("/api/salj/affiliate/ansprak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kod }),
    }),
  );
}

export async function listaAffiliateProvisioner(): Promise<{ rader: AdminAffiliateRad[] }> {
  return json(await authFetch("/api/admin/affiliate"));
}

/** Admin har betalat ut provisionerna för hand. Svaret är hur många som byttes till utbetalda. */
export async function markeraAffiliateUtbetalda(ids: string[]): Promise<{ antal: number }> {
  return json(
    await authFetch("/api/admin/affiliate/utbetald", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );
}

/**
 * Glömt lösenord: servern mejlar länken (server/src/losenord.ts). Utan inloggning — den som glömt
 * sitt lösenord har ingen session. Svarar likadant om kontot finns eller inte.
 */
export async function begarAterstallning(email: string): Promise<void> {
  const res = await fetch("/api/losenord/aterstall", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (res.status === 429) throw new Error("rate limit");
  await json<{ ok: true }>(res);
}

/** Tyst. En mätning som inte gick fram får aldrig märkas av den som delade länken. */
export function loggaLankKopierad(kanal: "kopiera" | "dela"): void {
  void authFetch("/api/salj/inbjudan/handelse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event: "invite_link_copied", kanal }),
  }).catch(() => undefined);
}

// ---- utbetalningar (adminpanelen) ----

export async function listaUtbetalningar(): Promise<{ rader: UtbetalningsRad[] }> {
  return json(await authFetch("/api/admin/utbetalningar"));
}

/** Markerar möbeln utbetald. Görs EFTER att pengarna skickats — trycket är kvittot, inte överföringen. */
export async function markeraUtbetald(productId: string, mobelprisSek: number | null): Promise<UtbetalningsRad> {
  return json(
    await authFetch(`/api/admin/utbetalningar/${encodeURIComponent(productId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobelprisSek }),
    }),
  );
}

/**
 * Den publika annonsen bakom ett Loopa-ID.
 *
 * ENDA anropet i klienten som går utan Authorization-huvud, och det är avsiktligt: sidan öppnas av
 * någon som läst ett ID i en Tradera-annons och inte har något konto hos oss. Ett authFetch här hade
 * gjort ett publikt kort inloggningspliktigt i det ögonblick en session råkade finnas.
 */
export async function fetchPublicCard(loopaId: string): Promise<PublicCard> {
  const res = await fetch(`/api/cards/${encodeURIComponent(loopaId)}`);
  return json(res);
}

/**
 * En fråga om möbeln på en annons.
 *
 * Går utan Authorization-huvud av samma skäl som kortet själv: chatten sitter på kortet, och kortet
 * läses av någon som kom från en annons. Servern bygger sitt underlag ur det publika kortet, så
 * frågan bär ingen kontext — bara ID:t avgör vad boten kan se.
 */
/**
 * Startsidans chatt. Ingen möbel, inget Loopa-ID — bara en fråga om hur tjänsten fungerar.
 *
 * Egen väg och inte `askListing` med tomt kort: den chatten svarar UR ett kort och märker varje svar
 * med `source`, alltså om det står där eller inte. Den här har inget kort att stå på, och den
 * märkningen vore meningslös. Två frågor, två vägar.
 */
export async function askSalj(
  question: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  /**
   * Vad samtalet hör ihop med.
   *
   * Servern skriver ned frågan och svaret (server/src/data/samtal.ts). `samtal` håller ihop turerna
   * till en tråd, `sess` lägger tråden bredvid flödesstegen den fördes i, och `uid` finns bara för
   * den som redan loggat in — de flesta som frågar har inte det, och ska inte behöva det.
   */
  spar: { samtal: string; sess: string | null; uid: string | null; steg: string | null } | null = null,
): Promise<{ answer: string }> {
  const res = await fetch("/api/salj/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, history, ...(spar ?? {}) }),
  });
  return json(res);
}

/**
 * Säljguiden (server/src/saljGuide.ts): en fråga från ett steg i säljflödet.
 *
 * Fungerar både utloggad och inloggad — filmningen sker före kontot. Är säljaren inloggad följer
 * token med, och då får guiden svara om säljarens egen möbel (`jobId`). Utan token blir det en
 * vanlig processguide; servern släpper aldrig ut någon annans möbel.
 */
export async function askGuide(
  question: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  steg: string,
  jobId: string | null,
  spar: { samtal: string; sess: string | null; uid: string | null } | null = null,
): Promise<{ answer: string; andring: GuideAndring | null }> {
  const headers = new Headers({ "Content-Type": "application/json" });
  try {
    await setAuthHeader(headers);
  } catch {
    // Utloggad: en vanlig processguide.
  }
  const res = await fetch("/api/salj/guide", {
    method: "POST",
    headers,
    body: JSON.stringify({ question, history, steg, jobId, ...(spar ?? {}) }),
  });
  return json(res);
}

/** En ändring guiden gjort: vad som ändrades i klartext, och id:t att ångra den med. */
export interface GuideAndring {
  sammanfattning: string[];
  angraId: string;
}

/** Ångrar en ändring guiden gjort — återställer exakt det som stod innan. */
export async function angraGuideAndring(angraId: string): Promise<void> {
  const headers = new Headers({ "Content-Type": "application/json" });
  try {
    headers.set("Authorization", `Bearer ${await accessToken()}`);
  } catch {
    // Utan inloggning finns inget att ångra; servern svarar då nej.
  }
  await json(await fetch("/api/salj/guide/angra", { method: "POST", headers, body: JSON.stringify({ angraId }) }));
}

export async function askListing(
  loopaId: string,
  question: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<CardAnswer> {
  const res = await fetch(`/api/cards/${encodeURIComponent(loopaId)}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, history }),
  });
  return json(res);
}

export function debugUrl(jobId: string): string {
  return `/api/jobs/${jobId}/debug`;
}

export async function getDebugTrace(id: string): Promise<DebugTrace> {
  const res = await authFetch(debugUrl(id));
  return json(res);
}

export async function getJob(id: string): Promise<ConditionJob> {
  const res = await authFetch(`/api/jobs/${id}`);
  return json(res);
}

/**
 * Tar bort annonsen — möbeln, bildrutorna och kortet.
 *
 * Servern avgör om det får ske: en möbel som ligger ute till salu eller som någon köpt går inte att
 * ta bort, och beskedet om varför kommer därifrån (se handleDeleteJob i server/src/server.ts).
 * Klienten ska inte gissa den regeln i en inaktiverad knapp — då hade två ställen behövt hålla
 * samma lista aktuell.
 */
export async function deleteJob(id: string): Promise<void> {
  const res = await authFetch(`/api/jobs/${id}`, { method: "DELETE" });
  await json(res);
}

export async function listJobs(): Promise<JobSummary[]> {
  const res = await authFetch("/api/jobs");
  return json(res);
}

/**
 * Hämtar bildkakan.
 *
 * Bild-URL:erna nedan sätts som `src` på `<img>` och kan inte bära något Authorization-huvud. Servern
 * utfärdar i stället en signerad HttpOnly-kaka mot säljarens token, som webbläsaren skickar med av
 * sig själv på samma ursprung. Utan det här anropet svarar bildvägarna 401.
 *
 * Körs en gång per inloggning; kakan lever ett dygn.
 */
export async function ensureMediaSession(): Promise<{ isAdmin: boolean; isIntern: boolean }> {
  const res = await authFetch("/api/session", { method: "POST" });
  if (!res.ok) throw new Error(`Kunde inte upprätta bildsession: ${res.status}`);
  // Svaret säger också om kontot är admin. Rollen avgörs på servern — det här är bara beskedet om
  // huruvida adminingången ska ritas, och den som fejkar flaggan i klienten får 404 på varje väg.
  const body = (await res.json().catch(() => ({}))) as { isAdmin?: boolean; isIntern?: boolean };
  return { isAdmin: !!body.isAdmin, isIntern: !!body.isIntern || !!body.isAdmin };
}

/** Alla konton, för adminpanelen. Svarar 404 för alla andra än adresserna i serverns admin.ts. */
export async function listUsers(): Promise<AdminUsers> {
  const res = await authFetch("/api/admin/users");
  return json(res);
}

/**
 * Alla annonser vi fått in, med läge, priser, tider och mätning.
 *
 * En rad per JOBB och inte per butiksvara: de som aldrig blev en annons är halva anledningen till att
 * listan finns. Se server/src/adminAnnonser.ts.
 */
export async function listAnnonser(): Promise<AdminAnnonser> {
  return json(await authFetch("/api/admin/annonser"));
}

export async function getAnnons(loopaId: string): Promise<AdminAnnonsDetalj> {
  return json(await authFetch(`/api/admin/annonser/${encodeURIComponent(loopaId)}`));
}

/**
 * Ändrar en annons och får tillbaka den som den blev.
 *
 * PATCH: kroppen är en delmängd. Ett fält som inte nämns lämnas i fred, och `null` betyder
 * uttryckligen tomt — skillnaden är hela överstyrningslagret (server/src/butik/overrides.ts).
 */
/** Startar annonsgranskaren. Kör i bakgrunden; resultatet läses ur annonsens detalj. */
export async function startaGranskning(loopaId: string): Promise<void> {
  await json(await authFetch(`/api/admin/annonser/${encodeURIComponent(loopaId)}/granska`, { method: "POST" }));
}

/** Provkör redigeringsrobotarna: byt ett ord mot en synonym på Blocket och Facebook, eller ångra. */
export async function provRedigering(loopaId: string, riktning: "andra" | "angra"): Promise<void> {
  await json(
    await authFetch(`/api/admin/annonser/${encodeURIComponent(loopaId)}/provredigering`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ riktning }),
    }),
  );
}

export async function patchAnnons(loopaId: string, andring: AnnonsAndring): Promise<AdminAnnonsDetalj> {
  return json(
    await authFetch(`/api/admin/annonser/${encodeURIComponent(loopaId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(andring),
    }),
  );
}

/**
 * Alla köp, med arbetslistan överst.
 *
 * En rad per ORDER och inte per annons: en möbel kan säljas mer än en gång om något går åter, och
 * frågan panelen ställer här är "vad ska köras hem", inte "vad har vi fått in".
 */
export async function listaOrdrar(): Promise<AdminOrdrar> {
  return json(await authFetch("/api/admin/ordrar"));
}

export async function getOrderDetalj(id: string): Promise<AdminOrderDetalj> {
  return json(await authFetch(`/api/admin/ordrar/${encodeURIComponent(id)}`));
}

/** Bokar frakt, markerar levererad eller skriver en anteckning. Svaret är ordern som den blev. */
export async function andraOrder(id: string, atgard: OrderAtgard): Promise<AdminOrderDetalj> {
  return json(
    await authFetch(`/api/admin/ordrar/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(atgard),
    }),
  );
}

/** Efterlysningarna, nyast först. Utkasten från direktsvepet är redan bortsållade på servern. */
export async function listaEfterlysningar(): Promise<{ poster: AdminEfterlysning[] }> {
  return json(await authFetch("/api/admin/efterlysningar"));
}

/** Vad vi har som ligger i närheten. Ett förslag att titta på, inte en matchning. */
export async function efterlysningKandidater(id: string): Promise<{ poster: EfterlysningKandidat[] }> {
  return json(await authFetch(`/api/admin/efterlysningar/${encodeURIComponent(id)}/kandidater`));
}

/** Skickar tipset. POST och inte PATCH: det som händer är att ett brev lämnar huset. */
export async function skickaEfterlysningTips(
  id: string,
  produkt: string,
  halsning?: string,
): Promise<{ skickat: boolean; till: string }> {
  return json(
    await authFetch(`/api/admin/efterlysningar/${encodeURIComponent(id)}/tips`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ produkt, halsning }),
    }),
  );
}

/** Tradera-posten: det Gmail-bevakaren sett, nyast först, med bevakarens läge. */
export async function listTraderaPost(): Promise<TraderaPosten> {
  return json(await authFetch("/api/admin/tradera-post"));
}

/** Läser Gmail nu i stället för att vänta på timern. Svaret är hela posten igen plus räkningen. */
export async function hamtaTraderaPost(): Promise<TraderaPosten> {
  return json(await authFetch("/api/admin/tradera-post/hamta", { method: "POST" }));
}

export async function markeraTraderaPost(id: string, hanterad: boolean): Promise<TraderaPost> {
  return json(
    await authFetch(`/api/admin/tradera-post/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hanterad }),
    }),
  );
}

/** Robotarnas hälsokontroll: senaste rapporten och en månads historik. */
export async function hamtaRobotHalsa(): Promise<RobotHalsaSvar> {
  return json(await authFetch("/api/admin/robothalsa"));
}

/** Kör kontrollen nu. Tar några minuter — Blocket och Facebook öppnas i en webbläsare var. */
export async function korRobotHalsa(): Promise<RobotHalsaSvar> {
  return json(await authFetch("/api/admin/robothalsa/kor", { method: "POST" }));
}

/** Ett kontos jobb, i samma form som profilens egen lista. */
export async function listUserJobs(userId: string): Promise<JobSummary[]> {
  const res = await authFetch(`/api/admin/users/${encodeURIComponent(userId)}/jobs`);
  return json(res);
}

export function imageUrl(jobId: string, imageId: string): string {
  return `/api/jobs/${jobId}/images/${imageId}`;
}

/**
 * Omslaget: säljarens möbel urklippt mot vitt. En fil per jobb, byggd av servern (pipeline/cutout.ts).
 *
 * Ingen bild-id i adressen — urklippet är HÄRLETT ur en av bildrutorna, inte en av dem.
 */
export function coverUrl(jobId: string): string {
  return `/api/jobs/${jobId}/cover`;
}

export function cropUrl(jobId: string, cropPath: string): string {
  const filename = cropPath.split("/").pop();
  return `/api/jobs/${jobId}/crops/${filename}`;
}

export async function actOnDamage(
  jobId: string,
  damageId: string,
  action: "confirm" | "reject" | "edit",
  patch?: Partial<Pick<Damage, "type" | "part" | "semanticLocation" | "severity" | "impact" | "description">>,
): Promise<ConditionResult> {
  const res = await authFetch(`/api/jobs/${jobId}/damages/${damageId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, patch }),
  });
  return json(res);
}

export interface DisputeResult {
  verdict: "REMOVE" | "KEEP";
  reason: string;
  result: ConditionResult;
}

/** Seller disputes one finding and backs it with a fresh close-up; Gemini adjudicates. */
export async function disputeDamage(jobId: string, damageId: string, dataUrl: string): Promise<DisputeResult> {
  const res = await authFetch(`/api/jobs/${jobId}/damages/${damageId}/dispute`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataUrl }),
  });
  return json(res);
}

export interface AddFromPhotoResult {
  added: boolean;
  reason: string;
  result: ConditionResult;
}

/** Seller photographs damage the walkaround missed; Gemini describes it and it joins the findings. */
export async function addDamageFromPhoto(jobId: string, dataUrl: string): Promise<AddFromPhotoResult> {
  const res = await authFetch(`/api/jobs/${jobId}/damages/from-photo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataUrl }),
  });
  return json(res);
}

/**
 * Säljarens rättelser av annonsens uppgifter — måtten och beskrivningen.
 *
 * Skickar bara de fält som ändrats: en tom `attributes` betyder "ta bort alla rader" och inte
 * "rör dem inte", så en delvis patch måste vara delvis hela vägen ner. Svaret är hela
 * `ConditionResult`, som resten av jobbets skrivningar — vyn byter ut sitt tillstånd mot det i
 * stället för att gissa vad servern gjorde med indata.
 */
/** Annonstexten som den står (eller skulle stå) på Tradera. Se handleGetAdText i server/src/server.ts. */
export async function getAdText(jobId: string): Promise<AdText> {
  const res = await authFetch(`/api/jobs/${jobId}/annonstext`);
  return json(res);
}

export async function saveListingDetails(
  jobId: string,
  patch: { attributes?: ListingAttribute[]; description?: string; conditionText?: string },
): Promise<ConditionResult> {
  const res = await authFetch(`/api/jobs/${jobId}/listing`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return json(res);
}

export async function addDamage(
  jobId: string,
  damage: Pick<Damage, "type" | "part" | "semanticLocation" | "severity" | "impact" | "description">,
): Promise<ConditionResult> {
  const res = await authFetch(`/api/jobs/${jobId}/damages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(damage),
  });
  return json(res);
}

/**
 * Datasetet: en rad per möbel med allt vi vet om den, och med AI:ns ord skilda från människans.
 *
 * Egen väg och inte en utökning av `listAnnonser`: de två svarar på olika frågor, och den här bär
 * varje fynd med sitt före och efter. Se server/src/data/dataset.ts.
 */
export async function listData(): Promise<DataSvar> {
  return json(await authFetch("/api/admin/data"));
}

/** Resorna genom uppladdningen: kartan, var de fastnar, och besöken. Se server/src/data/resor.ts. */
export async function getResor(dagar: number): Promise<ResorSvar> {
  return json(await authFetch(`/api/admin/resor?dagar=${dagar}`));
}

/** En resa i sin helhet, punkt för punkt. */
export async function getResa(sess: string): Promise<Resa> {
  return json(await authFetch(`/api/admin/resor/${encodeURIComponent(sess)}`));
}

/** Nordstjärnans mål. Samma för alla admins. Se server/src/data/mal.ts. */
export async function getMal(): Promise<Mal> {
  return json(await authFetch("/api/admin/mal"));
}

export async function sparaMal(mal: Pick<Mal, "matt" | "perVecka">): Promise<Mal> {
  return json(
    await authFetch("/api/admin/mal", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mal),
    }),
  );
}

/** Översikten: hur det går för Loopa, med användarna först. Se server/src/data/oversikt.ts. */
export async function getOversikt(dagar: number): Promise<Oversikt> {
  return json(await authFetch(`/api/admin/oversikt?dagar=${dagar}`));
}

/**
 * Trafiken: varifrån besökarna kommer och hur de rör sig. Se server/src/data/besok.ts.
 */
export async function getTrafik(dagar: number): Promise<TrafikSvar> {
  return json(await authFetch(`/api/admin/trafik?dagar=${dagar}`));
}

/** Kundresan för en period, valfritt för en kanal och en enhet. Se server/src/data/kundresa.ts. */
export async function getKundresa(dagar: number, kanal: string | null, enhet: string | null): Promise<Kundresa> {
  const q = new URLSearchParams({ dagar: String(dagar) });
  if (kanal) q.set("kanal", kanal);
  if (enhet) q.set("enhet", enhet);
  return json(await authFetch(`/api/admin/kundresa?${q}`));
}

/** Kampanjlänkarna, med ställena en länk kan ligga på och sidorna den kan leda till. */
export async function getKampanjer(): Promise<Kampanjer> {
  return json(await authFetch("/api/admin/kampanjer"));
}

export async function skapaKampanj(namn: string, plats: string, mal: string): Promise<Kampanj> {
  return json(
    await authFetch("/api/admin/kampanjer", {
      method: "POST",
      body: JSON.stringify({ namn, plats, mal }),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

export async function taBortKampanj(kod: string): Promise<void> {
  await json(await authFetch(`/api/admin/kampanjer/${encodeURIComponent(kod)}`, { method: "DELETE" }));
}

/** Vilka som är inne just nu, de senaste fem minuterna. */
export async function getKundresaLive(): Promise<KundresaLive> {
  return json(await authFetch("/api/admin/kundresa/live"));
}

/** Ett besök, punkt för punkt: sidorna, butikens händelser, trycken och säljflödet. */
export async function getKundresaTidslinje(sess: string): Promise<KundresaTidslinje> {
  return json(await authFetch(`/api/admin/kundresa/${encodeURIComponent(sess)}`));
}

/**
 * Samtalen i "Hur fungerar det?".
 *
 * Egen väg och inte ett fält i `listData`: de flesta samtal har ingen möbel, och panelens tyngsta
 * anrop ska inte växa med varje fråga någon ställer. Se server/src/data/samtal.ts.
 */
export async function listSamtal(): Promise<{ samtal: Samtal[] }> {
  return json(await authFetch("/api/admin/data/samtal"));
}

export async function getDataObjekt(id: string): Promise<DataObjekt> {
  return json(await authFetch(`/api/admin/data/${encodeURIComponent(id)}`));
}

/**
 * Frågar chatten om datan. `id` fokuserar svaret på en enskild möbel; utan den svarar den på
 * helheten.
 */
export async function fragaData(
  fraga: string,
  id: string | null,
  historik: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<{ answer: string; belagt: boolean }> {
  return json(
    await authFetch("/api/admin/data/fraga", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fraga, id, historik }),
    }),
  );
}

/**
 * Säljarens omdöme om processen, från kvittot.
 *
 * FÅR INTE KASTA. Rutan öppnas efter att möbeln redan är överlämnad, i ett flöde där säljaren inte
 * har något ärende kvar — ett fel här är alltså ett fel i något de gjorde oss en tjänst med. Svaret
 * är därför ett ja eller ett nej, och rutan tackar likadant i båda fallen.
 */
export async function skickaFeedback(input: {
  jobId?: string | null;
  betyg: number | null;
  text: string | null;
}): Promise<boolean> {
  try {
    const res = await authFetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Alla omdömen, nyast först, med snittbetyget. Adminpanelens feedbackflik. */
export async function listaFeedback(): Promise<AdminFeedbackSvar> {
  return json(await authFetch("/api/admin/feedback"));
}

export interface AdressForslag {
  id: string;
  huvud: string;
  rest: string | null;
}

export interface AdressTraff {
  gatuadress: string | null;
  postnummer: string | null;
  ort: string | null;
}

/**
 * Förslag på adresser till registreringen. Publik och utan token — den som registrerar sig har inget
 * konto än. Ett fel blir en tom lista: förslagen är en genväg, och fältet fungerar utan dem.
 */
export async function adressForslag(q: string, ort: string, session: string): Promise<AdressForslag[]> {
  const params = new URLSearchParams({ q, session });
  if (ort) params.set("ort", ort);
  try {
    const res = await fetch(`/api/adress/forslag?${params}`, { headers: { Accept: "application/json" } });
    if (!res.ok) return [];
    return ((await res.json()) as { forslag: AdressForslag[] }).forslag;
  } catch {
    return [];
  }
}

/** Gatan, postnumret och orten för ett valt förslag. Kastar — anroparen lämnar då fälten som de är. */
export async function adressDetalj(id: string, session: string): Promise<AdressTraff> {
  const params = new URLSearchParams({ id, session });
  const res = await fetch(`/api/adress/detalj?${params}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Adressen kunde inte slås upp (${res.status})`);
  return (await res.json()) as AdressTraff;
}

/**
 * Adressen vid en position, för "Använd min nuvarande adress". null = ingen adress där (eller utanför
 * Sverige). Kastar när uppslaget inte gick att göra alls.
 */
export async function adressFranPosition(lat: number, lng: number): Promise<AdressTraff | null> {
  const params = new URLSearchParams({ lat: lat.toFixed(6), lng: lng.toFixed(6) });
  const res = await fetch(`/api/adress/har?${params}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Adressen kunde inte hämtas (${res.status})`);
  return ((await res.json()) as { traff: AdressTraff | null }).traff;
}

/**
 * Säljarens variant — "2-sitssoffa", "fåtölj". Servern skriver om annonsen och hämtar måtten för
 * just den varianten, så anropet är mer än ett sparat fält.
 */
export async function selectVariant(jobId: string, variant: string): Promise<void> {
  const res = await authFetch(`/api/jobs/${jobId}/variant`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variant }),
  });
  await json<{ ok: true }>(res);
}

/**
 * Allt om ett konto, för adminens profilsida.
 *
 * Eget anrop per konto — adressen finns inte i användarlistan, och ska inte finnas där. Se
 * kontoDetalj på servern.
 */
export async function hamtaKonto(userId: string): Promise<AdminKontoDetalj> {
  const res = await authFetch(`/api/admin/users/${encodeURIComponent(userId)}`);
  return json<AdminKontoDetalj>(res);
}

/** Vad en radering av kontot skulle ta bort, och vad som stoppar den. Läser bara. */
export async function hamtaRaderingsunderlag(userId: string): Promise<RaderingsUnderlag> {
  const res = await authFetch(`/api/admin/users/${encodeURIComponent(userId)}/radering`);
  return json<RaderingsUnderlag>(res);
}

/**
 * Raderar kontot och allt dess innehåll. Går inte att ångra.
 *
 * `bekraftelse` är kontots e-postadress, inskriven för hand — servern raderar ingenting utan den.
 * Ett 409 bär `hinder`, listan över vad som måste lösas först; det kastas som ett fel med listan i
 * meddelandet, så panelen kan visa den som den är.
 */
export async function raderaKonto(userId: string, bekraftelse: string): Promise<RaderingsResultat> {
  const res = await authFetch(`/api/admin/users/${encodeURIComponent(userId)}/radera`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bekraftelse }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; hinder?: string[] };
    const hinder = body.hinder?.length ? `\n• ${body.hinder.join("\n• ")}` : "";
    throw new Error(`${body.error ?? `Raderingen misslyckades (${res.status}).`}${hinder}`);
  }
  return res.json() as Promise<RaderingsResultat>;
}

/** Alla som går att skriva till: profiler med både e-post och förnamn. Adminbehörighet krävs. */
export async function utskickMottagare(): Promise<UtskickLista> {
  return json(await authFetch("/api/admin/utskick/mottagare"));
}

/**
 * Startar utskicket och får tillbaka läget direkt.
 *
 * Servern svarar innan breven gått iväg — åttio brev tar minuter, och ett anrop som väntar ut dem
 * dör på vägen. Följ förloppet med `utskickLage`.
 */
export async function startaUtskick(
  amne: string,
  brev: string,
  mottagare: string[],
  typ: "anvandare" | "nya" = "anvandare",
): Promise<UtskickLage> {
  // Till nya går adresserna som `adresser`: servern slår inte upp dem i profiltabellen.
  const res = await authFetch("/api/admin/utskick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(typ === "nya" ? { typ, amne, brev, adresser: mottagare } : { typ, amne, brev, mottagare }),
  });
  return json(res);
}

export async function utskickLage(): Promise<UtskickLage> {
  return json(await authFetch("/api/admin/utskick/lage"));
}

/** Adresserna som redan fått brevet med den här ämnesraden. De hoppas över vid nästa utskick. */
export async function utskickSkickade(amne: string): Promise<string[]> {
  const d = await json<{ skickade: string[] }>(await authFetch(`/api/admin/utskick/skickade?amne=${encodeURIComponent(amne)}`));
  return d.skickade;
}

// ---------------------------------------------------------------------------
// Facebook-distributionen (adminpanelen)
// ---------------------------------------------------------------------------

import type {
  FacebookGroup,
  FacebookGroupDetail,
  FacebookGroupRow,
  FacebookListingChannels,
  FacebookManualAction,
  FacebookOperatorProfile,
  FacebookOverview,
  FacebookPublications,
  FacebookRunKind,
  FacebookSettings,
} from "./types";

export async function getFacebookOverview(): Promise<FacebookOverview> {
  return json(await authFetch("/api/admin/facebook"));
}

export async function listFacebookGroups(filter: { membership?: string | null; ads?: string | null; enabled?: boolean | null; q?: string | null } = {}): Promise<{ grupper: FacebookGroupRow[] }> {
  const p = new URLSearchParams();
  if (filter.membership) p.set("membership", filter.membership);
  if (filter.ads) p.set("ads", filter.ads);
  if (filter.enabled === true) p.set("enabled", "1");
  if (filter.enabled === false) p.set("enabled", "0");
  if (filter.q) p.set("q", filter.q);
  const qs = p.toString();
  return json(await authFetch(`/api/admin/facebook/grupper${qs ? `?${qs}` : ""}`));
}

export async function getFacebookGroup(id: string): Promise<FacebookGroupDetail> {
  return json(await authFetch(`/api/admin/facebook/grupper/${encodeURIComponent(id)}`));
}

export async function patchFacebookGroup(
  id: string,
  patch: { enabledForDistribution?: boolean; resetMembership?: boolean; membershipStatus?: string; note?: string },
): Promise<{ grupp: FacebookGroup }> {
  return json(
    await authFetch(`/api/admin/facebook/grupper/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  );
}

export async function listFacebookPublications(): Promise<FacebookPublications> {
  return json(await authFetch("/api/admin/facebook/publiceringar"));
}

export async function retryFacebookPublication(body: { kind: "marketplace" | "group"; listingId: string; groupId?: string | null; confirmedNoDuplicate?: boolean }): Promise<{ ok: true }> {
  return json(
    await authFetch("/api/admin/facebook/publiceringar/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  );
}

export async function getFacebookListingChannels(loopaId: string): Promise<FacebookListingChannels> {
  return json(await authFetch(`/api/admin/facebook/annons/${encodeURIComponent(loopaId)}`));
}

export async function koaFacebook(loopaId: string): Promise<{ marketplace: string; marketplaceReason: string | null; groupsCreated: number; groupsExisting: number; reason: string | null }> {
  return json(await authFetch(`/api/admin/facebook/annons/${encodeURIComponent(loopaId)}/koa`, { method: "POST" }));
}

export async function patchFacebookSettings(patch: {
  operatorProfile?: Partial<FacebookOperatorProfile>;
  discoveryPaused?: boolean;
  autoJoinPaused?: boolean;
  marketplacePaused?: boolean;
  groupPublishingPaused?: boolean;
  maxGroupsPerListing?: number | null;
  maxGroupPostsPerDay?: number | null;
}): Promise<{ installningar: FacebookSettings }> {
  return json(
    await authFetch("/api/admin/facebook/installningar", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }),
  );
}

export async function startFacebookRun(kind: FacebookRunKind, opts: { groupIds?: string[]; max?: number } = {}): Promise<{ started: boolean; reason: string | null }> {
  return json(
    await authFetch("/api/admin/facebook/kor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, ...opts }) }),
  );
}

export async function resolveFacebookAction(id: string): Promise<{ atgard: FacebookManualAction }> {
  return json(await authFetch(`/api/admin/facebook/atgarder/${encodeURIComponent(id)}/klar`, { method: "POST" }));
}
