import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  // no .env file yet — GEMINI_API_KEY must be set some other way, checked below.
}
import { createJob, failOrphanedJobs, getJob, getJobSync, jobDir, listJobs, ownerIdOf, persist, markJobRemoved, getDebugTrace, watchJobDeadline } from "./jobStore.js";
import { createConditionJob, readIdentity, type CreateJobBody } from "./jobCreate.js";
import { missingForPublish } from "./pipeline/tasks.js";
import { costSummary } from "./cost/jobCost.js";
import { CONDITION_RETRY_MIN_SEK, canSpend, newJobCost } from "./cost/ledger.js";
import { slugKey } from "./research/normalize.js";
import { runConditionGrading } from "./pipeline/run.js";
import { gradeCondition } from "./pipeline/grade.js";
import { adjudicateDispute } from "./pipeline/dispute.js";
import { checkApiKey } from "./apiAuth.js";
import { adminEmails, isInternEmail, kontoDetalj, listAccounts } from "./admin.js";
import { guestFromRequest, identityFromRequest, issueGuestToken, issueMediaCookie, mediaSecretIsEphemeral, type Identity } from "./identity.js";
import { AuthUnavailableError } from "./supabaseAuth.js";
import { estimatePrice, repriceResult, synkaStolpris } from "./pricing.js";
import { MAX_ANTAL_STOLAR } from "./stolPris.js";
import { classifyAttribute } from "./research/attributeKinds.js";
import { renaTyp } from "./candidateType.js";
import { applyExternalIdentification, applyExternalImages, applyExternalSpecs, expectExternalSpecs, failExternalIdentification, finalizeWithModel, findMoreCandidates, furnitureTypeOf, runIdentify } from "./pipeline/identify.js";
import type { Resolution } from "./listing.js";
import { assessAddedPhoto } from "./pipeline/addFromPhoto.js";
import { mapRawDefect } from "./pipeline/inspect.js";
import { loadImageAsBase64 } from "./imageUtils.js";
import { normaliseImage } from "./imageIngest.js";
import { GUIDE_MIN_PHOTOS, JOB_DEADLINE_MS, MAX_IMAGES_PER_JOB, MIN_PHOTOS_FOR_GRADING } from "./config.js";
import { distExists, serveStatic } from "./static.js";
import { markTraderaPending, planTraderaPublish } from "./integrations/tradera/publish.js";
import { getTraderaLage, traderaConfigured } from "./integrations/tradera/tradera.js";
import { begransaPlan, makePriceLadder, startPriceLadderScheduler } from "./priceLadder.js";
import { kontrolleraPrisplan } from "./priceLimits.js";
import { coverFirst, resolveCoverImageId } from "./pipeline/cover.js";
import { loopaIdFor } from "./loopaId.js";
import { maRoraJobb } from "./jobbGrind.js";
import { cutoutOf, jobByLoopaId, publicCardFor, publikaBildrutor } from "./publicCard.js";
import { publikaGalleribilder } from "./pipeline/bild/omslag.js";
import { harGodkantOmslag } from "./pipeline/bild/omslag.js";
import { handleButikOrderRead, handleButikRequest, handleButikWrite } from "./butik/routes.js";
import { flyttadAdress } from "./butik/seo.js";
import { handleAffar, handleAffarPublic } from "./affar/routes.js";
import { handleAdress } from "./adress.js";
import { handleEfterlysning, handleEfterlysningPublic } from "./efterlysning/routes.js";
import { handleHitta } from "./hitta/routes.js";
import { startEfterlysningSweeper } from "./efterlysning/matcher.js";
import { migrateBevakningar } from "./efterlysning/migrate.js";
import { store as affarStore } from "./affar/store.js";
import { attachScan } from "./affar/scan.js";
import { syncFromJobs } from "./butik/inventory.js";
import { startButikSweeper } from "./butik/sweeper.js";
import { startTraderaMailWatch } from "./integrations/tradera/mailwatch.js";
import { startBlocketVakt } from "./integrations/blocket/vakt.js";
import { hanteraSaljarSvar } from "./saljarFraga.js";
import { startBlocketSvar } from "./integrations/blocket/svar.js";
import { startBlocketFraktombyte } from "./integrations/blocket/fraktombyte.js";
import { hanteraBlocketSvar } from "./integrations/blocket/svarGodkann.js";
import { hanteraFacebookSvar, startFacebookSvar } from "./integrations/facebook/svar.js";
import { startFacebookFornya } from "./integrations/facebook/fornya.js";
import { browserBusy, drainFacebookBrowser } from "./integrations/facebook/session.js";
import { startRobotHalsa } from "./robotHalsa.js";
import { startKanalStatistik, statistikFor } from "./kanalStatistik.js";
import { onListingLive, startFacebookWorkers } from "./integrations/facebook/queue.js";
import { onPublished } from "./butik/store.js";
import { bearerToken } from "./supabaseAuth.js";
import { avtryck, KLIENTHANDELSER, spara, allStatistik, type AnnonsStatistik } from "./analys/store.js";
import { answerCardQuestion, MAX_QUESTION_CHARS, type ChatTurn } from "./cardChat.js";
import { answerSaljQuestion, MAX_QUESTION_CHARS as MAX_SALJ_QUESTION_CHARS } from "./saljChat.js";
import { giltigtKandidatbildsnamn, kandidatbilderDir } from "./kandidatbild.js";
import type { CapturedImage, ConditionJob, Damage, DamageType, FurnitureIdentity, Impact, ListingAttribute, ModelCandidate, PriceLadder, Severity } from "./types.js";

const PORT = Number(process.env.PORT ?? 8799);
const MAX_BODY_BYTES = 60 * 1024 * 1024; // up to ~10 camera-resolution JPEGs as base64

/**
 * Ursprung som får läsa svaren.
 *
 * Var `*` tidigare, vilket räckte så länge servern satt på 127.0.0.1 och ingen annan kunde nå den.
 * På en publik adress betyder `*` att vilken sida som helst kan låta besökarens webbläsare anropa
 * API:t. Tom lista = bara samma ursprung, vilket är allt appen behöver: UI:t serveras av den här
 * servern och anropar relativa /api-vägar. Sätt ALLOWED_ORIGINS bara om något annat ska in.
 */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

function setCors(req: IncomingMessage, res: ServerResponse) {
  const origin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
  // Vary oavsett utfall: annars kan en cache servera ett svar med fel ursprung till nästa besökare.
  res.setHeader("Vary", "Origin");
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-api-key");
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(payload);
}

/**
 * `maxBytes` är för de vägar som INTE tar bilder. Taket finns för uppladdningarna och är därför satt
 * i tiotals megabyte; en publik textväg som ärver det taket tar emot 60 MB innan den säger nej.
 */
async function readJsonBody<T>(req: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

/**
 * Räknar om betyg och pris efter en rättelse — och LOGGAR vad omräkningen gjorde.
 *
 * Loggningen ligger här och inte hos varje anropsställe, för att det är här betyget faktiskt ändras.
 * Ett betyg som gick från C till B för att säljaren avvisade en skada är den enda plats där den
 * rättelsens KONSEKVENS finns; jobbet på disk bär bara det nya betyget, och efteråt går det inte att
 * se att det någonsin var ett annat. Se data/rattelser.ts för varför det är hela poängen.
 *
 * `kalla` säger vem omräkningen kom ur. Den skickas in i stället för att gissas: en säljare som
 * avvisar en skada och en granskning som underkänner den betyder olika saker för träningsdatan.
 */
async function regradeAndReprice(job: ConditionJob, kalla: "saljare" | "granskning" = "saljare"): Promise<void> {
  if (!job.result) return;
  const foreBetyg = job.result.grade?.grade ?? null;
  const forePris = job.result.price?.default ?? null;

  job.result.grade = gradeCondition(job.result.damages, job.result.overallCondition);
  // Ett rent skicktest har ingen modell att pris på, och ska aldrig anropa prismotorn — betyget räknas om, inget mer.
  if (job.conditionOnly) {
    await persist(job);
    return;
  }
  await repriceResult(job.result, await coverImageBase64(job), job.selected?.productType ?? null);
  await persist(job);
  // Det nya priset kommer ojusterat ur motorn, alltså för EN möbel. Är det stolar säljaren räknat
  // upp måste bunten vägas in igen, annars sjunker priset till en sjättedel av en rättelse som
  // bara gällde en repa.
  await synkaStolpris(job.id);

  // Priset kan ha sjunkit efter att säljaren valt sitt spann (en skada tillkom): en plan som inte startats flyttas in i det nya prisets gränser (priceLimits.ts), så att startpriset aldrig står över
  // det nya taket. EFTER stolsbunten: det är buntens pris planen gäller, och mot ett styckpris hade en plan för fyra stolar klampats till en.
  if (job.priceLadder) {
    const inom = begransaPlan(job.priceLadder, job.result.price);
    if (inom) {
      job.priceLadder = inom;
      await persist(job);
    }
  }

  const efterBetyg = job.result.grade?.grade ?? null;
  const efterPris = job.result.price?.default ?? null;
  const { notera } = await import("./data/rattelser.js");
  if (foreBetyg !== efterBetyg) {
    void notera({ jobId: job.id, omrade: "betyg", falt: "betyg", fyndId: null, aiSa: foreBetyg, manniskanSa: efterBetyg, kalla, notis: "omräknat efter en rättelse" });
  }
  if (forePris !== efterPris) {
    void notera({
      jobId: job.id,
      omrade: "pris",
      falt: "motorns förslag",
      fyndId: null,
      aiSa: forePris === null ? null : String(Math.round(forePris)),
      manniskanSa: efterPris === null ? null : String(Math.round(efterPris)),
      kalla,
      notis: "prismotorn räknade om efter en rättelse",
    });
  }
}

async function coverImageBase64(job: ConditionJob): Promise<string | null> {
  const first = coverFirst(job.result?.images ?? [], job.result?.coverImageId ?? null)[0];
  if (!first) return null;
  try {
    const part = await loadImageAsBase64(path.join(jobDir(job.id), "originals", first.path));
    return part.base64;
  } catch {
    return null;
  }
}

/**
 * The one place a job is created. Both the local web UI and the public API go through this, so the API
 * cannot drift from what the app does — "exactly the same pipeline" is structural, not a promise.
 */
async function handlePreliminaryPrice(req: IncomingMessage, res: ServerResponse) {
  const body = await readJsonBody<{ brand?: string | null; model?: string | null }>(req);
  const identity = readIdentity(body);
  if (!identity) return sendJson(res, 400, { error: "model is required" });
  const price = await estimatePrice(identity, [], null, null);
  sendJson(res, 200, { identity, price });
}

/** Ägs jobbet av den som frågar? Ägarregeln själv står i jobStore.ownerIdOf. */
function owns(job: { ownerId?: string | null }, identity: Identity): boolean {
  const owner = ownerIdOf(job);
  return owner !== null && owner === identity.id;
}

/**
 * Gästens jobb flyttas till kontot som just skapats eller loggats in på.
 *
 * Anropet bär BÅDA: kontots token (vem jobben ska till) och gästtoken (vems de är nu). Bara den som
 * har gästtoken kan alltså flytta gästens jobb, och bara till sitt eget konto.
 */
async function handleClaimGuest(req: IncomingMessage, res: ServerResponse, identity: Identity) {
  if (identity.kind !== "user") return sendJson(res, 401, { error: "Inloggning krävs." });
  const guest = guestFromRequest(req);
  if (!guest) return sendJson(res, 400, { error: "Ingen giltig gästsession." });
  const jobb = (await listJobs()).filter((j) => j.ownerId === guest.id);
  for (const job of jobb) {
    job.ownerId = identity.id;
    job.ownerEmail = identity.email ?? job.ownerEmail ?? null;
    await persist(job);
  }
  return sendJson(res, 200, { claimed: jobb.map((j) => j.id) });
}

/**
 * Bildkakan hämtas här, en gång per inloggning.
 *
 * `<img src>` kan inte bära ett Authorization-huvud, så utan den här vägen vore bildbytena tvungna
 * att stå öppna. Se identity.ts för varför kakan bara godtas för GET.
 */
function handleCreateSession(req: IncomingMessage, res: ServerResponse, identity: Identity) {
  const proto = req.headers["x-forwarded-proto"];
  const secure = (Array.isArray(proto) ? proto[0] : proto) === "https";
  res.setHeader("Set-Cookie", issueMediaCookie(identity.id, secure, identity.isAdmin));

  /**
   * Rollen skrivs ut, en rad per inloggning.
   *
   * DET HÄR ÄR ENDA STÄLLET rollen avgörs, och den avgörs på ADRESSEN (admin.ts). När adminingången
   * uteblir är frågan alltid densamma — vilken adress såg servern? — och utan raden finns svaret
   * ingenstans: klienten får ett `false` som ser exakt likadant ut vare sig adressen inte stod i
   * listan, kontot var ett annat än man trodde, eller anropet aldrig kom fram.
   *
   * Adressen skrivs hel med flit. Ett maskat `vi***@ruiz.se` hade dolt just det som brukar vara fel
   * — en bokstav, en annan domän, ett testkonto man glömt att man satt inloggad som.
   */
  console.log(
    `[loopa] session: ${identity.email ?? "adress okänd"} → ${identity.isAdmin ? "ADMIN" : "vanlig användare"}`,
  );

  // Klienten får veta om den ska rita adminingången här, i anropet den ändå gör vid varje inloggning.
  // Rollen avgörs på servern; svaret är bara en upplysning om vad den kom fram till.
  // `isIntern` säger åt webbläsaren att sluta mäta sig själv: ett internt konto (admin eller
  // INTERN_EMAILS) är vi, inte efterfrågan. Se data/intern.ts och web/src/lib/intern.ts.
  sendJson(res, 200, { ok: true, isAdmin: identity.isAdmin, isIntern: isInternEmail(identity.email) });
}

async function handleCreateJob(req: IncomingMessage, res: ServerResponse, identity: Identity) {
  // Ägaren avgörs HÄR, vid uppladdningen, och aldrig senare. En annons som får sin profil
  // efteråt är en annons som kan hamna i fel — filmningen och kontot hör ihop från början.
  const body = await readJsonBody<CreateJobBody>(req);

  /**
   * En skanning får bara knytas till en affär av affärens EGEN säljare.
   *
   * Utan kontrollen kan vem som helst skicka med ett `dealId` och därmed dels göra sitt eget jobb
   * osynligt i butiken, dels hänga en besiktning på någon annans affär. Prövningen sker här och inte
   * i affärsmodulen därför att det är här jobbet skapas — och märkningen måste sitta från början.
   */
  let dealId: string | null = null;
  if (body.dealId) {
    const deal = await affarStore().get(body.dealId);
    if (!deal || deal.sellerId !== identity.id) {
      return sendJson(res, 403, { error: "Du är inte säljare i den affären." });
    }
    dealId = deal.id;
  }

  // Klientens nyckel (rubriken Idempotency-Key): en uppladdning som skickas om får tillbaka sitt jobb i stället för en andra betald omgång.
  const key = req.headers["idempotency-key"];
  if (typeof key === "string" && key.trim()) body.clientKey = key;
  // Testläget (appens flagga onlyIdentifySpecs) hoppar över skickbedömningen; det gäller bara jobb som redan är externa (appskalet i testläge), aldrig en vanlig uppladdning.
  // SerpApi-flödet i drift sätter inte flaggan: där körs skickbedömning, pris och annons som vanligt.
  const skipGrading = body.externalIdentify === true && body.identifyOnly === true;
  // Skicktestet (web/skicktest.html): bara besiktningen. Kräver alltid fotoguidens minimum — det är det som testas —
  // och kan aldrig kombineras med identifyOnly (`skipGrading`): ett jobb utan besiktning och utan identifiering gör ingenting.
  const conditionOnly = body.conditionOnly === true && !skipGrading;
  // Minimikravet gäller säljarens skickbedömning och inget annat: testläget (skipGrading) bedömer inget skick,
  // och B2B-vägen (handleApiCreate) och köparens annonsanalys (affar/analysis.ts) går inte genom den här funktionen.
  const out = await createConditionJob(body, identity.id, dealId, false, skipGrading, identity.email, {
    minImages: skipGrading ? 0 : conditionOnly ? Math.max(MIN_PHOTOS_FOR_GRADING, GUIDE_MIN_PHOTOS) : MIN_PHOTOS_FOR_GRADING,
    conditionOnly,
  });
  // `code`, `min` och `got` följer med i svaret, så klienten kan visa "du behöver N bilder till" i stället för en feltext.
  if ("error" in out) return sendJson(res, 400, out);

  // Affären får veta vilket jobb som är dess. Skanningen är igång; tillståndsbytet till `scanned`
  // sker när besiktningen är klar — se attachScan.
  if (dealId) await attachScan(dealId, out.jobId, identity.id);

  /**
   * PARTNERN VID FILMNINGEN. Kom säljaren via en partners länk (cookien, se web/src/lib/partner.ts)
   * märks jobbet redan här, så att panelen kan räkna möbler som filmats via länken — också de som
   * aldrig trycktes iväg. Villkoren sätts fortfarande först vid "Sälj med Loopa" (saleTerms.partner).
   */
  const { partnerFor } = await import("./partner/partners.js");
  const partner = partnerFor(body.partner);
  const skapat = partner ? getJobSync(out.jobId) : undefined;
  if (partner && skapat && !skapat.partnerVidFilmning) {
    skapat.partnerVidFilmning = partner.slug;
    await persist(skapat).catch(() => undefined);
  }

  sendJson(res, 202, out);
}

async function handleGetJob(id: string, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  // Loopa-ID:t läggs på i svaret i stället för att sparas i jobbet: det är härlett ur id:t (se
  // loopaId.ts), så ett sparat fält hade bara varit en kopia som kan bli inaktuell.
  // Kostnadsboken är driftens, inte säljarens: posterna (modell, tokens, sökfrågor) följer inte med i det som pollas varje 600 ms.
  // Läget säljaren behöver veta om — att omgången inte blev komplett — ligger i `incomplete`.
  const { cost: _cost, clientKey: _clientKey, ...forClient } = job;
  void _cost;
  void _clientKey;
  sendJson(res, 200, { ...forClient, loopaId: loopaIdFor(job.id) });
}

/**
 * Säljaren tar bort sin annons.
 *
 * TRE SAKER, I DEN HÄR ORDNINGEN, och ordningen är regeln: möbeln ska aldrig finnas kvar till salu
 * någonstans efter att den försvunnit hos oss.
 *
 *   1. TRADERA. Ligger annonsen ute hos dem tas den ner först — de äger sidan köparen står på, och
 *      ett bud på en möbel vi redan glömt är det dyraste utfallet av alla. Går det inte avbryts hela
 *      borttagningen: en annons som ligger uppe på Tradera men saknar kort hos oss visar en köpare
 *      "hittades inte" på en möbel de är på väg att köpa. Säljaren får då ett besked att försöka
 *      igen, och panelen kan ta ner den för hand.
 *   2. BUTIKEN. Är möbeln publicerad i vår egen butik tas den ur rutnätet. Posten står kvar i
 *      huvudboken som utkast — loggen över en möbels liv är en huvudbok, och rader stryks inte ur en.
 *   3. JOBBET märks som borttaget. Se `markJobRemoved` i jobStore.ts: annonsen försvinner ur allt
 *      som visar möbler, och blir kvar som en rad i adminpanelen med läget "borttagen".
 *
 * GRINDEN som inte går att förhandla om: en möbel som är reserverad, såld, levererad eller
 * returnerad har en KÖPARE. Den affären upphör inte för att säljaren ångrar sin annons, och ordern
 * pekar på möbeln. `live` och `draft` går bort fritt — där finns ingen köpare inblandad än.
 *
 * Ägarskapet prövas inte här utan i grinden ovanför (segments[1] === "jobs"), som släpper igenom
 * allt annat än GET bara för ägaren. Det är samma regel som skrivningarna av skador och mått.
 */
async function handleDeleteJob(id: string, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  // Redan borttagen. 200 och inte ett fel: säljaren bad om ett tillstånd, och i det tillståndet är
  // vi redan — ett dubbeltryck på en långsam uppkoppling ska inte se ut som ett haveri.
  if (job.removedAt) return sendJson(res, 200, { deleted: true, removedAt: job.removedAt });

  const loopaId = loopaIdFor(job.id);

  /**
   * Butikens läge, läst en gång.
   *
   * Faller uppslagningen fortsätter vi: utan butikslager är jobbet bara en sparad annons, precis
   * som profilen redan visar det (se handleListJobs). Att vägra ta bort en annons för att
   * butiksryggen inte svarade vore att låsa in säljaren i vår driftstörning.
   */
  let state: string | null = null;
  let butik: typeof import("./butik/store.js") | null = null;
  try {
    butik = await import("./butik/store.js");
    state = (await butik.store().get(loopaId))?.state ?? null;
  } catch {
    state = null;
  }
  if (state && state !== "draft" && state !== "live") {
    return sendJson(res, 409, {
      error: "Möbeln är köpt av någon. Annonsen kan inte tas bort medan affären pågår.",
    });
  }

  // 1. Tradera, om annonsen nått dit. Reglerna — saknade nycklar, utgångna auktioner — står i
  //    nedtagning.ts, så att adminens radering av ett konto tar ner på samma sätt.
  const itemId = job.tradera?.itemId ?? null;
  try {
    const { taNerKvarlamnadeTradera, taNerTraderaAnnons } = await import("./integrations/tradera/nedtagning.js");
    await taNerTraderaAnnons(job, loopaId, "säljaren tog bort annonsen");
    await taNerKvarlamnadeTradera(job, loopaId, "säljaren tog bort annonsen");
  } catch (err) {
    const detalj = err instanceof Error ? err.message : String(err);
    console.error(`[tradera] ${loopaId}: kunde inte ta ner annons ${itemId}:`, detalj);
    return sendJson(res, 502, {
      error: "Annonsen kunde inte tas ner från Tradera just nu. Försök igen om en stund.",
    });
  }

  // 2. Ur butiken, medan jobbet finns kvar att ta ur.
  if (state === "live" && butik) {
    await butik.unpublish(loopaId, { kind: "seller", userId: job.ownerId ?? null }).catch(() => null);
  }

  // 3. Märkningen som gör annonsen borta överallt utom i panelen.
  await markJobRemoved(id, "seller");

  // 4. Blocket och Facebook. Förut stannade borttagningen vid Tradera, och möbeln låg kvar till salu
  //    på Blocket (Bellus, Volang, Remo, Rosentorp 2026-12). Blocket köas — roboten kan vara upptagen
  //    och säljaren ska inte vänta på en webbläsare — och Facebook blir en uppgift i panelen.
  try {
    const { taNerUtanforTradera } = await import("./atgardsko.js");
    await taNerUtanforTradera(job, "säljaren tog bort annonsen");
  } catch (err) {
    console.error(`[atgardsko] ${loopaId}: Blocket/Facebook kunde inte köas efter borttagningen:`, err instanceof Error ? err.message : err);
  }

  // Rutnätet cachar lagret i 30 sekunder. Utan det här ligger möbeln kvar till salu i butiken en
  // halv minut efter att säljaren tagit bort den.
  try {
    const { invalidate } = await import("./butik/inventory.js");
    invalidate();
  } catch {
    // Inget lager att tömma cachen på.
  }

  sendJson(res, 200, { deleted: true });
}

/**
 * Runs the pipeline again on the frames the job already has.
 *
 * The failures this exists for are upstream and transient — a Gemini 503 or 504 — and the walkaround
 * that triggered them is still perfectly good. Re-uploading it would mean filming again for a fault
 * that was never the seller's; the identical images also hit the Gemini disk cache for whatever part
 * of the run did succeed, so a retry is cheaper than the first attempt, not dearer.
 */
async function handleRetry(id: string, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  const images = job.images ?? job.result?.images;
  if (!images?.length) {
    return sendJson(res, 409, { error: "Jobbet har inga sparade bildrutor att köra om." });
  }
  if (job.progress.stage !== "error" && job.progress.stage !== "done") {
    return sendJson(res, 409, { error: "Analysen pågår redan." });
  }
  // Ett omtag är betalt arbete och måste rymmas i omgångens budget (cost/ledger.ts). Det rymmer det inte: inget startas, och säljaren får veta det.
  if (!canSpend(job.cost ?? newJobCost(), CONDITION_RETRY_MIN_SEK)) {
    return sendJson(res, 409, { error: "Kostnadstaket för den här omgången är nått, så skicket bedöms inte om. Starta en ny analys." });
  }

  job.error = null;
  job.progress = { stage: "queued", message: "I kö…" };
  await persist(job);
  void runConditionGrading(job.id, images, job.productContext ?? null, job.identity ?? null);
  sendJson(res, 202, { jobId: job.id, imageCount: images.length });
}

/**
 * Säljaren väljer modell. Startar fas 2: annonsen byggs på valet, och priset räknas när
 * skickbedömningen är klar.
 */
async function handleSelectModel(id: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  const body = await readJsonBody<{ candidate?: ModelCandidate; manualModel?: string; externalSpecs?: boolean }>(req);

  let resolution: Resolution;
  if (body.candidate?.model) resolution = { kind: "seller_selected", selected: body.candidate };
  else if (body.manualModel?.trim()) resolution = { kind: "manual", manualModel: body.manualModel.trim() };
  else return sendJson(res, 400, { error: "candidate eller manualModel krävs" });

  /**
   * Vad identifieringen föreslog först, och vad säljaren valde.
   *
   * Loggas BARA när de skiljer sig: att välja modellens förstahandsförslag är ingen rättelse, det är
   * ett medhåll — och medhållet syns ändå i att ingen rad skrevs. Ett handskrivet modellnamn är den
   * hårdaste etiketten av alla: ingen av de fyra kandidaterna dög.
   */
  const forstaForslaget = job.candidates?.[0];
  const aiSa = forstaForslaget ? [forstaForslaget.brand, forstaForslaget.model, forstaForslaget.variant].filter(Boolean).join(" ") : null;
  const valet =
    resolution.kind === "manual"
      ? resolution.manualModel
      : [resolution.selected.brand, resolution.selected.model, resolution.selected.variant].filter(Boolean).join(" ");
  if (aiSa !== valet) {
    const { notera: noteraModell } = await import("./data/rattelser.js");
    void noteraModell({
      jobId: id,
      omrade: "identitet",
      falt: "modell",
      fyndId: null,
      aiSa,
      manniskanSa: valet,
      kalla: "saljare",
      notis: resolution.kind === "manual" ? "säljaren skrev in modellen själv" : `valde bland ${job.candidates?.length ?? 0} förslag, runda ${(job.candidateRound ?? 0) + 1}`,
    });
  }

  // Samma val en gång till medan specsökningen redan pågår (ett dubbeltryck, en omladdning): inget nytt betalt arbete. Ett ANNAT val går igenom.
  const chosen = resolution.kind === "manual" ? resolution.manualModel : resolution.selected.model;
  if (job.identityStatus === "resolved" && slugKey(job.identity?.model ?? "") === slugKey(chosen) && job.tasks?.specs?.status === "running") {
    return sendJson(res, 202, { ok: true, duplicate: true });
  }

  // PROTOTYP (appen): AI-läget frågas efter varianten, måtten, materialet och nypriset för DEN HÄR modellen. Väntan sätts före bygget, så att specsteget inte hinner före svaret.
  if (body.externalSpecs === true) await expectExternalSpecs(id, chosen);
  void finalizeWithModel(id, resolution);
  sendJson(res, 202, { ok: true });
}

/**
 * "Ingen av dem" — säljaren vill se fyra andra modeller.
 *
 * Svarar 202 så fort jobbet står i sökläge; kandidaterna landar i bakgrunden och klienten pollar in
 * dem, samma väg som den första omgången tar. Regeln om vad som får sökas om och med vilken
 * förbudslista bor i findMoreCandidates, inte här.
 */
async function handleFindMoreCandidates(id: string, res: ServerResponse) {
  const out = await findMoreCandidates(id);
  if ("error" in out) return sendJson(res, out.error === "Job not found" ? 404 : 409, out);
  sendJson(res, 202, out);
}

/** Omgångens kostnad: läget, per steg, och posterna (modell, tokens, sökfrågor). Ägargrinden ovanför släpper bara ägaren och admin hit. */
async function handleGetCost(id: string, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  sendJson(res, 200, { summary: costSummary(job.cost), entries: job.cost?.entries ?? [] });
}

async function handleGetDebug(id: string, res: ServerResponse) {
  const trace = await getDebugTrace(id);
  if (!trace) return sendJson(res, 404, { error: "No debug trace for this job (not finished, or job not found)" });
  sendJson(res, 200, trace);
}

/**
 * Säljarens svar: pälsdjur i hemmet, lukt — och för stolar hur många som säljs.
 *
 * Frågas MEDAN annonsen byggs, i väntan efter modellvalet — se DisclosuresGate i klienten. Svaren
 * behöver därför inte hinna fram till annonsgeneratorn: annonstexten sätts samman vid publiceringen
 * och läser dem där (composeAd).
 *
 * Efteråt är de låsta av samma skäl som prisspannet: ligger annonsen uppe på Tradera står svaren
 * redan i texten, och ett nytt svar här hade beskrivit en annons som inte finns.
 */
/**
 * Säljarens variant: "2-sitssoffa", "fåtölj", eller något de skrivit själva.
 *
 * SVARET ÄR INTE BARA ETT SPARAT FÄLT. Varianten ändrar vilka mått och vilket material annonsen ska
 * visa, och därmed rubriken, specifikationerna och omslaget. Därför körs fas 2 om med varianten isatt —
 * men sedan 2026-10-17 UTAN ny forskning när jobbet redan bär fakta om utförandena (`job.productFacts`,
 * se research/productFacts.ts och byggAnnonsFranFakta): det valda utförandet filtreras fram och bara
 * texten skrivs om, några sekunder. Före det tog omsökningen 103–108 s och tappade alla mått. Saknar
 * fakta det valda utförandet görs ett riktat omtag som förut. Skärmen pollar och byter ut texten när
 * den nya kommer.
 *
 * Svaret går tillbaka direkt, innan omskrivningen är klar: säljaren ska inte vänta på en annons som
 * ändå byggs om i bakgrunden.
 */
async function handleSetVariant(id: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  if (job.tradera?.status === "published") {
    return sendJson(res, 409, { error: "Annonsen ligger redan uppe på Tradera, så varianten går inte att ändra här." });
  }

  const body = await readJsonBody<{ variant?: unknown }>(req);
  const variant = typeof body.variant === "string" ? body.variant.trim() : "";
  if (!variant || variant.length > 40) {
    return sendJson(res, 400, { error: "Varianten måste vara mellan 1 och 40 tecken." });
  }

  job.variantChosen = variant;
  if (job.selected) job.selected = { ...job.selected, variant };
  await persist(job);
  sendJson(res, 200, { ok: true });

  /**
   * Omskrivningen EFTER svaret, och utan att fälla det.
   *
   * Faller den står annonsen kvar som den var — gissad variant — vilket är precis läget vi hade före
   * frågan. Att svara säljaren med ett fel för något som bara förbättrar annonsen vore att göra en
   * vinst till en förlust.
   */
  const selected = job.selected;
  const modell = [job.identity?.model, variant].filter(Boolean).join(" ").trim();
  void finalizeWithModel(id, selected ? { kind: "seller_selected", selected } : { kind: "manual", manualModel: modell })
    .then(() => console.info(`[varianter] ${id.slice(0, 8)} annonsen byggd om för "${variant}"`))
    .catch((err) => console.warn(`[varianter] ${id.slice(0, 8)} omskrivningen föll:`, err instanceof Error ? err.message : err));
}

async function handleSetDisclosures(id: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(id);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  if (job.tradera?.status === "published") {
    return sendJson(res, 409, {
      error: "Annonsen ligger redan uppe på Tradera, så svaren går inte att ändra här.",
      disclosures: job.sellerDisclosures ?? null,
    });
  }

  const body = await readJsonBody<{ pets?: unknown; smell?: unknown; smellNote?: unknown; chairCount?: unknown }>(req);
  if (typeof body.pets !== "boolean" || typeof body.smell !== "boolean") {
    return sendJson(res, 400, { error: "pets och smell måste vara ja eller nej." });
  }

  /**
   * Antalet stolar tas emot BARA för en möbel vi kallat stol.
   *
   * Fältet flyttar pengar — det gångar prisförslaget — och är därför det enda av de tre som avvisas
   * i stället för att tolkas välvilligt. En soffa med `chairCount: 6` är antingen ett fel i
   * klienten eller någon som prövar sig fram, och båda ska mötas av samma nej.
   */
  let chairCount: number | null = null;
  if (body.chairCount !== undefined && body.chairCount !== null) {
    if (!job.chairLike) {
      return sendJson(res, 400, { error: "Antal stolar frågas bara för stolar." });
    }
    const antal = Number(body.chairCount);
    if (!Number.isInteger(antal) || antal < 1 || antal > MAX_ANTAL_STOLAR) {
      return sendJson(res, 400, { error: `Antalet stolar måste vara mellan 1 och ${MAX_ANTAL_STOLAR}.` });
    }
    chairCount = antal;
  }

  // Lukttexten följer med BARA när svaret är ja. En beskrivning under ett nej är motsägelsefull, och
  // den enda vägen dit är att säljaren skrivit något och sedan ändrat svaret.
  const note = typeof body.smellNote === "string" ? body.smellNote.trim().slice(0, 300) : "";
  job.sellerDisclosures = {
    pets: body.pets,
    smell: body.smell,
    smellNote: body.smell && note ? note : null,
    chairCount,
    answeredAt: new Date().toISOString(),
  };
  await persist(job);
  sendJson(res, 200, { disclosures: job.sellerDisclosures });

  /**
   * Priset vägs in EFTER svaret gått iväg.
   *
   * Buntpriset är ett Gemini-anrop, och säljaren står på en skärm som ska släppa vidare. Talet
   * behövs först på prisskärmen, tre skärmar bort, och skrivs in i jobbet där pollningen ändå
   * hämtar det. Att hålla kvitteringen tills modellen svarat hade lagt hela den väntan på en knapp
   * som bara betyder "sparat".
   */
  if (chairCount !== null) void synkaStolpris(job.id);
}

/**
 * Säljarens prisspann: startpris, golv och den veckovisa sänkningen däremellan.
 *
 * Sätts på prisvyn, långt innan annonsen finns — därför på jobbet och inte på publiceringen. Efter
 * att annonsen gått upp är spannet däremot låst här: priset ligger på Tradera eller Blocket, och ett
 * nytt startpris i efterhand hade beskrivit en annons som inte finns. Panelen kan fortfarande ändra
 * spannet (adminAnnonser.ts `ladder`), och då behålls priset som ligger uppe.
 */
async function handleSetPricePlan(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  const body = await readJsonBody<{ startPrice?: number; floorPrice?: number; weeklyDropPct?: number }>(req);
  const utfall = await tillampaPrisplan(job, body);
  if ("error" in utfall) return sendJson(res, utfall.status, { error: utfall.error, ...(utfall.status === 409 ? { ladder: job.priceLadder ?? null } : {}) });
  sendJson(res, 200, { ladder: utfall.ladder });
}

/**
 * Prisplanen, utan HTTP: säljarens prissteg och säljguiden går samma väg — samma spärr mot en annons
 * som redan ligger uppe, samma kontroll i makePriceLadder, samma loggning. Sparar jobbet.
 */
async function tillampaPrisplan(
  job: ConditionJob,
  body: { startPrice?: number; floorPrice?: number; weeklyDropPct?: number },
): Promise<{ ladder: PriceLadder } | { error: string; status: number }> {
  const jobId = job.id;
  if (job.tradera?.status === "published" || job.blocket?.status === "published") {
    return { error: "Annonsen ligger redan uppe, så prisspannet går inte att ändra här.", status: 409 };
  }
  if (body.startPrice === undefined || body.floorPrice === undefined) {
    return { error: "startPrice och floorPrice krävs.", status: 400 };
  }

  const ladder = makePriceLadder({
    startPrice: body.startPrice,
    floorPrice: body.floorPrice,
    weeklyDropPct: body.weeklyDropPct,
  });
  if ("error" in ladder) return { error: ladder.error, status: 400 };

  // Gränserna (priceLimits.ts): vi vill att möblerna blir sålda, så startpriset får inte ligga över vad liknande möbler går för, och golvet inte så lågt att försäljningen knappt är värd att göra.
  // Samma regler som reglagen i webben ritar, så att servern aldrig avvisar något reglaget tillät. Gäller säljaren; adminpanelen går förbi (makePriceLadder direkt).
  const utanfor = kontrolleraPrisplan(ladder.startPrice, ladder.floorPrice, job.result?.price);
  if (utanfor) return { error: utanfor, status: 400 };

  /**
   * Vad motorn föreslog, och vad säljaren la sig på.
   *
   * Loggas som en rättelse i prisområdet även när den är ett medhåll: prisstegen har ett golv och en
   * veckotakt som motorn aldrig föreslagit, så det finns alltid ett val att bokföra. Det är den här
   * raden som svarar på om säljare systematiskt lägger sig över eller under förslaget.
   */
  const forslag = job.result?.price?.status === "ok" && job.result.price.default !== null ? Math.round(job.result.price.default) : null;
  const { notera: noteraPris } = await import("./data/rattelser.js");
  void noteraPris({
    jobId,
    omrade: "pris",
    falt: "startpris",
    fyndId: null,
    aiSa: forslag === null ? null : String(forslag),
    manniskanSa: String(Math.round(ladder.startPrice)),
    kalla: "saljare",
    notis: `golv ${Math.round(ladder.floorPrice)} kr, ${Math.round(ladder.weeklyDropPct * 100)} % i veckan`,
  });

  job.priceLadder = ladder;
  await persist(job);
  return { ladder };
}

// ---- Tradera: lägger upp annonsen som en riktig Tradera-annons ------------

/**
 * Allt klienten behöver för att rita knappen: om integrationen ens är påkopplad, vad som skulle
 * publiceras, och var ett pågående försök står.
 */
async function traderaState(job: ConditionJob, partnerSlug: unknown = null) {
  const readiness = await planTraderaPublish(job);
  const { planAutoPublish } = await import("./integrations/autoPublish.js");
  const { channels } = await planAutoPublish(job);
  const lage =
    job.tradera?.status === "published" && typeof job.tradera.itemId === "number" && traderaConfigured()
      ? await getTraderaLage(job.tradera.itemId)
      : null;
  return {
    /**
     * Konfigurerad = NÅGON kanal kan ta emot en beställning.
     *
     * Fältet var Traderas eget läge, och säljvyn gömde sig bakom det: när Tradera stängdes av
     * (TRADERA_PUBLISHING_ENABLED) försvann "Sälj med Loopa" för alla kanaler, fast Blocket stod redo.
     * Kanalerna följer med var för sig, så att klienten kan säga vad som händer och vad som fattas.
     */
    configured: channels.some((c) => c.configured),
    missingEnv: Array.from(new Set(channels.flatMap((c) => c.missingEnv))),
    channels,
    /** Blockets utfall, så att säljarens kvitto kan visa annonsen även när bara Blocket kör. */
    blocket: job.blocket ?? null,
    publication: job.tradera ?? null,
    plan: readiness.ok ? readiness.plan : null,
    blockedReason: readiness.ok ? null : readiness.reason,
    // Prisspannet följer med: bekräftelsesteget ska kunna säga vad annonsen gör EFTER publiceringen,
    // och den publicerade vyn var priset står i dag och när det sänks nästa gång.
    ladder: job.priceLadder ?? null,
    /**
     * Vad säljaren får och vad Loopa tar, uträknat HÄR (provision.ts) och inte i klienten. Bär också
     * gratisförsäljningen när säljaren har en att använda — se saljvillkor.
     */
    villkor: await saljvillkor(job, readiness.ok ? readiness.plan.itemPrice : null, partnerSlug),
    /**
     * Hur annonsen går HOS TRADERA: bud och om den gått ut.
     *
     * Hämtas bara för en publicerad annons, och bara när den här vyn öppnas — inte i någon lista.
     * Det är ett anrop till någon annans server, och att lägga det i profilens lista hade betytt ett
     * anrop per annons vid varje sidladdning.
     *
     * Visningar går INTE att få (se getTraderaLage). Säljaren ser Loopas visningar och Traderas bud,
     * och det är två olika saker som inte ska ritas som om de vore samma siffra.
     */
    lage,
    /**
     * Siffrorna från marknadsplatserna, för säljarens annonsvy (kanalStatistik.ts): robotarnas senaste
     * avläsning av Traderas och Blockets säljarsidor. Ur lagret — ingen webbläsare startas här.
     */
    statistik: statistikFor(job),
    /** Var uppdateringen av marknadsplatserna står efter en ändring. Se annonsUppdatering.ts. */
    uppdatering: job.annonsUppdatering ?? null,
  };
}

/**
 * Uppdelningen i "Sälj med Loopa", och valet om gratisförsäljningen.
 *
 * `last` är sant när villkoren redan är satta — möbeln har tryckts iväg en gång, och valet står fast.
 * Då visas bara det som gäller. Annars visas förvalet, och `gratis` bredvid när säljaren har en
 * tillgänglig kredit: klienten ritar valet, men beloppen i båda utfallen kommer härifrån.
 *
 * PARTNERN. Kom säljaren via en partners länk (partner/partners.ts) är förvalet 0 % och ingenting
 * annat att välja: krediten erbjuds inte, den sparas till en möbel som inte har partnern bakom sig.
 * Slugen kommer från klienten tills villkoren är satta, och från villkoren sedan.
 */
async function saljvillkor(job: ConditionJob, mobelpris: number | null, partnerSlug: unknown = null) {
  const villkor = await grundvillkor(job, mobelpris, partnerSlug);
  /**
   * MASSPRODUCTIONS: pengar eller credits (massproductions.ts). Bara när märket säljaren valde är
   * Massproductions och priset är känt. Pengar är samma utfall som `standard` — det säljaren annars
   * hade fått — och credits är 10 % över möbelpriset. `valt` är låst när villkoren väl är satta.
   */
  const { erbjudandeFor } = await import("./massproductions.js");
  return { ...villkor, massproductions: erbjudandeFor(job, mobelpris !== null ? villkor.standard : null) };
}

async function grundvillkor(job: ConditionJob, mobelpris: number | null, partnerSlug: unknown = null) {
  const { STANDARD_ANDEL, GRATIS_ANDEL, uppdelning } = await import("./provision.js");
  const { partnerFor } = await import("./partner/partners.js");
  const { arMassproductions } = await import("./massproductions.js");
  const las = job.saleTerms ?? null;
  const partner = partnerFor(las ? las.partner : partnerSlug);
  // En spårpartner (utanProvision falskt) ger samma villkor som utan länk — se partner/partners.ts.
  if (partner?.utanProvision) {
    return {
      last: !!las,
      valdGratis: false,
      standard: mobelpris !== null ? uppdelning(mobelpris, las ? las.commissionRate : GRATIS_ANDEL) : null,
      gratis: null,
      krediter: 0,
      forstaUtgang: null,
      partner: { slug: partner.slug, namn: partner.namn },
    };
  }
  let krediter: { antal: number; forstaUtgang: string | null } = { antal: 0, forstaUtgang: null };
  const agare = ownerIdOf(job);
  // En Massproductions-möbel har sitt eget val (pengar eller credits) — gratisförsäljningen erbjuds
  // inte där, utan sparas till en annan möbel. Två erbjudanden i samma bekräftelse vore ett pussel.
  if (!las && agare && !arMassproductions(job.identity?.brand)) {
    try {
      const { krediterFor, tillgangliga } = await import("./referral/regler.js");
      const t = tillgangliga(await krediterFor(agare));
      krediter = { antal: t.length, forstaUtgang: t[0]?.expiresAt ?? null };
    } catch {
      // Utan inbjudningslagret säljs möbeln på vanliga villkor. Det ska aldrig stoppa trycket.
    }
  }
  const andel = las ? las.commissionRate : STANDARD_ANDEL;
  return {
    last: !!las,
    valdGratis: las ? las.commissionRate === GRATIS_ANDEL : false,
    standard: mobelpris !== null ? uppdelning(mobelpris, andel) : null,
    gratis: !las && krediter.antal > 0 && mobelpris !== null ? uppdelning(mobelpris, GRATIS_ANDEL) : null,
    krediter: krediter.antal,
    forstaUtgang: krediter.forstaUtgang,
    partner: null,
  };
}

async function handleGetTradera(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  // ?partner=<slug>: säljaren kom via en partners länk. Se saljvillkor.
  const partner = new URL(req.url ?? "/", "http://x").searchParams.get("partner");
  sendJson(res, 200, await traderaState(job, partner));
}

/**
 * Säljarens tryck på "Sälj med Loopa": annonsen ställs i kö för granskning.
 *
 * Ingenting publiceras här. Annonsen dyker upp i adminpanelen (victor@ruiz.se) som "väntar", och
 * det är admins knapp där som lägger ut den — i Butiken och på marknadsplatserna i samma tryck. Se
 * adminAnnonser.ts. Svaret är samma `traderaState` som klienten redan pollar, så knappen låses
 * direkt och visar "granskas".
 *
 * BESTÄLLNINGEN GRINDAS PÅ KANALERNA, INTE PÅ TRADERA. Fältet heter Tradera av historiska skäl, men
 * det som beställs är en försäljning, och den kan tas emot så länge NÅGON kanal är konfigurerad.
 * Grinden var Traderas spärr, och när den slogs av (13 september) svarade rutten 503 för alla —
 * knappen försvann, ingen beställning skrevs, och godkännandet i panelen hade ingenting att godkänna.
 * En kö som inte kan tömmas är fortfarande värre än en gömd knapp; därför avvisas trycket när ingen
 * kanal alls kan ta emot det, med varje kanals eget skäl.
 */
async function handlePublishTradera(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job not found" });

  /**
   * Säljarens postnummer, skrivet in på jobbet MEDAN säljarens token finns — FÖRE varje grind.
   *
   * Blocket-annonsen läggs på det (se integrations/blocket/saljare.ts), men den läggs ut först när
   * admin godkänner — med adminens token, inte säljarens. Det här trycket är det sista tillfälle
   * säljaren själv står i anropet. Raden låg förut efter Tradera-grinden, och när Tradera stängdes
   * av nåddes den aldrig: varje jobb saknade postnummer utan att någon såg varför. Tyst: ett
   * uteblivet postnummer stoppar inte beställningen, och Blocket säger själv till i panelen.
   */
  const token = bearerToken(req);
  if (token) {
    const { skrivSaljarensPostnummer } = await import("./integrations/blocket/saljare.js");
    await skrivSaljarensPostnummer(job, token);
  }

  /**
   * Ett kort som inte är komplett publiceras inte: bekräftad modell, skickbedömning och annonstext är obligatoriska, och annonsen får inte
   * fortfarande vara på väg att kompletteras. Kostnadstak som nåtts eller en uppgift som föll lämnar kortet markerat ofullständigt (job.incomplete),
   * men det som SAKNAS avgör — en ofullständig annons med allt obligatoriskt på plats får publiceras.
   */
  const saknas = missingForPublish(job);
  if (saknas.length > 0) {
    return sendJson(res, 409, { error: `Kortet är inte komplett än: ${saknas.join(", ")} saknas.`, saknas, ...(await traderaState(job)) });
  }

  const { bestallningsGrind } = await import("./integrations/autoPublish.js");
  const grind = await bestallningsGrind(job);
  if (!grind.ok) return sendJson(res, 503, { error: grind.reason, ...(await traderaState(job)) });

  const status = job.tradera?.status;
  if (status === "pending" || status === "publishing") return sendJson(res, 202, await traderaState(job));
  if (status === "published") {
    return sendJson(res, 409, { error: "Annonsen är redan publicerad på Tradera.", ...(await traderaState(job)) });
  }

  const readiness = await planTraderaPublish(job);
  if (!readiness.ok) return sendJson(res, 409, { error: readiness.reason, ...(await traderaState(job)) });

  /**
   * Villkoren, EN gång. Finns de redan (ett nytt tryck efter ett avslag i granskningen) står de kvar
   * som de var — valet om gratisförsäljningen är låst från första trycket, åt båda hållen.
   *
   * Bad säljaren om gratisförsäljningen och den inte går att få (krediten hann gå ut, eller användes
   * i en annan flik) läggs möbeln INTE ut på vanliga villkor i tysthet. Säljaren sa ja till 0 kr i
   * avgift, och ett ja till ett belopp gäller det beloppet.
   *
   * Kom säljaren via en partners länk gäller 0 % utan att någon kredit tas — se saljvillkor.
   */
  const body = await readJsonBody<{ anvandGratis?: unknown; partner?: unknown; ersattning?: unknown; namn?: unknown }>(req, 1024).catch(
    () => ({}) as { anvandGratis?: unknown; partner?: unknown; ersattning?: unknown; namn?: unknown },
  );
  /**
   * MASSPRODUCTIONS: säljaren MÅSTE ha valt pengar eller credits. Ett tryck utan val är en äldre
   * klient eller ett fel, och då läggs möbeln inte ut på ett val ingen gjort — samma regel som för
   * gratisförsäljningen: ett ja gäller det säljaren faktiskt sa ja till.
   */
  const { arMassproductions, ersattningVidTryck } = await import("./massproductions.js");
  const arMp = arMassproductions(job.identity?.brand);
  const mpVal = job.saleTerms ? null : ersattningVidTryck(job, body.ersattning, readiness.plan.itemPrice, body.namn);
  if (mpVal === "saknas") {
    return sendJson(res, 409, { error: "Välj om du vill ha pengar eller credits för möbeln.", ...(await traderaState(job)) });
  }
  if (mpVal === "saknar-namn") {
    return sendJson(res, 409, { error: "Skriv ditt namn — Massproductions behöver det för dina credits.", ...(await traderaState(job)) });
  }
  let nyKredit: { id: string } | null = null;
  const villkorNyss = !job.saleTerms;
  if (!job.saleTerms) {
    const { STANDARD_ANDEL, GRATIS_ANDEL } = await import("./provision.js");
    const { partnerFor } = await import("./partner/partners.js");
    const agare = ownerIdOf(job);
    const partner = partnerFor(body.partner);
    // Bara en partner med 0 %-avtal ändrar villkoren. En spårpartner märker annonsen och inget mer.
    const nollProvision = partner?.utanProvision === true;
    if (!nollProvision && !arMp && body.anvandGratis === true) {
      const { anvandKredit } = await import("./referral/regler.js");
      nyKredit = agare ? await anvandKredit(agare, readiness.plan.loopaId) : null;
      if (!nyKredit) {
        return sendJson(res, 409, {
          error: "Gratisförsäljningen gick inte att använda — den kan ha gått ut. Välj igen.",
          ...(await traderaState(job)),
        });
      }
    }
    job.saleTerms = {
      commissionRate: nollProvision || nyKredit ? GRATIS_ANDEL : STANDARD_ANDEL,
      referralCreditId: nyKredit?.id ?? null,
      partner: partner?.slug ?? null,
      ersattning: mpVal,
      decidedAt: new Date().toISOString(),
    };
    if (partner) console.info(`[partner] job ${jobId} läggs upp via ${partner.namn}${nollProvision ? " — 0 % provision" : ""}.`);
  }

  try {
    await markTraderaPending(job);
  } catch (err) {
    // Villkoren skrevs i samma anrop och möbeln kom aldrig i kö. Krediten går tillbaka.
    if (nyKredit) {
      job.saleTerms = null;
      const { lamnaTillbakaKredit } = await import("./referral/regler.js");
      await lamnaTillbakaKredit(nyKredit.id).catch(() => undefined);
    }
    // Massproductions-valet likaså: möbeln kom aldrig i kö, så säljaren får välja igen.
    if (villkorNyss && arMp) job.saleTerms = null;
    throw err;
  }

  /**
   * Massproductions-krediterna, EFTER att möbeln står i kö — ett tryck som föll ska aldrig ge
   * credits. Idempotent per möbel (reserveraCredits), så ett nytt tryck efter ett avslag i
   * granskningen ger inte dubbla. Ett fel här stoppar inte överlämningen: valet står på möbelns
   * villkor och posten kan skrivas om i efterhand; loggen bär orsaken.
   */
  const ersattning = job.saleTerms?.ersattning;
  const credsAgare = ownerIdOf(job);
  if (ersattning?.typ === "credits" && credsAgare) {
    try {
      const { reserveraCredits } = await import("./massproductions.js");
      const titel = job.result?.listing?.result?.listing.title ?? job.listing?.result?.listing.title ?? readiness.plan.title;
      await reserveraCredits({ userId: credsAgare, jobId, titel, mobelprisSek: ersattning.mobelprisSek });
      // Brevet till Massproductions går INTE här, utan när möbeln är såld (butik/store.ts, claimForSale).
    } catch (err) {
      console.error(`[massproductions] credits för ${jobId} kunde inte skrivas:`, err instanceof Error ? err.message : err);
    }
  }

  /**
   * Inbjudan belönas HÄR: säljaren kom kanske via en väns länk, och det här är deras annons. Är det
   * den första efter inbjudan får vännen sin gratisförsäljning (referral/regler.ts). Efter att
   * annonsen står i kö, så att ett tryck som föll aldrig ger något — och utan att vänta: säljarens
   * svar ska inte hänga på inbjudningslagret.
   */
  const saljare = ownerIdOf(job);
  if (saljare) {
    void import("./referral/regler.js")
      .then(({ efterForstaAnnons }) => efterForstaAnnons({ saljarId: saljare, saleId: readiness.plan.loopaId }))
      .then((r) => { if (r.utfall === "kredit") console.info(`[referral] ${saljare} lade upp sin första annons — inbjudaren fick en gratisförsäljning.`); })
      .catch((err) => console.warn(`[referral] inbjudan kunde inte belönas för ${jobId}:`, err instanceof Error ? err.message : err));
  }
  /**
   * VÅRA EGNA annonser (admin eller INTERN_EMAILS) står inte i godkännandekön: inget brev, ingen
   * AI-granskning. Panelen visar dem som läget "intern" (adminAnnonser.ts, lageAv) — de kan
   * godkännas för hand, men ingen ska behöva ta ställning till ett test.
   */
  const { epostPerKonto } = await import("./admin.js");
  const agarEpost = job.ownerEmail ?? (saljare ? ((await epostPerKonto().catch(() => new Map<string, string>())).get(saljare) ?? null) : null);
  if (isInternEmail(agarEpost)) {
    console.info(`[tradera] job ${jobId} är vår egen (${agarEpost}) — ställs inte i godkännandekön.`);
    return sendJson(res, 202, await traderaState(job));
  }
  console.info(`[tradera] job ${jobId} väntar på godkännande — ${readiness.plan.loopaId} "${readiness.plan.title}"`);
  // Annonsgranskaren läser annonsen medan den står i kön, så att rekommendationen finns när admin
  // öppnar den. Bara en rekommendation — se granskning/agent.ts. Får aldrig fälla säljarens svar.
  // Efter granskningen: är automatiskt godkännande påslaget (LOOPA_AUTOGODKANN=1, av som standard) och
  // inget talar emot annonsen går den ut utan att vänta på en admin. Annars ligger den kvar i kön.
  void import("./granskning/agent.js")
    .then(({ granskaAnnons }) => granskaAnnons(readiness.plan.loopaId, "auto"))
    .then(async (granskning) => {
      const { autoGodkannOmSakert } = await import("./autoGodkannande.js");
      // Färsk läsning: granskningen tar minuter och jobbet kan ha ändrats under tiden.
      await autoGodkannOmSakert((await getJob(jobId)) ?? job, granskning);
    })
    .catch((err) => console.warn(`[granskning] kunde inte starta för ${jobId}:`, err instanceof Error ? err.message : err));
  void notifyAdminsOfPending(readiness.plan.loopaId, readiness.plan.title, readiness.plan.price);
  sendJson(res, 202, await traderaState(job));
}

/**
 * Ett brev till adminadresserna om att kön fått en ny annons. Går genom samma utskick som
 * efterlysningarna (notify/outbox.ts), så det hamnar där de andra breven hamnar. Får aldrig fälla
 * svaret till säljaren — kön syns i panelen oavsett.
 */
async function notifyAdminsOfPending(loopaId: string, title: string, price: number): Promise<void> {
  try {
    const { sendLetter } = await import("./efterlysning/notify.js");
    const base = (process.env.LOOPA_PUBLIC_URL ?? "").replace(/\/$/, "");
    const body = [
      `${title} (${loopaId}) väntar på godkännande. Pris till köpare: ${price} kr.`,
      "",
      `Öppna adminpanelen${base ? `: ${base}/admin` : ""} och tryck "Godkänn och lägg ut" så går den`,
      "upp i Butiken och på marknadsplatserna.",
    ].join("\n");
    for (const to of adminEmails()) {
      await sendLetter({ to, subject: `Ny annons att godkänna: ${title}`, body, kind: "granskning" });
    }
  } catch (err) {
    console.warn(`[tradera] kunde inte avisera admin om ${loopaId}:`, err instanceof Error ? err.message : err);
  }
}

// ---- Publik annons: /api/cards/:loopaId, utan inloggning --------------

/**
 * Kortet bakom ett Loopa-ID.
 *
 * Samma 404 för ett ogiltigt ID som för ett giltigt som ingen har: svaret ska inte gå att använda för
 * att kartlägga vilka ID som finns. Ett jobb utan färdig annonstext är ingen annons och räknas som
 * att ID:t inte finns.
 */
async function handleGetPublicCard(loopaId: string, res: ServerResponse) {
  const job = await jobByLoopaId(loopaId);
  const card = job ? publicCardFor(job) : null;
  if (!card) return sendJson(res, 404, { error: "Vi hittade ingen annons med det Loopa-ID:t." });
  sendJson(res, 200, card);
}

/** Frågan är text. 16 kB räcker för fråga plus samtalshistorik och är inte värt att ta emot mer av. */
const CHAT_BODY_BYTES = 16 * 1024;
const CHAT_WINDOW_MS = 60_000;
/** Per läsare. En verklig konversation är några frågor i minuten, inte tjugo. */
const CHAT_PER_IP = 10;
/** Över alla läsare tillsammans. Taket per IP hjälper inte mot någon som byter IP — det här gör. */
const CHAT_GLOBAL = 120;

const chatHits = new Map<string, number[]>();

/**
 * Vem frågan räknas på.
 *
 * Servern står bakom en Cloudflare-tunnel, så uttagets adress är tunnelns och alla läsare skulle bli
 * samma hink. `x-forwarded-for` är därför enda vägen till något som skiljer dem åt — och den går att
 * ljuga om. Det är avsiktligt godtaget: huvudet används BARA för att dela upp per-IP-hinken, och den
 * som förfalskar det springer i stället in i den globala gränsen, som ingen kan ta sig runt.
 */
function chatClientKey(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || "okänd";
}

/** null = släpp igenom. En sträng = svaret läsaren ska få i stället. */
function chatRateLimit(key: string): string | null {
  const now = Date.now();
  let total = 0;
  for (const [k, hits] of chatHits) {
    const fresh = hits.filter((t) => now - t < CHAT_WINDOW_MS);
    if (fresh.length === 0) chatHits.delete(k);
    else {
      chatHits.set(k, fresh);
      total += fresh.length;
    }
  }
  if (total >= CHAT_GLOBAL) return "Chatten har många frågor just nu. Försök igen om en stund.";
  const mine = chatHits.get(key) ?? [];
  if (mine.length >= CHAT_PER_IP) return "Du har ställt många frågor på kort tid. Vänta en minut.";
  chatHits.set(key, [...mine, now]);
  return null;
}

/** Samtalet ägs av klienten, så inget i det är betrott. Formen prövas, längden kapas i cardChat.ts. */
function readChatHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is ChatTurn =>
      !!t && typeof t === "object" &&
      (t.role === "user" || t.role === "assistant") &&
      typeof t.content === "string" && t.content.trim().length > 0)
    .map((t) => ({ role: t.role, content: t.content }));
}

/**
 * Chatten på kortet.
 *
 * Öppen precis som kortet själv, och av samma skäl: den som läser ett Loopa-ID i en Tradera-annons
 * har inget konto hos oss. Boten får se exakt det `handleGetPublicCard` skulle ha svarat med — inget
 * som stannar bakom inloggningen kan läcka ut genom en fråga, eftersom det aldrig når modellen.
 */
async function handleCardChat(loopaId: string, req: IncomingMessage, res: ServerResponse) {
  const limited = chatRateLimit(chatClientKey(req));
  if (limited) return sendJson(res, 429, { error: limited });

  const body = await readJsonBody<{ question?: unknown; history?: unknown }>(req, CHAT_BODY_BYTES);
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return sendJson(res, 400, { error: "Skriv en fråga." });
  if (question.length > MAX_QUESTION_CHARS) {
    return sendJson(res, 400, { error: `Frågan får vara högst ${MAX_QUESTION_CHARS} tecken.` });
  }

  // Samma 404 som kortet, av samma skäl: svaret ska inte gå att använda för att kartlägga vilka ID
  // som finns.
  const job = await jobByLoopaId(loopaId);
  const card = job ? publicCardFor(job) : null;
  if (!card) return sendJson(res, 404, { error: "Vi hittade ingen annons med det Loopa-ID:t." });

  try {
    const { answer, source } = await answerCardQuestion(card, question, readChatHistory(body.history));
    sendJson(res, 200, { answer, source });
  } catch (err) {
    // Modellen nere är inte samma sak som ett trasigt kort. Säg det, och låt läsaren försöka igen.
    console.error("[card-chat]", err);
    sendJson(res, 503, { error: "Chatten kunde inte nås just nu. Försök igen om en stund." });
  }
}

/**
 * Modellväljarens miniatyrer.
 *
 * REN FILUTLÄMNING. Adressen bär ett filnamn och ingenting annat — inte en källadress — så porten
 * kan inte förmås att hämta något åt den som frågar. Filerna är redan hämtade och nedskalade när
 * kandidaterna publicerades (se kandidatbild.ts); det här steget läser bara från disk.
 *
 * Utanför grinden, som bilderna den ersätter: väljarskärmen visas innan jobbet har en ägare, och en
 * miniatyr av en butiksprodukt bär ingenting privat.
 *
 * ETT ÅR I CACHEN. Namnet är en sha1-summa av källadressen, så innehållet kan aldrig ändras under
 * ett namn — den starkaste formen av oföränderlighet en cache kan få. Bilden hämtas därmed en gång
 * per telefon och aldrig igen, vilket är hela poängen med att göra den till vår.
 */
async function handleKandidatbild(namn: string, res: ServerResponse) {
  if (!giltigtKandidatbildsnamn(namn)) return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  const abs = path.join(kandidatbilderDir(), namn);
  try {
    await stat(abs);
  } catch {
    return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  }
  res.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Cache-Control": "public, max-age=31536000, immutable",
  });
  res.end(await readFile(abs));
}

/**
 * Startsidans chatt: "Hur fungerar det?".
 *
 * Öppen och FÖRE grinden, med flit. Den som står på startsidan och undrar vad det kostar har per
 * definition inget konto — att kräva inloggning för att få veta vad tjänsten går ut på vore att
 * svara på frågan med en grind.
 *
 * Ingen möbel, inget jobb, inget kort. Boten ser bara den faktaruta som står i saljChat.ts, alltså
 * samma sak som finns tryckt på sidan. Det gör vägen ointressant som läcka: det finns ingenting
 * bakom den att komma åt.
 */
async function handleSaljChat(req: IncomingMessage, res: ServerResponse) {
  const limited = chatRateLimit(chatClientKey(req));
  if (limited) return sendJson(res, 429, { error: limited });

  const body = await readJsonBody<{
    question?: unknown;
    history?: unknown;
    /** Samtalets id, sessionen, kontot och steget — allt frivilligt, allt prövat i data/samtal.ts. */
    samtal?: unknown;
    sess?: unknown;
    uid?: unknown;
    steg?: unknown;
  }>(req, CHAT_BODY_BYTES);
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return sendJson(res, 400, { error: "Skriv en fråga." });
  if (question.length > MAX_SALJ_QUESTION_CHARS) {
    return sendJson(res, 400, { error: `Frågan får vara högst ${MAX_SALJ_QUESTION_CHARS} tecken.` });
  }

  /**
   * Samtalet skrivs ned, och det är en ändring av vad den här vägen är.
   *
   * Frågan passerar ändå för att kunna besvaras; anteckningen är ett `appendFile` efter att svaret
   * gått iväg, aldrig före. Skälet står i data/samtal.ts: kategorin "process" säger att folk undrar,
   * meningen säger vad de undrar över — och den är det enda sättet att se när boten svarat fel.
   *
   * SKRIVNINGEN FÅR INTE FÄLLA SVARET. En disk som är full är ett problem för oss, inte för den som
   * står på startsidan och väntar på ett svar.
   */
  const anteckna = async (svar: string, fel: boolean) => {
    try {
      const { spara: sparaSamtal } = await import("./data/samtal.js");
      await sparaSamtal({
        samtal: body.samtal,
        sess: body.sess,
        uid: body.uid,
        chatt: "start",
        steg: body.steg,
        fraga: question,
        svar,
        fel,
      });
    } catch {
      // Tyst. Se ovan.
    }
  };

  try {
    const { answer } = await answerSaljQuestion(question, readChatHistory(body.history));
    sendJson(res, 200, { answer });
    await anteckna(answer, false);
  } catch (err) {
    console.error("[salj-chat]", err);
    sendJson(res, 503, { error: "Chatten kunde inte nås just nu. Försök igen om en stund." });
    await anteckna("", true);
  }
}

/**
 * Säljguiden: en fråga från var som helst i säljflödet. Se saljGuide.ts.
 *
 * Utanför grinden, som startsidans chatt: guiden står på steg där säljaren ännu inte har ett konto
 * (filmningen). Möbelns uppgifter följer med bara när anroparen ÄGER jobbet — ett okänt eller
 * utloggat anrop får en vanlig processguide, och ingen kan fråga ut någon annans möbel.
 */
async function handleSaljGuide(req: IncomingMessage, res: ServerResponse) {
  const limited = chatRateLimit(chatClientKey(req));
  if (limited) return sendJson(res, 429, { error: limited });

  const body = await readJsonBody<{
    question?: unknown;
    history?: unknown;
    steg?: unknown;
    jobId?: unknown;
    samtal?: unknown;
    sess?: unknown;
    uid?: unknown;
  }>(req, CHAT_BODY_BYTES);
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) return sendJson(res, 400, { error: "Skriv en fråga." });
  if (question.length > MAX_SALJ_QUESTION_CHARS) {
    return sendJson(res, 400, { error: `Frågan får vara högst ${MAX_SALJ_QUESTION_CHARS} tecken.` });
  }
  const { answerGuideQuestion, GUIDE_STEG, mobelKontext } = await import("./saljGuide.js");
  const steg = typeof body.steg === "string" && GUIDE_STEG.has(body.steg) ? body.steg : "capture";

  let mobel: string | null = null;
  let egetJobb: ConditionJob | null = null;
  let agare: string | null = null;
  if (typeof body.jobId === "string" && body.jobId) {
    const identity = await identityFromRequest(req).catch(() => null);
    const job = identity ? await getJob(body.jobId).catch(() => undefined) : undefined;
    if (identity && job && (ownerIdOf(job) === identity.id || identity.isAdmin)) {
      mobel = mobelKontext(job);
      egetJobb = job;
      agare = identity.id;
    }
  }
  /** Ändringar bara på säljarens eget jobb, och bara när det finns en annons att ändra i. */
  const kanAndra = !!egetJobb && !!(egetJobb.result?.listing ?? egetJobb.listing ?? egetJobb.pendingListing)?.result;

  const anteckna = async (svar: string, fel: boolean) => {
    try {
      const { spara: sparaSamtal } = await import("./data/samtal.js");
      await sparaSamtal({ samtal: body.samtal, sess: body.sess, uid: body.uid, chatt: "guide", steg, fraga: question, svar, fel });
    } catch {
      // Tyst, som startsidans chatt: anteckningen får aldrig fälla svaret.
    }
  };

  try {
    const svar = await answerGuideQuestion(question, readChatHistory(body.history), steg as never, mobel, kanAndra);
    let answer = svar.answer;
    let andring: { sammanfattning: string[]; angraId: string } | null = null;
    if (svar.andring && egetJobb && agare) {
      const utfall = await utforGuideAndring(egetJobb, agare, svar.andring);
      if ("fel" in utfall) answer = `Jag kunde inte göra ändringen: ${utfall.fel}`;
      else andring = utfall;
    }
    sendJson(res, 200, { answer, andring });
    await anteckna(answer + (andring ? ` [ändrade: ${andring.sammanfattning.join("; ")}]` : ""), false);
  } catch (err) {
    console.error("[salj-guide]", err);
    sendJson(res, 503, { error: "Guiden kunde inte nås just nu. Försök igen om en stund." });
    await anteckna("", true);
  }
}

/**
 * Det som fanns före en ändring guiden gjort, så att "Ångra" kan återställa exakt — inte en ny
 * rättelse ovanpå, som hade tappat källorna på rader som aldrig ändrades. I minnet och i tio minuter:
 * ångra är för stunden efter, inte för i morgon. Bunden till jobbet och ägaren.
 */
const guideAngra = new Map<
  string,
  { jobId: string; agare: string; at: number; attributes?: ListingAttribute[]; description?: string; priceLadder?: PriceLadder | null }
>();
const ANGRA_MS = 10 * 60_000;

/** Raden i annonsen som säljaren menar: samma etikett, utan hänsyn till versaler och mellanslag. */
function samma(a: string, b: string): boolean {
  const n = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  return n(a) === n(b);
}

/**
 * Utför en ändring guiden föreslagit, med samma funktioner som säljarens egna rutor. Svarar med vad
 * som ändrades i klartext och ett id att ångra med — eller med varför det inte gick.
 */
async function utforGuideAndring(
  job: ConditionJob,
  agare: string,
  andring: import("./saljGuide.js").GuideAndring,
): Promise<{ sammanfattning: string[]; angraId: string } | { fel: string }> {
  const annons = (job.result?.listing ?? job.listing ?? job.pendingListing)?.result;
  if (!annons) return { fel: "annonsen finns inte än." };
  const angraId = randomUUID();
  const fore = { jobId: job.id, agare, at: Date.now() };

  if (andring.typ === "matt") {
    const tidigare = annons.attributes.map((a) => ({ ...a }));
    const nya = annons.attributes.map((a) => ({ key: a.key, label: a.label, value: a.value }));
    const sammanfattning: string[] = [];
    for (const rad of andring.rader) {
      const finns = nya.find((a) => samma(a.label, rad.etikett));
      if (finns) {
        if (finns.value === rad.varde) continue;
        sammanfattning.push(`${finns.label}: ${finns.value} → ${rad.varde}`);
        finns.value = rad.varde;
      } else {
        sammanfattning.push(`${rad.etikett}: ${rad.varde} (ny)`);
        nya.push({ key: rad.etikett.toLowerCase().replace(/\s+/g, "_"), label: rad.etikett, value: rad.varde });
      }
    }
    if (sammanfattning.length === 0) return { fel: "uppgifterna stod redan så." };
    await tillampaAnnonsRattelse(job, { attributes: nya });
    guideAngra.set(angraId, { ...fore, attributes: tidigare });
    return { sammanfattning, angraId };
  }

  if (andring.typ === "beskrivning") {
    const tidigare = annons.listing.description;
    await tillampaAnnonsRattelse(job, { description: andring.text });
    guideAngra.set(angraId, { ...fore, description: tidigare });
    return { sammanfattning: ["Beskrivningen är omskriven"], angraId };
  }

  // Pris. Utan angivet golv behålls det gamla om det ryms under startpriset, annars blir golvet
  // startpriset — ingen sänkning säljaren inte bett om.
  const tidigare = job.priceLadder ?? null;
  const golv = andring.golvpris ?? (tidigare && tidigare.floorPrice <= andring.startpris ? tidigare.floorPrice : andring.startpris);
  const utfall = await tillampaPrisplan(job, {
    startPrice: andring.startpris,
    floorPrice: golv,
    weeklyDropPct: tidigare?.weeklyDropPct,
  });
  if ("error" in utfall) return { fel: utfall.error };
  guideAngra.set(angraId, { ...fore, priceLadder: tidigare });
  return {
    sammanfattning: [`Startpris ${utfall.ladder.startPrice} kr, golvpris ${utfall.ladder.floorPrice} kr`],
    angraId,
  };
}

/** POST /api/salj/guide/angra { angraId } — återställer det som fanns före guidens ändring. */
async function handleSaljGuideAngra(req: IncomingMessage, res: ServerResponse) {
  const body = await readJsonBody<{ angraId?: unknown }>(req, 4 * 1024);
  const post = typeof body.angraId === "string" ? guideAngra.get(body.angraId) : undefined;
  if (!post || Date.now() - post.at > ANGRA_MS) return sendJson(res, 410, { error: "Ändringen går inte att ångra längre." });
  const identity = await identityFromRequest(req).catch(() => null);
  if (!identity || (identity.id !== post.agare && !identity.isAdmin)) return sendJson(res, 403, { error: "Inte din ändring." });
  const job = await getJob(post.jobId);
  const annons = job ? (job.result?.listing ?? job.listing ?? job.pendingListing)?.result : null;
  if (!job || !annons) return sendJson(res, 404, { error: "Annonsen finns inte." });
  if (post.attributes) annons.attributes = post.attributes;
  if (post.description !== undefined) annons.listing.description = post.description;
  if (post.priceLadder !== undefined) job.priceLadder = post.priceLadder ?? undefined;
  await persist(job);
  guideAngra.delete(body.angraId as string);
  if (post.attributes || post.description !== undefined) {
    const { schemalaggAnnonsUppdatering } = await import("./integrations/annonsUppdatering.js");
    void schemalaggAnnonsUppdatering(job);
  }
  sendJson(res, 200, { ok: true });
}

// ---- public API: /v1/condition, authenticated with x-api-key ---------------

async function handleApiCreate(req: IncomingMessage, res: ServerResponse) {
  const auth = checkApiKey(req.headers["x-api-key"]);
  if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
  const out = await createConditionJob(await readJsonBody<CreateJobBody>(req));
  if ("error" in out) return sendJson(res, 400, out);
  sendJson(res, 202, { ...out, statusUrl: `/v1/condition/${out.jobId}` });
}

async function handleApiGet(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const auth = checkApiKey(req.headers["x-api-key"]);
  if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  sendJson(res, 200, {
    jobId: job.id,
    status: job.error ? "error" : job.progress.stage === "done" ? "done" : "running",
    stage: job.progress.stage,
    message: job.progress.message,
    error: job.error,
    result: job.result,
  });
}

/**
 * Säljarens egna annonser, och bara de.
 *
 * Ägarlösa jobb ligger kvar synliga för alla: de skapades innan appen hade konton, och att dölja dem
 * hade tömt historiken för den som byggde upp den. Allt som skapas härefter bär en ägare.
 */
async function handleListJobs(res: ServerResponse, identity: Identity) {
  const all = await listJobs();
  // Ett skicktest (conditionOnly) är ett gränssnitt som provats, inte en möbel säljaren vill sälja: det ska inte
  // ligga i "Mina annonser" som en annons utan rubrik. Adminlistan visar det ändå — det kostar riktiga anrop.
  return sendJobSummaries(res, all.filter((j) => owns(j, identity) && !j.conditionOnly));
}

/**
 * Listraderna, i EN form.
 *
 * Profilen och adminpanelen visar samma rad — samma miniatyr, samma pris, samma avgörande av om
 * jobbet blev en annons. Två kopior av den uträkningen hade betytt att panelen förr eller senare
 * påstod något annat om ett kort än säljarens egen profil gör.
 */
async function sendJobSummaries(res: ServerResponse, jobs: Awaited<ReturnType<typeof listJobs>>) {
  // Jobb från före omslagsvalet får sitt uträknat här, en gång, och sparat. Utan det behåller de sin
  // första bildruta som miniatyr — den som ofta är svart.
  await Promise.all(jobs.map((j) => resolveCoverImageId(j)));
  /**
   * Butikens läge per möbel, slaget upp en gång för hela listan.
   *
   * `sale` nedan är TRADERA och bara Tradera — den sattes när "Sälj med Loopa" byggdes. Loopa Butik
   * kom efteråt och har sitt eget lager (butik/store.ts), och utan den här uppslagningen kunde
   * profilen inte skilja en möbel som ligger ute i vår egen butik från en som bara är sparad. Det är
   * den enda frågan en säljare öppnar profilen för att få svar på.
   */
  const shopByJob = new Map<string, {
    state: string;
    listedAt: string;
    soldAt: string | null;
    soldChannel: string | null;
    priceSek: number | null;
    utbetalning: { at: string; saljarenSek: number; loopaSek: number; andel: number } | null;
  }>();
  try {
    const { store: butikStore } = await import("./butik/store.js");
    for (const r of await butikStore().all()) {
      if (r.jobId) {
        shopByJob.set(r.jobId, {
          state: r.state,
          listedAt: r.listedAt,
          soldAt: r.soldAt,
          soldChannel: r.soldChannel,
          priceSek: r.reservedPriceSek,
          // Kvittot, när möbeln är utbetald. Det säljaren faktiskt fick, inte vad den såldes för.
          utbetalning: r.utbetalning
            ? { at: r.utbetalning.at, saljarenSek: r.utbetalning.saljarenSek, loopaSek: r.utbetalning.loopaSek, andel: r.utbetalning.andel }
            : null,
        });
      }
    }
  } catch {
    // Utan butikslager är varje jobb bara en sparad annons, som förut. Profilen ska inte falla på det.
  }
  /**
   * Statistiken och ordrarna slås upp EN gång för hela listan, inte per rad.
   *
   * Samma skäl som i adminpanelen: en profil med trettio annonser hade annars läst orderfilen
   * trettio gånger och byggt om mätningens index lika ofta. Faller någon av dem är det inte ett fel
   * som ska fälla profilen — säljaren får sin lista utan siffror i stället för ingen lista alls.
   */
  const statistikPerAnnons = await allStatistik().catch(() => new Map<string, AnnonsStatistik>());
  const ordrarPerJobb = new Map<string, { status: string; reference: string; deliveryDate: string | null; deliveryWindow: string | null; senasteBesked: string | null }>();
  try {
    const { allOrders, publikHistorik } = await import("./butik/orders.js");
    const { store: butikStore } = await import("./butik/store.js");
    const jobbPerProdukt = new Map<string, string>();
    for (const r of await butikStore().all()) if (r.jobId) jobbPerProdukt.set(r.id, r.jobId);
    for (const order of await allOrders()) {
      if (order.status === "pending" || order.status === "cancelled") continue;
      const jobId = jobbPerProdukt.get(order.productId);
      if (!jobId) continue;
      const publika = publikHistorik(order);
      ordrarPerJobb.set(jobId, {
        status: order.status,
        reference: order.reference,
        deliveryDate: order.deliveryDate,
        deliveryWindow: order.deliveryWindow,
        // Säljaren ser SENASTE beskedet, inte hela historiken. De är inte part i leveransen — de
        // ska veta att den rör sig, inte följa varje steg i den.
        senasteBesked: publika.length ? publika[publika.length - 1].note : null,
      });
    }
  } catch {
    // Utan ordrar är en såld möbel bara såld, som förut.
  }

  sendJson(
    res,
    200,
    jobs.map((j) => {
      // Annonsen kan sitta på tre ställen: i resultatet, kvar på jobbet när besiktningen föll, eller
      // ännu inte inflyttad. Profilen ska visa kortet i alla tre fallen.
      const listing = j.result?.listing ?? j.listing ?? j.pendingListing ?? null;
      return {
        id: j.id,
        loopaId: loopaIdFor(j.id),
        createdAt: j.createdAt,
        progress: j.progress,
        grade: j.result?.grade ?? null,
        identity: j.identity ?? null,
        price: j.result?.price ?? null,
        thumbnailImageId: j.result?.coverImageId ?? j.result?.images[0]?.id ?? null,
        // Samma omslag som kortet, i samma ordning: tillverkarens katalogbild först, säljarens egna
        // bildruta som reserv. Listan och kortet ska visa samma bild — två olika bilder av samma
        // möbel på två skärmar är sämre än vilken av dem som helst.
        coverImageUrl: j.result?.productImage?.url
          ?? j.productImage?.url
          ?? (j.result?.coverImageId ? `/api/jobs/${j.id}/images/${j.result.coverImageId}` : null),
        error: j.error,
        hasListing: listing?.status === "ok" && !!listing.result,
        listingTitle: listing?.result?.listing.title ?? null,
        // `tradera` sätts först när säljaren tryckt på "Sälj med Loopa", så ett kort utan den har
        // aldrig lagts ut. Profilen skiljer på de två: en möbel som säljs just nu är inte en sparad
        // annons, den ligger ute hos köparna.
        sale: j.tradera ? { status: j.tradera.status, url: j.tradera.url } : null,
        // Loopa Butiks eget läge. Null = möbeln har aldrig lagts in i butiken.
        shop: shopByJob.get(j.id) ?? null,
        /**
         * Hur annonsen går: visningar, klick och hur länge den legat ute.
         *
         * MÄTNINGEN FANNS REDAN (analys/store.ts) men bara adminpanelen läste den. Säljaren såg sin
         * annons ligga ute i tre veckor utan att veta om noll eller trehundra personer tittat på
         * den, och det är skillnaden mellan "sänk priset" och "ha tålamod".
         */
        statistik: statistikPerAnnons.get(loopaIdFor(j.id)) ?? null,
        /** Köpet, när möbeln sålts i vår egen butik. Null för Tradera-affärer och osålda möbler. */
        order: ordrarPerJobb.get(j.id) ?? null,
      };
    }),
  );
}

// ---- mätningen: /api/analys och visningsräkningen ---------------------------

/**
 * Loopa-ID:t ur en egenskap som kan bära ett.
 *
 * Klienten skickar `item_id` på produkthändelser och `produkt` på utbudsraden — samma sak under två
 * namn, för att namnen redan fanns i GA-anropen och att byta dem hade gjort de befintliga
 * dataLayer-mätningarna oläsbara. Här slås de ihop.
 */
function annonsUr(props: Record<string, unknown>): string | null {
  for (const nyckel of ["item_id", "produkt"]) {
    const v = props[nyckel];
    if (typeof v === "string" && /^LP-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(v.trim())) return v.trim().toUpperCase();
  }
  return null;
}

/**
 * Besökarens avtryck, för att kunna skilja en visning från en omladdning.
 *
 * Adressen tas ur X-Forwarded-For när den finns — servern står bakom nginx i drift
 * (deploy/oracle/) och skulle annars se samma proxy-IP för alla. Den lämnar aldrig den här raden:
 * `avtryck` hashar den med ett salt som byts vid varje omstart, och det är hashen som lagras.
 */
function besokare(req: IncomingMessage): string {
  const vidare = req.headers["x-forwarded-for"];
  const ip = (Array.isArray(vidare) ? vidare[0] : vidare)?.split(",")[0]?.trim() || req.socket.remoteAddress || null;
  return avtryck(ip, typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null);
}

/** Sökrobotar räknas inte. En annons som "setts" 400 gånger av Googlebot är inte sedd av någon. */
const ROBOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|monitor|curl|wget|headless/i;

/**
 * Räknar en sidvisning. Väntar aldrig — en mätning får inte ligga i vägen för svaret.
 *
 * Serverräknad och inte klientmätt, av två skäl: anropet sker ändå (produktsidan och kortet hämtar
 * sin data härifrån), och en besökare ska inte kunna påstå visningar på någon annans annons.
 */
function raknaVisning(handelse: "annons_visning" | "kort_visning", id: string, req: IncomingMessage): void {
  const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "";
  if (ROBOT.test(ua)) return;
  void spara(handelse, id.trim().toUpperCase(), {}, besokare(req));
}

/**
 * Klientens händelser. Svarar 204 oavsett utfall — se anropsstället.
 *
 * Serverhändelser tas INTE emot här: `annons_visning` och `kort_visning` skrivs bara av servern
 * själv, och en väg som lät en besökare skicka in dem hade gjort visningssiffran till något vem som
 * helst kunde skriva.
 */
async function handleAnalys(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await readJsonBody<{ event?: string; props?: Record<string, unknown> }>(req, 8 * 1024);
    const event = typeof body.event === "string" ? body.event : "";
    const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "";
    if (KLIENTHANDELSER.has(event) && !ROBOT.test(ua)) {
      const props = body.props && typeof body.props === "object" ? body.props : {};
      await spara(event, annonsUr(props), props);
    }
  } catch {
    // En trasig kropp är inte värd ett felmeddelande — se anropsstället.
  }
  res.writeHead(204);
  return res.end();
}

// ---- besöksmätningen: /api/data/besok ---------------------------------------

/**
 * Besökens källa och sidbyten. Svarar 204 oavsett utfall, precis som flödet och /api/analys.
 *
 * Utanför grinden av samma skäl som flödet: den som kommer från en Facebook-länk har inget konto än,
 * och det är just hen mätningen finns för. Vitlistan och normaliseringen i data/besok.ts är
 * säkerheten; `uid` är påstådd av klienten, under samma villkor som i flödet.
 */
async function handleBesoksHandelse(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await readJsonBody<{ sess?: string; uid?: string | null; event?: string; props?: Record<string, unknown> }>(
      req,
      8 * 1024,
    );
    const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "";
    if (typeof body.sess === "string" && typeof body.event === "string" && !ROBOT.test(ua)) {
      const { spara: sparaBesok } = await import("./data/besok.js");
      const props = body.props && typeof body.props === "object" ? body.props : {};
      await sparaBesok(body.sess, body.event, props, typeof body.uid === "string" ? body.uid : null);
    }
  } catch {
    // Se handleAnalys.
  }
  res.writeHead(204);
  return res.end();
}

// ---- flödesmätningen: /api/data/flode ---------------------------------------

/**
 * Säljflödets händelser. Svarar 204 oavsett utfall, precis som /api/analys.
 *
 * UTANFÖR GRINDEN, och det är hela poängen: märkesvalet och filmningen sker innan säljaren har ett
 * konto, och de två stegen är just de där flest försvinner. En mätning som börjar först vid
 * inloggningen hade missat det den finns för att mäta.
 *
 * Vitlistan i data/flode.ts är säkerheten — händelsenamn, steg och egenskaper prövas alla där, och
 * ingenting som en klient hittar på tar sig in i filen.
 */
async function handleFlodesHandelse(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await readJsonBody<{
      sess?: string;
      jobId?: string | null;
      uid?: string | null;
      event?: string;
      props?: Record<string, unknown>;
    }>(req, 8 * 1024);
    const ua = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "";
    if (typeof body.sess === "string" && typeof body.event === "string" && !ROBOT.test(ua)) {
      const { spara: sparaFlode } = await import("./data/flode.js");
      await sparaFlode(
        body.sess,
        typeof body.jobId === "string" ? body.jobId : null,
        body.event,
        body.props ?? {},
        /**
         * Kontot som klienten påstår.
         *
         * PRÖVAS INTE HÄR, och det är ett medvetet val med en gräns. Raderna kommer ofta via
         * `sendBeacon` när fliken stängs — den kan inte bära ett Authorization-huvud — så ett krav
         * på token hade tyst kastat just de rader mätningen finns för. Påståendet duger till en
         * tratt; det styrkta ägarskapet tas ur jobbet vid läsningen. Se data/dataset.ts.
         */
        typeof body.uid === "string" ? body.uid : null,
      );
    }
  } catch {
    // En trasig kropp är inte värd ett felmeddelande. Se anropsstället.
  }
  res.writeHead(204);
  return res.end();
}

// ---- adminpanelen: /api/admin/*, bara för adresserna i admin.ts -------------

/**
 * Alla konton, med hur många annonser var och en har.
 *
 * Adminens egen token skickas vidare till Supabase av `listAccounts` — utan servicenyckel är det den
 * enda vägen till namnen bakom id:na, och den lyder databasens radsäkerhet precis som klienten gör.
 */
async function handleAdminUsers(req: IncomingMessage, res: ServerResponse) {
  sendJson(res, 200, await listAccounts(bearerToken(req)));
}

/** Ett kontos jobb, i samma form som säljarens egen profil ser dem. */
async function handleAdminUserJobs(userId: string, res: ServerResponse) {
  const all = await listJobs();
  return sendJobSummaries(res, all.filter((j) => ownerIdOf(j) === userId));
}

function findImage(job: Awaited<ReturnType<typeof getJob>>, imageId: string): CapturedImage | undefined {
  return job?.result?.images.find((i) => i.id === imageId);
}

async function handleGetImage(jobId: string, imageId: string, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job not found" });
  const image = findImage(job, imageId);
  if (!image) return sendJson(res, 404, { error: "Image not found" });
  const abs = path.join(jobDir(jobId), "originals", image.path);
  await streamFile(abs, res);
}

/**
 * Omslaget: säljarens bildruta, urklippt mot vitt. Ligger som en enda fil per jobb.
 *
 * Egen väg och inte en bild bland `images`: den är HÄRLEDD, inte fotograferad, och den är den enda
 * bilden av säljarens möbel som får lämna inloggningen (se den publika vägen nedan).
 */
async function handleGetCover(jobId: string, res: ServerResponse) {
  await streamFile(path.join(jobDir(jobId), "cover", "cover.jpg"), res);
}

/**
 * Kortets omslag, slaget på Loopa-ID och utan inloggning: säljarens EGNA bildruta, orörd.
 *
 * Vägen serverade en tid urklippet — möbeln friklippt mot vitt eller mot sin egen suddade bakgrund.
 * Det är avvecklat: en mask som nästan lyckas ger en möbel med en tvättkorg fastvuxen i armstödet,
 * och redigerade foton som misslyckas ser värre ut än oredigerade som är tråkiga. Kortet visar
 * tillverkarens katalogbild när den finns, och den här bildrutan annars — se publicCard.ts.
 *
 * Kortet måste dessutom FINNAS publikt för att bilden ska lämnas ut: ett jobb utan färdig annons har
 * inget publikt kort, och då har det inget publikt omslag heller.
 */
async function handleGetPublicCover(loopaId: string, res: ServerResponse) {
  const job = await jobByLoopaId(loopaId);
  if (!job || !publicCardFor(job)) {
    return sendJson(res, 404, { error: "Vi hittade ingen annons med det Loopa-ID:t." });
  }
  /**
   * PRODUKTBILDEN FÖRST: säljarens möbel mot rent vitt, byggd av pipeline/bild/.
   *
   * Bara när kvalitetskontrollen godkänt den. Ett urklipp som flaggats för granskning finns på disk
   * — en människa ska kunna öppna det — men går inte ut här av sig självt. Frågan ställs på ett enda
   * ställe (`harGodkantOmslag`) så att den här porten och butikens rutnät inte kan svara olika; gör
   * de det pekar rutnätet på en bild porten vägrar lämna ut, och varje sådan ruta blir en trasig
   * bild.
   */
  const cutout = cutoutOf(job);
  if (harGodkantOmslag(cutout)) {
    const produktbild = path.join(jobDir(job.id), "cover", "cover.jpg");
    if (existsSync(produktbild)) return await streamFile(produktbild, res);
  }

  /**
   * Reserven: bildrutan som säljaren tog, med rummet kvar.
   *
   * Sämre som omslag och ändå rätt svar när urklippet uteblev — en möbel i ett vardagsrum säger vad
   * som säljs, en tom ruta säger ingenting. Exponeringen är oförändrad mot förut: det är samma
   * bildruta den här porten alltid lämnat ut.
   */
  const imageId = await resolveCoverImageId(job);
  const image = imageId ? findImage(job, imageId) : undefined;
  if (!image) return sendJson(res, 404, { error: "Annonsen har ingen bild." });
  await streamFile(path.join(jobDir(job.id), "originals", image.path), res);
}

/**
 * En bild ur annonsens galleri, publikt och slagen på Loopa-ID.
 *
 * Numret är ETTBASERAT och pekar in i den lista kortet självt lade ut (`bilder` i publicCard.ts).
 * Det är alltså inte ett filnamn utan en plats i en granskad lista, och det är hela spärren: den som
 * gissar ett nummer kan bara nå bilder som redan står på det publika kortet.
 *
 * TRE SPÄRRAR, samma sort som bevisbilderna har:
 *
 *   1. Kortet måste finnas publikt.
 *   2. Omslaget måste vara godkänt, och den enskilda bilden måste vara det — `publikaGalleribilder`
 *      svarar på båda, och det är samma funktion kortet räknade sina adresser ur. De två kan därför
 *      inte hamna i otakt.
 *   3. Filnamnet kommer ur posten på disk, aldrig ur adressen. Ett nummer kan inte bli en sökväg.
 *
 * Bild 1 hamnar aldrig här: kortet lägger ut omslagets adress för den, som lämnar studioversionen.
 * Att den ändå går att be om är rätt — samma möbel mot vitt är ett fullgott svar, inte ett läckage.
 */
async function handleGetPublicGalleryImage(loopaId: string, nummer: string, res: ServerResponse) {
  const job = await jobByLoopaId(loopaId);
  if (!job || !publicCardFor(job)) {
    return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  }
  const n = Number(nummer);
  const bilder = publikaGalleribilder(cutoutOf(job));
  if (!Number.isInteger(n) || n < 1 || n > bilder.length) {
    return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  }
  const fil = bilder[n - 1].fil;
  // Bältet till hängslet ovan: en post på disk som av någon anledning bär en sökväg uppåt får inte
  // bli en filväg. Listan är vår egen, men den är också det enda som står mellan adressen och disken.
  if (fil.includes("..") || path.isAbsolute(fil)) {
    return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  }
  await streamFile(path.join(jobDir(job.id), "cover", fil), res);
}

/**
 * Bildrutan en skada syns i, publikt och slagen på Loopa-ID.
 *
 * Kortet räknar upp varje anmärkning i klartext. Den som läser "repa på vänster armstöd" har en
 * rimlig följdfråga — hur stor? — och den enda ärliga svaret är fotot med skadan utmärkt. Utan det
 * är skickrapporten ett påstående man får tro på.
 *
 * TRE SPÄRRAR, och de är hela gränsen:
 *
 *   1. Kortet måste finnas publikt. Inget färdigt annonsläge, ingen bild.
 *   2. Bild-id:t måste pekas ut av en KVARSTÅENDE skada — se publikaBildrutor. Den som gissar ett
 *      id kan alltså inte bläddra i filmningen, bara se de rutor kortet självt visar.
 *   3. Faller en skada bort ur rapporten tar den sin bild med sig ut ur porten samma sekund, för
 *      listan byggs ur samma filter som kortet.
 */
async function handleGetPublicDamageImage(loopaId: string, imageId: string, res: ServerResponse) {
  const job = await jobByLoopaId(loopaId);
  if (!job || !publicCardFor(job) || !publikaBildrutor(job).has(imageId)) {
    return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  }
  const image = findImage(job, imageId);
  if (!image) return sendJson(res, 404, { error: "Vi hittade ingen sådan bild." });
  await streamFile(path.join(jobDir(job.id), "originals", image.path), res);
}

async function handleGetCrop(jobId: string, filename: string, res: ServerResponse) {
  if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
    return sendJson(res, 400, { error: "Invalid filename" });
  }
  const abs = path.join(jobDir(jobId), "crops", filename);
  await streamFile(abs, res);
}

async function streamFile(abs: string, res: ServerResponse) {
  try {
    await stat(abs);
  } catch {
    return sendJson(res, 404, { error: "File not found" });
  }
  const buf = await readFile(abs);
  const ext = path.extname(abs).toLowerCase();
  const contentType = ext === ".png" ? "image/png" : "image/jpeg";
  res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-cache" });
  res.end(buf);
}

interface DamageActionBody {
  action: "confirm" | "reject" | "edit";
  patch?: Partial<Pick<Damage, "type" | "part" | "semanticLocation" | "severity" | "impact" | "description">>;
}

async function handleDamageAction(jobId: string, damageId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job || !job.result) return sendJson(res, 404, { error: "Job or result not found" });

  const body = await readJsonBody<DamageActionBody>(req);
  const damage = job.result.damages.find((d) => d.id === damageId);
  if (!damage) return sendJson(res, 404, { error: "Damage not found" });

  /**
   * Fyndet som modellen rapporterade det, FÖRE säljarens hand.
   *
   * Måste tas här: `Object.assign` nedan skriver över fälten på plats, och efteråt finns modellens
   * påstående ingenstans. Det är den enda anledningen till att raden finns — se data/rattelser.ts.
   */
  const { notera, noteraFalt } = await import("./data/rattelser.js");
  const fore = { type: damage.type, part: damage.part, semanticLocation: damage.semanticLocation, severity: damage.severity, impact: damage.impact, description: damage.description };

  if (body.action === "reject") {
    damage.sellerAction = "rejected";
    void notera({ jobId, omrade: "skick", falt: "fyndet finns", fyndId: damageId, aiSa: `${damage.type} på ${damage.part}`, manniskanSa: "finns inte", kalla: "saljare", notis: damage.description });
  } else if (body.action === "confirm") {
    damage.sellerAction = "confirmed";
    // Ett bekräftat fynd är lika mycket en etikett som ett avvisat: det är modellens träffar.
    void notera({ jobId, omrade: "skick", falt: "bekräftat", fyndId: damageId, aiSa: `${damage.type} på ${damage.part}`, manniskanSa: "stämmer", kalla: "saljare", notis: null });
  } else if (body.action === "edit") {
    damage.sellerAction = "corrected";
    if (body.patch) {
      Object.assign(damage, body.patch);
      void noteraFalt({ jobId, omrade: "skick", fyndId: damageId, kalla: "saljare", notis: null }, fore, { ...body.patch });
    }
  }

  await regradeAndReprice(job);
  sendJson(res, 200, job.result);
}

interface DisputeBody {
  dataUrl: string;
}

/**
 * The seller disputes one finding and backs it with a fresh close-up. Separate from handleDamageAction
 * on purpose: that one applies a decision the seller already made, this one asks for an adjudication
 * and may well come back KEEP.
 */
async function handleDispute(jobId: string, damageId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job || !job.result) return sendJson(res, 404, { error: "Job or result not found" });
  const damage = job.result.damages.find((d) => d.id === damageId);
  if (!damage) return sendJson(res, 404, { error: "Damage not found" });

  const body = await readJsonBody<DisputeBody>(req);
  const match = /^data:(image\/\w+);base64,(.+)$/.exec(body.dataUrl ?? "");
  if (!match) return sendJson(res, 400, { error: "Behöver en närbild som data-URL" });
  const [, mimeType, base64] = match;

  const dir = jobDir(jobId);
  await mkdir(path.join(dir, "disputes"), { recursive: true });
  const closeUpRel = path.join("disputes", `${damageId}.jpg`).replace(/\\/g, "/");
  await writeFile(path.join(dir, closeUpRel), Buffer.from(base64, "base64"));

  // The crop the finding was based on, when one was produced — it gives the adjudicator the "before".
  const cropPath = damage.evidence.find((e) => e.cropPath)?.cropPath;
  let originalCrop = null;
  if (cropPath) {
    try {
      originalCrop = await loadImageAsBase64(path.join(dir, cropPath));
    } catch {
      originalCrop = null;
    }
  }

  const outcome = await adjudicateDispute(damage, originalCrop, { mimeType, base64 });

  if (outcome.verdict === "REMOVE") {
    damage.sellerAction = "rejected";
  } else {
    damage.sellerAction = "confirmed";
  }
  damage.verificationReason = outcome.reason;

  /**
   * Domslutet loggas som en egen sorts rättelse.
   *
   * `granskning` och inte `saljare`: säljaren BAD om en omprövning, men det var en modell som
   * avgjorde den med en ny bild framför sig. Att bokföra det som säljarens ord hade gjort
   * träningsdatan osann på just den punkt där den är som intressantast — fallen där det första
   * omdömet ifrågasattes.
   */
  const { notera: noteraDispyt } = await import("./data/rattelser.js");
  void noteraDispyt({
    jobId,
    omrade: "skick",
    falt: "omprövat med närbild",
    fyndId: damageId,
    aiSa: `${damage.type} på ${damage.part}`,
    manniskanSa: outcome.verdict === "REMOVE" ? "finns inte" : "stämmer",
    kalla: "granskning",
    notis: outcome.reason,
  });

  await regradeAndReprice(job, "granskning");
  sendJson(res, 200, { verdict: outcome.verdict, reason: outcome.reason, result: job.result });
}

interface AddFromPhotoBody {
  dataUrl: string;
  partHint?: string | null;
}

/**
 * The seller photographs damage the walkaround missed. The close-up is appended to the job's own image
 * list as a manual capture, so the new finding carries real evidence and renders like any other — the
 * UI needs no special case for "damage that came from a photo".
 */
async function handleAddFromPhoto(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job || !job.result) return sendJson(res, 404, { error: "Job or result not found" });

  const body = await readJsonBody<AddFromPhotoBody>(req);
  const match = /^data:(image\/\w+);base64,(.+)$/.exec(body.dataUrl ?? "");
  if (!match) return sendJson(res, 400, { error: "Behöver en närbild som data-URL" });
  const [, , base64] = match;

  // Samma dörr som uppladdningen: rätad, skalad och omkodad som JPEG, utan metadata. En närbild tagen med
  // telefonens egen kameraapp bär annars sin vridning i EXIF, och bredd/höjd kunde bli omkastade.
  const normalised = await normaliseImage(Buffer.from(base64, "base64"));
  if (!normalised) return sendJson(res, 400, { error: "Bilden gick inte att läsa" });

  const outcome = await assessAddedPhoto({ mimeType: "image/jpeg", base64: normalised.buffer.toString("base64") }, body.partHint ?? null);
  if (!outcome.isDamage || !outcome.defect) {
    return sendJson(res, 200, { added: false, reason: outcome.reason, result: job.result });
  }

  const dir = jobDir(jobId);
  const filename = `added_${Date.now()}.jpg`;
  const abs = path.join(dir, "originals", filename);
  await writeFile(abs, normalised.buffer);
  const { width, height } = normalised;
  const image: CapturedImage = {
    id: randomUUID(),
    viewLabel: "Närbild",
    source: "manual",
    width,
    height,
    path: filename,
    capturedAt: new Date().toISOString(),
  };
  job.result.images.push(image);

  const index = job.result.images.length - 1;
  // The close-up IS the evidence, framed generously since the seller aimed at the damage.
  const raw = { ...outcome.defect, evidence: [{ image_index: index, mark_kind: "box" as const, x: 0.15, y: 0.15, w: 0.7, h: 0.7 }] };
  const damage = mapRawDefect(raw, job.result.images, `added_${index}`);
  damage.verification = "CONFIRMED";
  damage.verificationReason = outcome.reason;
  damage.sellerAdded = true;
  job.result.damages.push(damage);

  // Ett tillägg har inget "före": modellen sa ingenting om det här. `aiSa` är null med flit — det
  // är skillnaden mellan ett fynd modellen fick fel på och ett den missade helt.
  const { notera: noteraTillagg } = await import("./data/rattelser.js");
  void noteraTillagg({
    jobId,
    omrade: "skick",
    falt: "fynd säljaren fotograferade",
    fyndId: damage.id,
    aiSa: null,
    manniskanSa: `${damage.type} på ${damage.part}`,
    kalla: "saljare",
    notis: outcome.reason,
  });

  await regradeAndReprice(job);
  sendJson(res, 200, { added: true, reason: outcome.reason, damage, result: job.result });
}

interface AddDamageBody {
  type: DamageType;
  part: string;
  semanticLocation?: string;
  severity: Severity;
  impact: Impact;
  description: string;
}

async function handleAddDamage(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job || !job.result) return sendJson(res, 404, { error: "Job or result not found" });

  const body = await readJsonBody<AddDamageBody>(req);
  if (!body.type || !body.part || !body.severity || !body.impact || !body.description) {
    return sendJson(res, 400, { error: "type, part, severity, impact, description are required" });
  }

  const damage: Damage = {
    id: `manual_${randomUUID()}`,
    type: body.type,
    part: body.part,
    semanticLocation: body.semanticLocation ?? "",
    severity: body.severity,
    impact: body.impact,
    description: body.description,
    confidence: 100,
    verification: "CONFIRMED",
    verificationReason: "Tillagd manuellt av säljaren.",
    evidence: [],
    recaptureRequested: false,
    sellerAction: "confirmed",
    sellerAdded: true,
  };

  job.result.damages.push(damage);

  // Samma sak som fotot ovan: modellen missade det här helt, och `aiSa` null säger just det.
  const { notera: noteraManuellt } = await import("./data/rattelser.js");
  void noteraManuellt({
    jobId,
    omrade: "skick",
    falt: "fynd säljaren la till",
    fyndId: damage.id,
    aiSa: null,
    manniskanSa: `${damage.type} på ${damage.part}`,
    kalla: "saljare",
    notis: damage.description,
  });

  await regradeAndReprice(job);
  sendJson(res, 200, job.result);
}

/** Annonstexten för säljarens annonsvy, och om den går att ändra. Se annonsText.ts. */
async function handleGetAdText(jobId: string, res: ServerResponse) {
  const job = await getJob(jobId);
  const { annonstextForSaljaren } = await import("./annonsText.js");
  const svar = job ? await annonstextForSaljaren(job) : null;
  if (!svar) return sendJson(res, 404, { error: "Job or listing not found" });
  sendJson(res, 200, svar);
}

interface ListingEditBody {
  attributes?: Array<{ key?: string; label?: string; value?: string }>;
  description?: string;
  conditionText?: string;
}

/** Så långt ett fält får vara. Generöst — det ska stoppa en klistrad bok, inte en utförlig säljare. */
const MAX_ATTR_LEN = 120;
const MAX_TEXT_LEN = 4000;
const MAX_ATTRS = 40;

const kort = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * Säljaren rättar annonsens uppgifter: måtten och beskrivningen.
 *
 * VARFÖR DEN BEHÖVER FINNAS. Allt på kortet är maskinellt framtaget — måtten ur en sidskörd eller
 * uppskattade för möbeltypen, texten ur en generator. Det blir fel ibland, och den enda som VET är
 * personen som står bredvid möbeln med ett måttband. Utan den här vägen är deras enda alternativ att
 * publicera något de vet är osant, eller att låta bli att sälja.
 *
 * ETT RÄTTAT VÄRDE TAPPAR SIN KÄLLA. Stod det "Bredd 212 cm" med en länk till tillverkarens sida och
 * säljaren skriver 208, är 208 inte längre belagt av den sidan — det är säljarens egen uppgift, och
 * att låta länken stå kvar vore att låna trovärdighet från någon som säger något annat. Samma sak
 * med "uppskattat": ett mått säljaren skrivit in är inte längre en gissning om möbeltypen. Båda
 * märkningarna ersätts därför av `sellerEdited`, som kortet skriver ut som vad det är.
 *
 * INGEN OMPRISSÄTTNING. Måtten går in i prismotorn, så en rättning KAN betyda att möbeln är värd
 * något annat — men priset är säljarens eget val (se prisstegen), och ett pris som ändrar sig för att
 * någon rättade ett djupmått med fyra centimeter är en överraskning, inte en tjänst. Skicket och
 * betyget rörs inte alls: de kommer ur bilderna, inte ur den här texten.
 */
async function handleListingEdit(jobId: string, req: IncomingMessage, res: ServerResponse) {
  const job = await getJob(jobId);
  if (!job) return sendJson(res, 404, { error: "Job or listing not found" });
  const body = await readJsonBody<ListingEditBody>(req);
  if (!(await tillampaAnnonsRattelse(job, body))) return sendJson(res, 404, { error: "Job or listing not found" });
  // Null när besiktningen inte är klar än: måttsteget läser inte svaret, det väntar på nästa poll.
  sendJson(res, 200, job.result ?? null);
}

/**
 * Själva rättelsen, utan HTTP: säljarens egen ruta (handleListingEdit) och säljguiden går samma väg,
 * så att en rättelse via guiden tappar källan, loggas och lär måttminnet precis som en för hand.
 * Falskt när jobbet inte har någon annons att rätta. Sparar jobbet.
 */
async function tillampaAnnonsRattelse(job: ConditionJob, body: ListingEditBody): Promise<boolean> {
  const jobId = job.id;
  /*
   * Samma kedja som klienten läser annonsen ur. Måttsteget visas direkt efter modellvalet, oftast
   * innan besiktningen är klar — då finns annonsen bara i `pendingListing`, och det är där säljaren
   * först ser måtten och ska kunna rätta dem. Pipelinen bär rättelsen vidare när den skriver om
   * annonsen; se `behallSaljarensRattelser` i pipeline/identify.ts.
   */
  const listing = (job.result?.listing ?? job.listing ?? job.pendingListing)?.result;
  if (!listing) return false;

  const { notera: noteraAnnons } = await import("./data/rattelser.js");
  const { noteraMatt } = await import("./mattminne.js");
  /**
   * Modellen måttet gäller. Läses ur jobbet och inte ur annonsens `identity`: det är den modell
   * säljaren VALDE, medan annonsens identitet är vad generatorn skrev om den.
   */
  const identitet = job.identity ?? job.result?.identity ?? null;

  if (Array.isArray(body.attributes)) {
    const tidigare = new Map(listing.attributes.map((a) => [a.key, a]));
    listing.attributes = body.attributes
      .slice(0, MAX_ATTRS)
      .map((a) => {
        const label = kort(a.label, MAX_ATTR_LEN);
        const value = kort(a.value, MAX_ATTR_LEN);
        if (!label || !value) return null;
        const key = kort(a.key, MAX_ATTR_LEN) || label.toLowerCase().replace(/\s+/g, "_");
        const fore = tidigare.get(key);
        // Orörd rad behåller allt den hade — källan är fortfarande sann om värdet inte ändrats.
        if (fore && fore.label === label && fore.value === value) return fore;
        /**
         * Måttet som generatorn hade det, innan säljaren skrev över det.
         *
         * `sellerEdited` på raden säger ATT någon rättat den, men inte FRÅN vad — det värdet finns
         * bara här, i ögonblicket innan det ersätts. En rättelse utan sitt före är ingen etikett.
         */
        void noteraAnnons({
          jobId,
          omrade: "identitet",
          falt: label,
          fyndId: null,
          aiSa: fore?.value ?? null,
          manniskanSa: value,
          kalla: "saljare",
          notis: fore?.estimated ? "värdet var uppskattat" : (fore?.sourceUrl ?? null),
        });
        /**
         * MÅTTMINNET: samma rättelse, buren vidare till nästa möbel av samma modell.
         *
         * Säljaren står bredvid möbeln med ett måttband — det är den enda mätningen i hela kedjan
         * som gjorts på en riktig möbel, och den gällde tidigare bara den här annonsen. Nästa
         * säljare med samma modell fick samma felaktiga mått att rätta en gång till. Minnet sparar
         * bara det som ÄR en mätning, tyst i övrigt, och kan aldrig fälla rättelsen ovan.
         */
        void noteraMatt({ jobId, brand: identitet?.brand ?? null, model: identitet?.model ?? null, attr: { key, label, value } });
        /**
         * Raden behåller vad den ÄR (mått, material, uppgift) när etiketten inte ändrats — annars klassas
         * den på sin nya etikett. En rättad rad får aldrig tappa sin plats i Mått / Material / Övriga.
         */
        const kind = fore && fore.label === label && fore.kind ? { kind: fore.kind, type: fore.type, component: fore.component } : classifyAttribute({ key, label, value });
        return {
          key,
          label,
          value,
          sourceUrl: null,
          estimated: false,
          sellerEdited: true,
          ...(kind.kind ? { kind: kind.kind } : {}),
          ...(kind.type ? { type: kind.type } : {}),
          ...(kind.component ? { component: kind.component } : {}),
        };
      })
      .filter((a): a is NonNullable<typeof a> => a !== null);
  }

  if (typeof body.description === "string") {
    const nytt = kort(body.description, MAX_TEXT_LEN);
    if (nytt !== listing.listing.description) {
      void noteraAnnons({ jobId, omrade: "annons", falt: "beskrivning", fyndId: null, aiSa: listing.listing.description, manniskanSa: nytt, kalla: "saljare", notis: null });
      listing.listing.description = nytt;
      /**
       * En rättelse av samma stycke i rättelselagret (adminens, eller en provkörning) hade annars
       * legat ovanpå och dolt det säljaren nyss skrev — i appen och på marknadsplatserna. Den senaste
       * ändringen gäller.
       */
      const overrides = await import("./butik/overrides.js");
      const id = loopaIdFor(job.id);
      if ((await overrides.hamta(id))?.description) await overrides.taBortFalt(id, ["description"], null);
    }
  }
  if (typeof body.conditionText === "string") {
    const nytt = kort(body.conditionText, MAX_TEXT_LEN);
    if (nytt !== listing.listing.conditionText) {
      void noteraAnnons({ jobId, omrade: "annons", falt: "skicktext", fyndId: null, aiSa: listing.listing.conditionText, manniskanSa: nytt, kalla: "saljare", notis: null });
      listing.listing.conditionText = nytt;
    }
  }

  await persist(job);
  // Ligger annonsen ute ska marknadsplatserna visa samma sak. Se integrations/annonsUppdatering.ts.
  const { schemalaggAnnonsUppdatering } = await import("./integrations/annonsUppdatering.js");
  void schemalaggAnnonsUppdatering(job);
  return true;
}

const server = http.createServer(async (req, res) => {
  setCors(req, res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const segments = url.pathname.split("/").filter(Boolean);

  /**
   * Prisprovet: ett eget gränssnitt för AI-prissättningen (serpapi/pristest.ts). Av som förval, bara från den egna datorn och bara med LOOPA_PRISPROV=1 — modulen
   * svarar 404 annars. Före allt annat med flit: sidan har ingen inloggning, så den ska inte kunna blandas ihop med någon av grindarna nedanför.
   */
  if (url.pathname === "/pristest" || url.pathname === "/pristest/" || url.pathname === "/api/pristest" || url.pathname === "/api/pristest/status") {
    const { handlePristest } = await import("./serpapi/pristest.js");
    if (await handlePristest(url, req, res, sendJson, readJsonBody)) return;
  }

  /**
   * Butiken har EN adress, och det är den i LOOPA_PUBLIC_URL.
   *
   * Butikssidorna nås numera under marknadsdomänen, via en router hos Cloudflare som skickar
   * /butik och /efterlyses hit (se deploy/cloudflare/loopa-router.js). Servern svarar fortfarande
   * på sitt eget värdnamn — tunneln kräver det — och utan raden nedan hade varje sida då legat på
   * två adresser med identiskt innehåll. Google räknar sådant som två sidor och delar värdet
   * mellan dem, vilket är precis tvärtemot varför flytten gjordes.
   *
   * BARA GET. En 301 på en POST är en trasig förfrågan: klienter får byta metod till GET på vägen,
   * och en kassa som förlorar sin kropp mitt i ett köp är värre än en dubblett i ett index.
   *
   * `x-forwarded-host` läses först och det är inte valfritt: routern framför oss anropar servern på
   * dess EGET namn, så utan huvudet ser servern sitt eget värdnamn, omdirigerar dit den redan står
   * och slingan blir oändlig. Huvudet går att förfalska, men det enda en förfalskning åstadkommer
   * är att en omdirigering uteblir.
   */
  if (req.method === "GET") {
    const bett = (req.headers["x-forwarded-host"] as string | undefined) ?? req.headers.host ?? null;
    const dit = flyttadAdress(bett ? bett.split(",")[0].trim() : null, url.pathname, url.search);
    if (dit) {
      res.writeHead(301, { Location: dit });
      return res.end();
    }
  }

  // Public API. Its own namespace so the local UI keeps working through /api without a key.
  if (segments[0] === "v1" && segments[1] === "condition") {
    try {
      if (segments.length === 2 && req.method === "POST") return await handleApiCreate(req, res);
      if (segments.length === 3 && req.method === "GET") return await handleApiGet(segments[2], req, res);
      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal error" });
    }
  }

  try {
    // Godkännandet av ett Blocket-svarsförslag från mejlet (integrations/blocket/svarGodkann.ts).
    if (segments[0] === "blocket-svar" && (await hanteraBlocketSvar(req, res, url))) return;
    // Säljarens svar på "finns möbeln kvar?" (saljarFraga.ts). Signaturen i länken är behörigheten.
    if (segments[0] === "saljar-svar" && (await hanteraSaljarSvar(req, res, url))) return;
    if (segments[0] === "facebook-svar" && (await hanteraFacebookSvar(req, res, url))) return;

    if (segments[0] === "health") {
      return sendJson(res, 200, { ok: true, service: "condition-grading-server" });
    }

    if (segments[0] === "api") {
      /**
       * Den publika annonsen, före grinden.
       *
       * Kortet ÄR publikt: Tradera-annonsen bär ett Loopa-ID, och den som läser annonsen har inget
       * konto hos oss. Vägen är läsande, tar inget jobb-id och lämnar aldrig ut ägaren eller
       * säljarens egna bildrutor — se publicCard.ts för vad som följer med.
       */
      if (segments[1] === "cards" && segments.length === 3 && req.method === "GET") {
        raknaVisning("kort_visning", segments[2], req);
        return await handleGetPublicCard(segments[2], res);
      }

      /**
       * Mätningen, utanför grinden.
       *
       * MÅSTE vara det: den som tittar på en möbel är oftast inte inloggad, och det är just den
       * besökaren mätningen finns för. Vägen tar bara vitlistade händelsenamn och vitlistade
       * egenskaper (analys/store.ts) — en öppen skrivväg utan den listan är en gratis disk för vem
       * som helst på internet.
       *
       * Svarar 204 och aldrig något annat. `sendBeacon` i webbläsaren läser inte svaret, och ett
       * felmeddelande hit hade bara varit ett svar ingen läser — men som berättar för den som
       * provar vad som räknas.
       */
      if (segments[1] === "analys" && segments.length === 2 && req.method === "POST") {
        return await handleAnalys(req, res);
      }
      /**
       * Säljflödets mätning, utanför grinden av samma skäl som mätningen ovan. Se
       * handleFlodesHandelse och data/flode.ts.
       */
      if (segments[1] === "data" && segments[2] === "flode" && segments.length === 3 && req.method === "POST") {
        return await handleFlodesHandelse(req, res);
      }
      /** Besöksmätningen, utanför grinden av samma skäl. Se handleBesoksHandelse och data/besok.ts. */
      if (segments[1] === "data" && segments[2] === "besok" && segments.length === 3 && req.method === "POST") {
        return await handleBesoksHandelse(req, res);
      }
      /**
       * Startsidans chatt, utanför grinden. Se handleSaljChat för varför den får ligga där.
       */
      if (segments[1] === "salj" && segments.length === 3 && segments[2] === "chat" && req.method === "POST") {
        return await handleSaljChat(req, res);
      }
      /** Säljguiden, utanför grinden av samma skäl. Se handleSaljGuide. */
      if (segments[1] === "salj" && segments.length === 3 && segments[2] === "guide" && req.method === "POST") {
        return await handleSaljGuide(req, res);
      }
      if (segments[1] === "salj" && segments.length === 4 && segments[2] === "guide" && segments[3] === "angra" && req.method === "POST") {
        return await handleSaljGuideAngra(req, res);
      }
      /** Vem som bjöd in, för landningssidan — utanför grinden. Se referral/routes.ts, inbjudareFor. */
      if (segments[1] === "salj" && segments[2] === "inbjudan" && segments[3] === "fran" && segments.length === 5 && req.method === "GET") {
        const { inbjudareFor } = await import("./referral/routes.js");
        const svar = await inbjudareFor(decodeURIComponent(segments[4]));
        return svar ? sendJson(res, 200, svar) : sendJson(res, 404, { error: "Okänd inbjudan." });
      }
      /** Modellväljarens miniatyrer, utanför grinden. Se handleKandidatbild. */
      if (segments[1] === "kandidatbild" && segments.length === 3 && req.method === "GET") {
        return await handleKandidatbild(segments[2], res);
      }
      /**
       * SerpApi-flödet: omslagsbilden på en kortlivad, ogissningsbar adress, utanför grinden. SerpApi har inget konto hos oss och hämtar bilden själv (`image_url`). Se serpapi/session.ts.
       */
      if (segments[1] === "serpapi" && segments[2] === "img" && segments.length === 4 && (req.method === "GET" || req.method === "HEAD")) {
        const { handleSerpApiImage } = await import("./serpapi/routes.js");
        return handleSerpApiImage(segments[3], req, res);
      }
      if (segments[1] === "cards" && segments.length === 4 && segments[3] === "chat" && req.method === "POST") {
        return await handleCardChat(segments[2], req, res);
      }
      if (segments[1] === "cards" && segments.length === 4 && segments[3] === "cover" && req.method === "GET") {
        return await handleGetPublicCover(segments[2], res);
      }
      if (segments[1] === "cards" && segments.length === 5 && segments[3] === "bild" && req.method === "GET") {
        return await handleGetPublicGalleryImage(segments[2], segments[4], res);
      }
      if (segments[1] === "cards" && segments.length === 5 && segments[3] === "skada" && req.method === "GET") {
        return await handleGetPublicDamageImage(segments[2], segments[4], res);
      }

      /**
       * Butiken, före grinden och med flit.
       *
       * Rutnätet, kategorierna och produktsidorna ÄR den publika ingången: de ska gå att nå av en
       * sökmotor och av någon som aldrig hört talas om oss. Allt som kräver ett konto — reservation,
       * kassa, bevakningar — ligger kvar innanför grinden och prövar inloggningen för sig.
       */
      if (segments[1] === "butik") {
        /**
         * Avregistreringen från statistikbrevet, före grinden: länken i mejlet ska fungera utan
         * inloggning. Beviset är signaturen i länken — se statistikBrevAvregistrering.ts.
         */
        if (segments[2] === "statistikbrev") {
          const { hanteraAvregistrering } = await import("./statistikBrevAvregistrering.js");
          if (await hanteraAvregistrering(req, res, url)) return;
          // Prisförslagets godkänn/neka-knappar. Beviset är signaturen — se statistikBrevPris.ts.
          const { hanteraPrisforslag } = await import("./statistikBrevPris.js");
          if (await hanteraPrisforslag(req, res, url)) return;
        }
        // Läsande vägar: rutnätet, produktsidan, kategorierna, leveransbeskedet.
        if (await handleButikRequest(segments.slice(2), req, res, url)) return;
        /**
         * Stripes webhook, också utanför grinden.
         *
         * Stripe har inget konto hos oss och kan inte logga in. Den bevisar sig i stället med en
         * signatur över den råa kroppen, vilket är ett starkare bevis än en inloggning: bara den som
         * har vår webhook-hemlighet kan skriva den. Se parseWebhook.
         */
        if (segments[2] === "webhook") {
          if (await handleButikWrite(segments.slice(2), req, res, null)) return;
        }
        // Fraktlänken i SMS:et till Tradera-köparen. Hemligheten i adressen är behörigheten — se
        // handleButikFrakt i butik/routes.ts.
        if (segments[2] === "frakt") {
          const { handleButikFrakt } = await import("./butik/routes.js");
          if (await handleButikFrakt(segments.slice(2), req, res)) return;
        }
        // AI-tolkningen av en sökning: publik av samma skäl som rutnätet — att söka efter en soffa
        // ska inte kräva ett konto.
        if (segments[2] === "tolka") {
          if (await handleButikWrite(segments.slice(2), req, res, null)) return;
        }
      }

      /**
       * Adressförslagen i registreringen, före grinden: den som fyller i adressen har inget konto än.
       * Nyckeln och taket ligger på servern — se adress.ts.
       */
      if (segments[1] === "adress") {
        if (await handleAdress(segments.slice(2), req, res)) return;
      }

      /**
       * Glömt lösenord, före grinden: den som glömt sitt lösenord kan inte logga in. Mejlet skickas
       * härifrån och inte av Supabase — se losenord.ts för varför.
       */
      if (segments[1] === "losenord") {
        const { handleLosenord } = await import("./losenord.js");
        if (await handleLosenord(segments.slice(2), req, res, () => readJsonBody(req, 4 * 1024))) return;
      }

      /**
       * Trygg affär, den publika halvan.
       *
       * `tolka` bedömer en annons utan att skapa något — köparen ska få se vad vi kan säga innan de
       * skapar konto. `inbjudan/:token` är säljarens vy, där token ÄR åtkomsten: en säljare som fått
       * en länk i Blockets chatt ska kunna läsa erbjudandet utan att registrera sig först.
       */
      if (segments[1] === "affar") {
        if (await handleAffarPublic(segments.slice(2), req, res)) return;
        // Allt annat under /api/affar faller igenom till grinden nedan.
        // Allt annat under /api/butik faller igenom till grinden nedan.
      }

      /**
       * Efterlysningens publika halva: tolka en mening, se ett direktsvep, läsa bevisremsan.
       *
       * Utanför grinden med flit. Köparen ska se att vi hittar saker INNAN de bestämt sig om oss —
       * att kräva ett konto för att få veta om tjänsten fungerar är att be om betalning före
       * leverans. Att SPARA kräver däremot konto: en bevakning åt någon vi inte kan nå är ett löfte
       * vi inte kan hålla.
       */
      if (segments[1] === "efterlysning") {
        if (await handleEfterlysningPublic(segments.slice(2), req, res)) return;
      }

      /**
       * Köpsökningen ("Hitta"): beskriv vad du vill ha, vi söker över alla marknadsplatser. Publik av samma skäl
       * som efterlysningen; skydden mot missbruk (tak per besökare, samtidiga sökningar, AI-budget) ligger i hitta/routes.ts.
       */
      if (segments[1] === "hitta") {
        if (await handleHitta(segments.slice(2), req, res)) return;
      }

      /**
       * EN grind framför hela /api.
       *
       * Tidigare krävde ingen av de här vägarna något alls — nyckeln skyddade bara /v1/condition.
       * På 127.0.0.1 var det försvarbart; på en publik adress betyder det att vem som helst kan
       * starta besiktningar på din Gemini-kvot och läsa vilket jobb som helst vars id de får tag i.
       *
       * Kontrollen sitter här och inte i varje hanterare med flit: fjorton vägar som var och en
       * måste komma ihåg att fråga är fjorton tillfällen att glömma.
       */
      /**
       * En gästtoken åt den som börjar sälja utan konto. Utanför grinden: det är vägen IN genom den.
       * Se `guestFromRequest` i identity.ts.
       */
      if (segments[1] === "guest" && segments.length === 2 && req.method === "POST") {
        return sendJson(res, 200, { token: issueGuestToken() });
      }

      let identity: Identity | null;
      try {
        identity = await identityFromRequest(req);
      } catch (err) {
        // Supabase gick inte att fråga. 503, inte 401: klienten städar bort sessionen på 401, och den är här inte ogiltig. Loggen bär orsaken, aldrig token.
        if (!(err instanceof AuthUnavailableError)) throw err;
        console.warn(`[auth] verifieringen otillgänglig (${err.reason}) — ${req.method} ${url.pathname}`);
        return sendJson(res, 503, { error: "Inloggningen kunde inte kontrolleras just nu. Försök igen om en stund." });
      }
      if (!identity) return sendJson(res, 401, { error: "Inloggning krävs." });

      if (segments[1] === "session" && segments.length === 2 && req.method === "POST") {
        return handleCreateSession(req, res, identity);
      }

      if (segments[1] === "guest" && segments[2] === "claim" && segments.length === 3 && req.method === "POST") {
        return await handleClaimGuest(req, res, identity);
      }

      /**
       * Gästen når bara säljflödet fram till annonsen: sitt eget jobb, prisförslaget och SerpApi-flödet
       * (identifieringen, måtten och kortens bilder ska vara desamma för alla säljare; sökningarna
       * begränsas av taken i serpapi/session.ts, främst dygnstaket). Allt som lägger ut något —
       * Tradera, butiken, affärer, inbjudningar — kräver att kontot finns först.
       */
      if (identity.kind === "guest") {
        const iFlodet =
          (segments[1] === "jobs" && (segments[3] !== "tradera" || req.method === "GET")) ||
          (segments[1] === "price" && segments.length === 2) ||
          // SerpApi-flödet är öppet för gäster (serpApiForGuests svarar alltid ja): alla ska ha samma, riktiga flöde. Kostnaden hålls nere av dygnstaket (SERPAPI_DAILY_CAP).
          (segments[1] === "serpapi" && (await import("./serpapi/session.js")).serpApiForGuests());
        if (!iFlodet) {
          return sendJson(res, 401, { error: "Inloggning krävs." });
        }
      }

      /**
       * Butikens kontobundna vägar: kassan, ordern, returen.
       *
       * Innanför grinden med flit — en order ska ha en ägare, och en retur ska gå att knyta till
       * den som köpte. Bläddrandet ligger kvar utanför; se ovan.
       */
      if (segments[1] === "butik") {
        const who = { userId: identity.id, email: identity.email };
        if (await handleButikOrderRead(segments.slice(2), req, res, who)) return;
        if (await handleButikWrite(segments.slice(2), req, res, who)) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      /**
       * Affärsrummet. Bara köparen och säljaren, och rollen prövas per affär inne i hanteraren —
       * inte här: vem som är vem beror på affären, inte på anropet.
       */
      if (segments[1] === "affar") {
        if (await handleAffar(segments.slice(2), req, res, { userId: identity.id, email: identity.email })) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      /** Massproductions-credits: summan och en post per möbel. Se massproductions.ts. */
      if (segments[1] === "salj" && segments[2] === "credits" && segments.length === 3 && req.method === "GET") {
        const { minaCredits } = await import("./massproductions.js");
        return sendJson(res, 200, await minaCredits(identity.id));
      }

      /** Affiliate-länken: koden, vad den gett, anspråket efter registreringen. Se affiliate/routes.ts. */
      if (segments[1] === "salj" && segments[2] === "affiliate") {
        const { handleAffiliate } = await import("./affiliate/routes.js");
        if (await handleAffiliate(segments.slice(2), req, res, sendJson, (r) => readJsonBody(r, 4 * 1024))) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      /** Inbjudningarna: koden, krediterna, anspråket efter registreringen. Se referral/routes.ts. */
      if (segments[1] === "salj" && segments[2] === "inbjudan") {
        const { handleInbjudan } = await import("./referral/routes.js");
        if (await handleInbjudan(segments.slice(2), req, res, sendJson, (r) => readJsonBody(r, 4 * 1024))) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      /** Efterlysningens kontobundna halva: spara, lista, ändra, pausa, förnya. */
      if (segments[1] === "efterlysning") {
        if (await handleEfterlysning(segments.slice(2), req, res, { userId: identity.id, email: identity.email })) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      /**
       * Säljarens omdöme om processen, skickat från kvittot.
       *
       * Innanför grinden: raden ska ha en avsändare. Ett anonymt omdöme går inte att följa upp, och
       * en öppen väg som tar emot fritext är en skrivbar disk för vem som helst på internet.
       *
       * Ett fel här får ALDRIG synas som ett fel i flödet — se feedback.ts och rutan i klienten.
       * Säljaren har redan lämnat över möbeln; att möta deras omdöme med en röd ruta är att göra det
       * sista de minns av oss till ett haveri i något som inte ens var deras ärende.
       */
      if (segments[1] === "feedback" && segments.length === 2 && req.method === "POST") {
        const { sparaFeedback, FeedbackFel } = await import("./feedback.js");
        try {
          const body = await readJsonBody<{ jobId?: string; betyg?: number | null; text?: string }>(req, 32 * 1024);
          await sparaFeedback({
            jobId: body.jobId ?? null,
            betyg: body.betyg ?? null,
            text: body.text ?? null,
            userId: identity.id,
            epost: identity.email,
          });
          return sendJson(res, 200, { sparat: true });
        } catch (err) {
          if (err instanceof FeedbackFel) return sendJson(res, 400, { error: err.message });
          console.error("[feedback]", err);
          return sendJson(res, 500, { error: "Omdömet kunde inte sparas." });
        }
      }

      /**
       * Adminpanelen. Ligger bakom samma inloggning som allt annat under /api, med rollen prövad en
       * gång här — och svarar 404 för alla andra, av samma skäl som ägarskapet nedan gör det.
       */
      if (segments[1] === "admin") {
        if (!identity.isAdmin) return sendJson(res, 404, { error: "Not found" });
        /**
         * Utskicket: mottagarlistan, körningen och dess läge. Se utskick.ts.
         *
         * Kroppen läses med ett eget tak — ett brev är text, inte bilder, och 256 kB räcker för det
         * längsta någon skriver för hand.
         */
        if (segments[2] === "utskick") {
          const { handleUtskick } = await import("./utskick.js");
          if (await handleUtskick(segments.slice(3), req, res, () => readJsonBody(req, 256 * 1024))) return;
        }
        if (segments[2] === "users" && segments.length === 3 && req.method === "GET") {
          return await handleAdminUsers(req, res);
        }
        if (segments[2] === "users" && segments.length === 5 && segments[4] === "jobs" && req.method === "GET") {
          return await handleAdminUserJobs(segments[3], res);
        }

        /**
         * ETT konto, allt vi vet om det — adressen, inloggningarna, siffrorna.
         *
         * Egen väg och inte ett filter på `users`: listan sidas igenom med tak och bär inte adressen,
         * och den här sidan öppnas från en annons där ägaren står med sitt id. Se kontoDetalj.
         */
        if (segments[2] === "users" && segments.length === 4 && req.method === "GET") {
          const konto = await kontoDetalj(segments[3]);
          if (!konto) return sendJson(res, 404, { error: "Kontot finns inte." });
          return sendJson(res, 200, konto);
        }
        /**
         * Radera användare & innehåll. Underlaget först — vad som försvinner och vad som stoppar —
         * och sedan raderingen, som räknar om underlaget själv och kräver kontots e-postadress i
         * kroppen. POST och inte DELETE: kroppen bär bekräftelsen, och den ska inte stå i en adress.
         * Se raderaKonto.ts.
         */
        if (segments[2] === "users" && segments.length === 5 && segments[4] === "radering" && req.method === "GET") {
          const { underlag } = await import("./raderaKonto.js");
          const svar = await underlag(segments[3], identity.id);
          if (!svar) return sendJson(res, 404, { error: "Kontot finns inte." });
          return sendJson(res, 200, svar);
        }
        if (segments[2] === "users" && segments.length === 5 && segments[4] === "radera" && req.method === "POST") {
          const { raderaKonto, RaderingsFel } = await import("./raderaKonto.js");
          try {
            const body = await readJsonBody<{ bekraftelse?: unknown }>(req, 4 * 1024);
            return sendJson(res, 200, await raderaKonto(segments[3], body.bekraftelse, identity.id));
          } catch (err) {
            if (err instanceof RaderingsFel) return sendJson(res, err.status, { error: err.message, hinder: err.hinder });
            console.error("[radering]", err);
            return sendJson(res, 500, {
              error: "Raderingen stannade halvvägs. Det som hann raderas är borta — tryck igen för att radera resten.",
            });
          }
        }

        /**
         * Facebook-distributionen: sessionen, grupperna, köerna, operatörsprofilen.
         *
         * EGEN FLIK I SAMMA PANEL — inte en andra adminapp. Läsningarna går mot Facebook-lagret
         * (server/data/facebook), aldrig mot Facebook själv; körningarna startas i bakgrunden och
         * svarar direkt. Se integrations/facebook/admin.ts.
         */
        if (segments[2] === "facebook") {
          const fb = await import("./integrations/facebook/admin.js");
          try {
            if (segments.length === 3 && req.method === "GET") return sendJson(res, 200, await fb.facebookOverview());
            if (segments[3] === "grupper" && segments.length === 4 && req.method === "GET") {
              const q = url.searchParams;
              const enabled = q.get("enabled");
              return sendJson(res, 200, {
                grupper: await fb.listGroups({
                  membership: (q.get("membership") as never) || null,
                  ads: (q.get("ads") as never) || null,
                  enabled: enabled === "1" ? true : enabled === "0" ? false : null,
                  q: q.get("q"),
                }),
              });
            }
            if (segments[3] === "grupper" && segments.length === 5 && req.method === "GET") {
              const detalj = await fb.groupDetail(decodeURIComponent(segments[4]));
              if (!detalj) return sendJson(res, 404, { error: "Gruppen finns inte." });
              return sendJson(res, 200, detalj);
            }
            if (segments[3] === "grupper" && segments.length === 5 && req.method === "PATCH") {
              const patch = await readJsonBody<Parameters<typeof fb.patchGroup>[1]>(req, 16 * 1024);
              return sendJson(res, 200, { grupp: await fb.patchGroup(decodeURIComponent(segments[4]), patch, identity.id) });
            }
            if (segments[3] === "publiceringar" && segments.length === 4 && req.method === "GET") {
              return sendJson(res, 200, await fb.listPublications());
            }
            if (segments[3] === "publiceringar" && segments[4] === "retry" && req.method === "POST") {
              const body = await readJsonBody<{ kind?: "marketplace" | "group"; listingId?: string; groupId?: string | null; confirmedNoDuplicate?: boolean }>(req, 8 * 1024);
              if (!body.kind || !body.listingId) return sendJson(res, 400, { error: "kind och listingId krävs." });
              await fb.retryPublication(body.kind, body.listingId, body.groupId ?? null, { confirmedNoDuplicate: body.confirmedNoDuplicate === true });
              return sendJson(res, 200, { ok: true });
            }
            if (segments[3] === "annons" && segments.length === 5 && req.method === "GET") {
              return sendJson(res, 200, await fb.listingChannelStatus(decodeURIComponent(segments[4])));
            }
            if (segments[3] === "annons" && segments.length === 6 && segments[5] === "koa" && req.method === "POST") {
              const { jobByLoopaId } = await import("./publicCard.js");
              const { enqueueForListing } = await import("./integrations/facebook/queue.js");
              const job = await jobByLoopaId(decodeURIComponent(segments[4]));
              if (!job) return sendJson(res, 404, { error: "Annonsen finns inte." });
              return sendJson(res, 200, await enqueueForListing(loopaIdFor(job.id), job.id));
            }
            if (segments[3] === "installningar" && segments.length === 4 && req.method === "PATCH") {
              const patch = await readJsonBody<Parameters<typeof fb.patchSettings>[0]>(req, 32 * 1024);
              return sendJson(res, 200, { installningar: await fb.patchSettings(patch, identity.id) });
            }
            if (segments[3] === "kor" && segments.length === 4 && req.method === "POST") {
              const body = await readJsonBody<{ kind?: import("./integrations/facebook/admin.js").RunKind; groupIds?: string[]; max?: number }>(req, 16 * 1024);
              if (!body.kind) return sendJson(res, 400, { error: "kind krävs." });
              return sendJson(res, 200, await fb.startRun(body.kind, { groupIds: body.groupIds, max: body.max }));
            }
            if (segments[3] === "atgarder" && segments.length === 6 && segments[5] === "klar" && req.method === "POST") {
              return sendJson(res, 200, { atgard: await fb.resolveAction(segments[4], identity.id) });
            }
          } catch (err) {
            if (err instanceof fb.FacebookAdminError) return sendJson(res, 400, { error: err.message });
            if (err instanceof Error && err.name === "MembershipTransitionError") return sendJson(res, 409, { error: err.message });
            throw err;
          }
          return sendJson(res, 404, { error: "Not found" });
        }

        /**
         * Annonspanelen: allt vi fått in, med läge, priser, tider och mätning.
         *
         * EN RAD PER JOBB och inte per butiksvara — se adminAnnonser.ts. Listan är det enda stället i
         * produkten där ett jobb som aldrig blev en annons syns för en människa.
         */
        if (segments[2] === "annonser" && segments.length === 3 && req.method === "GET") {
          const { listaAnnonser } = await import("./adminAnnonser.js");
          return sendJson(res, 200, await listaAnnonser());
        }
        if (segments[2] === "annonser" && segments.length === 4 && req.method === "GET") {
          const { annonsDetalj } = await import("./adminAnnonser.js");
          const detalj = await annonsDetalj(segments[3]);
          if (!detalj) return sendJson(res, 404, { error: "Annonsen finns inte." });
          return sendJson(res, 200, detalj);
        }
        /**
         * Ändringen. PATCH och inte PUT: kroppen är en delmängd, och ett fält som inte nämns ska
         * lämnas i fred — skillnaden mellan "rör inte" och "sätt till tomt" är hela överstyrningen.
         */
        /**
         * Annonsgranskaren, startad för hand. Kör i bakgrunden — en granskning tar en halv minut eller
         * mer — och svaret är läget just nu. Panelen läser resultatet ur annonsens detalj.
         */
        if (segments[2] === "annonser" && segments.length === 5 && segments[4] === "granska" && req.method === "POST") {
          const { annonsDetalj } = await import("./adminAnnonser.js");
          const detalj = await annonsDetalj(segments[3]);
          if (!detalj) return sendJson(res, 404, { error: "Annonsen finns inte." });
          const { granskaAnnons, granskningPagar } = await import("./granskning/agent.js");
          if (!granskningPagar(detalj.id)) void granskaAnnons(detalj.id, identity.id);
          return sendJson(res, 202, { status: "pagar" });
        }
        /**
         * Provkörning av redigeringsrobotarna: ett ord i beskrivningen byts mot en synonym och förs ut
         * till Blocket och Facebook, eller tillbaka med `riktning: "angra"`. Robotarna kör i bakgrunden;
         * panelen läser utfallet ur annonsens detalj. Se integrations/provRedigering.ts.
         */
        if (segments[2] === "annonser" && segments.length === 5 && segments[4] === "provredigering" && req.method === "POST") {
          const { jobbFor } = await import("./adminAnnonser.js");
          const job = await jobbFor(segments[3]);
          if (!job) return sendJson(res, 404, { error: "Annonsen finns inte." });
          const body = await readJsonBody<{ riktning?: unknown }>(req, 1024);
          const { startaProv, ProvFel } = await import("./integrations/provRedigering.js");
          try {
            return sendJson(res, 202, await startaProv(job, body.riktning === "angra" ? "angra" : "andra", identity.id));
          } catch (err) {
            if (err instanceof ProvFel) return sendJson(res, 409, { error: err.message });
            throw err;
          }
        }
        if (segments[2] === "annonser" && segments.length === 4 && req.method === "PATCH") {
          const { andraAnnons, AndringsFel } = await import("./adminAnnonser.js");
          try {
            const patch = await readJsonBody<Parameters<typeof andraAnnons>[1]>(req, 256 * 1024);
            return sendJson(res, 200, await andraAnnons(segments[3], patch, identity.id));
          } catch (err) {
            if (err instanceof AndringsFel) return sendJson(res, 400, { error: err.message });
            throw err;
          }
        }
        /**
         * Orderpanelen: alla köp, med arbetslistan överst.
         *
         * EGEN FLIK OCH INTE EN KOLUMN i annonslistan. En annons och en order är två olika saker med
         * två olika livslängder — möbeln finns i ett exemplar för alltid, köpet kan bli fler än ett
         * om något går åter — och frågan "vad ska köras hem i veckan" ställs aldrig samtidigt som
         * "vad har vi fått in".
         */
        if (segments[2] === "ordrar" && segments.length === 3 && req.method === "GET") {
          const { listaOrdrar } = await import("./adminOrdrar.js");
          return sendJson(res, 200, await listaOrdrar());
        }
        if (segments[2] === "ordrar" && segments.length === 4 && req.method === "GET") {
          const { orderDetalj } = await import("./adminOrdrar.js");
          const detalj = await orderDetalj(segments[3]);
          if (!detalj) return sendJson(res, 404, { error: "Ordern finns inte." });
          return sendJson(res, 200, detalj);
        }
        if (segments[2] === "ordrar" && segments.length === 4 && req.method === "PATCH") {
          const { andraOrder, OrderFel } = await import("./adminOrdrar.js");
          try {
            const atgard = await readJsonBody<Parameters<typeof andraOrder>[1]>(req, 32 * 1024);
            const detalj = await andraOrder(segments[3], atgard, identity.id);
            if (!detalj) return sendJson(res, 404, { error: "Ordern finns inte." });
            return sendJson(res, 200, detalj);
          } catch (err) {
            if (err instanceof OrderFel) return sendJson(res, 400, { error: err.message });
            if (err instanceof Error && err.name === "CheckoutError") return sendJson(res, 409, { error: err.message });
            throw err;
          }
        }
        /**
         * Utbetalningarna: sålda möbler, vad säljaren ska ha, och trycket som säger att det är gjort.
         *
         * Pengarna går för hand (Swish/bank). Trycket fryser beloppen och är det som räknas som
         * "utbetald" — se butik/utbetalning.ts, och referral/regler.ts för vad det utlöser.
         */
        /** Affiliate-provisionerna och den manuella utbetalningen. Se affiliate/routes.ts. */
        if (segments[2] === "affiliate") {
          const { handleAdminAffiliate } = await import("./affiliate/routes.js");
          if (await handleAdminAffiliate(segments.slice(2), req, res, sendJson, (r) => readJsonBody(r, 64 * 1024), identity.id)) return;
          return sendJson(res, 404, { error: "Not found" });
        }
        if (segments[2] === "utbetalningar" && segments.length === 3 && req.method === "GET") {
          const { listaUtbetalningar } = await import("./butik/utbetalning.js");
          return sendJson(res, 200, { rader: await listaUtbetalningar() });
        }
        if (segments[2] === "utbetalningar" && segments.length === 4 && req.method === "POST") {
          const { markeraUtbetald, UtbetalningFel } = await import("./butik/utbetalning.js");
          try {
            const body = await readJsonBody<{ mobelprisSek?: number | null }>(req, 4 * 1024);
            return sendJson(res, 200, await markeraUtbetald(decodeURIComponent(segments[3]), body, identity.id));
          } catch (err) {
            if (err instanceof UtbetalningFel) return sendJson(res, 409, { error: err.message });
            throw err;
          }
        }
        /**
         * Efterlysningarna: vad folk letar efter, och knappen som hör av sig.
         *
         * EGEN FLIK och inte en kolumn i annonslistan. Annonserna svarar på "vad har vi", den här på
         * "vad vill någon ha" — och de två frågorna ställs aldrig samtidigt. Matchningen sker för
         * hand tills vidare; se efterlysning/admin.ts för varför det är ett beslut och inte en lucka.
         */
        if (segments[2] === "efterlysningar" && segments.length === 3 && req.method === "GET") {
          const { listaEfterlysningar } = await import("./efterlysning/admin.js");
          return sendJson(res, 200, await listaEfterlysningar());
        }
        if (segments[2] === "efterlysningar" && segments.length === 5 && segments[4] === "kandidater" && req.method === "GET") {
          const { kandidater } = await import("./efterlysning/admin.js");
          const svar = await kandidater(segments[3]);
          if (!svar) return sendJson(res, 404, { error: "Efterlysningen finns inte." });
          return sendJson(res, 200, svar);
        }
        /**
         * Brevet. POST och inte PATCH: det som händer är inte att en rad ändras utan att ett brev
         * lämnar huset, och det går inte att ta tillbaka.
         */
        if (segments[2] === "efterlysningar" && segments.length === 5 && segments[4] === "tips" && req.method === "POST") {
          const { skickaTips, TipsFel } = await import("./efterlysning/admin.js");
          try {
            const kropp = await readJsonBody<{ produkt?: string; halsning?: string }>(req, 32 * 1024);
            if (!kropp.produkt) return sendJson(res, 400, { error: "Välj en möbel att skicka." });
            return sendJson(res, 200, await skickaTips(segments[3], kropp.produkt, kropp.halsning));
          } catch (err) {
            if (err instanceof TipsFel) return sendJson(res, 400, { error: err.message });
            throw err;
          }
        }

        /**
         * Tradera-posten: det Gmail-bevakaren sett — sålda varor, frågor, bud — och vad den gjorde.
         *
         * `hamta` kör en läsning NU i stället för att vänta på halvtimmestimern; svaret är samma
         * räkning som loggen får. Kryssrutan är panelens egen: mejlet i Gmail rörs aldrig.
         */
        /**
         * Robotarnas dagliga hälsokontroll (robotHalsa.ts). GET läser senaste rapporten och historiken;
         * `kor` startar en kontroll NU och svarar när den är klar — den tar några minuter, för den
         * öppnar Blocket och Facebook i en webbläsare var.
         */
        if (segments[2] === "robothalsa" && segments.length === 3 && req.method === "GET") {
          const { lasRobotHalsa, korPagar } = await import("./robotHalsa.js");
          return sendJson(res, 200, { ...lasRobotHalsa(), pagar: korPagar() });
        }
        if (segments[2] === "robothalsa" && segments[3] === "kor" && segments.length === 4 && req.method === "POST") {
          const { korOchRapportera, lasRobotHalsa } = await import("./robotHalsa.js");
          await korOchRapportera({ mejla: false });
          return sendJson(res, 200, { ...lasRobotHalsa(), pagar: false });
        }
        if (segments[2] === "tradera-post" && segments.length === 3 && req.method === "GET") {
          const { listTraderaPost } = await import("./integrations/tradera/mailwatch.js");
          return sendJson(res, 200, await listTraderaPost());
        }
        if (segments[2] === "tradera-post" && segments[3] === "hamta" && segments.length === 4 && req.method === "POST") {
          const { pollTraderaMail, listTraderaPost } = await import("./integrations/tradera/mailwatch.js");
          const resultat = await pollTraderaMail();
          return sendJson(res, resultat.error ? 502 : 200, { resultat, ...(await listTraderaPost()) });
        }
        if (segments[2] === "tradera-post" && segments.length === 4 && req.method === "PATCH") {
          const { markTraderaPostHandled } = await import("./integrations/tradera/mailwatch.js");
          const body = await readJsonBody<{ hanterad?: boolean }>(req, 4 * 1024);
          const post = await markTraderaPostHandled(segments[3], body.hanterad !== false);
          if (!post) return sendJson(res, 404, { error: "Posten finns inte." });
          return sendJson(res, 200, post);
        }
        /**
         * Datafliken: en rad per möbel med allt vi vet om den, och med AI:ns ord skilda från
         * människans rättelser.
         *
         * EGEN VY OCH INTE FLER KOLUMNER i annonslistan. De två svarar på olika frågor — annonsen på
         * "vad hände med möbeln", den här på "hade modellen rätt" — och den som läser den ena ställer
         * aldrig den andra samtidigt. Se data/dataset.ts för de sju källorna som slås ihop.
         *
         * CSV:n är en rad per möbel, för kalkylbladet. Den som ska träna läser JSON:en, där varje
         * fynd bär sitt före och efter.
         */
        if (segments[2] === "data" && segments.length === 3 && req.method === "GET") {
          const { bygg, tillCsv } = await import("./data/dataset.js");
          const svar = await bygg();
          if (url.searchParams.get("format") === "csv") {
            res.writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="loopa-data.csv"',
            });
            return res.end(tillCsv(svar.objekt));
          }
          return sendJson(res, 200, svar);
        }
        /**
         * Trafiken: varifrån besökarna kommer, vad de gör, och vilka av dem som blev konton.
         *
         * Egen väg och inte ett fält i datasetet: den svarar på intaget, inte på möblerna, och den
         * tar en period. Kontona hämtas med adminens egen token, som användarlistan gör, så att nya
         * registreringar kan få sin källa. Se data/besok.ts.
         */
        /**
         * Översikten: hur det går för Loopa, med användarna först — nya konton, aktiva, vilka som
         * blir säljare, varifrån de kom och vad affären gav. Se data/oversikt.ts.
         *
         * Hämtar ur sex källor och lagrar ingenting. Kontona hämtas med adminens egen token, som
         * användarlistan gör.
         */
        /**
         * Resorna: hur säljarna rör sig genom uppladdningen — kartan, var de fastnar, och en resa i
         * taget. Se data/resor.ts. Adminernas egna försök räknas inte; kontona hämtas för att veta
         * vilka de är.
         */
        if (segments[2] === "resor" && segments.length === 3 && req.method === "GET") {
          const { resor } = await import("./data/resor.js");
          const { allaSessioner } = await import("./data/flode.js");
          const dagar = Math.min(365, Math.max(1, Number(url.searchParams.get("dagar")) || 30));
          const { renaBesok, renaSessioner } = await import("./data/intern.js");
          const [sessioner, konton] = await Promise.all([
            renaSessioner(),
            listAccounts(bearerToken(req)).then((r) => r.users).catch(() => []),
          ]);
          return sendJson(res, 200, resor(sessioner, dagar, new Set(konton.filter((k) => k.isAdmin || k.isIntern).map((k) => k.id))));
        }
        if (segments[2] === "resor" && segments.length === 4 && req.method === "GET") {
          const { resaFor } = await import("./data/resor.js");
          const { allaSessioner } = await import("./data/flode.js");
          const s = (await allaSessioner()).find((x) => x.sess === segments[3]);
          if (!s) return sendJson(res, 404, { error: "Resan finns inte." });
          return sendJson(res, 200, resaFor(s));
        }
        /**
         * Nordstjärnans mål: läses av alla admins, sätts av vem som helst av dem. Se data/mal.ts.
         */
        /**
         * Kampanjlänkarna: listan, en ny, och borttagning. Se data/kampanjer.ts. Resultaten per länk
         * räknas i kundresan, inte här — en länk är ett namn på en källa, inte en mätning.
         */
        if (segments[2] === "kampanjer" && segments.length === 3 && req.method === "GET") {
          const { allaKampanjer, PLATSER, MAL } = await import("./data/kampanjer.js");
          return sendJson(res, 200, {
            kampanjer: await allaKampanjer(),
            platser: Object.entries(PLATSER).map(([id, p]) => ({ id, namn: p.namn })),
            mal: Object.entries(MAL).map(([id, namn]) => ({ id, namn })),
          });
        }
        if (segments[2] === "kampanjer" && segments.length === 3 && req.method === "POST") {
          const { skapaKampanj } = await import("./data/kampanjer.js");
          const body = await readJsonBody<{ namn?: unknown; plats?: unknown; mal?: unknown }>(req, 4 * 1024);
          try {
            return sendJson(res, 200, await skapaKampanj(body, identity.email ?? null));
          } catch (err) {
            return sendJson(res, 400, { error: err instanceof Error ? err.message : "Länken kunde inte skapas." });
          }
        }
        if (segments[2] === "kampanjer" && segments.length === 4 && req.method === "DELETE") {
          const { taBortKampanj } = await import("./data/kampanjer.js");
          const { FASTA_KAMPANJER } = await import("./data/kampanjer.js");
          if (FASTA_KAMPANJER.some((f) => f.kod === segments[3])) return sendJson(res, 400, { error: "Samarbetslänken är inbyggd och går inte att ta bort." });
          if (!(await taBortKampanj(segments[3]))) return sendJson(res, 404, { error: "Länken finns inte." });
          return sendJson(res, 200, { ok: true });
        }
        if (segments[2] === "mal" && segments.length === 3 && req.method === "GET") {
          const { lasMal } = await import("./data/mal.js");
          return sendJson(res, 200, await lasMal());
        }
        if (segments[2] === "mal" && segments.length === 3 && req.method === "PUT") {
          const { sparaMal } = await import("./data/mal.js");
          const body = await readJsonBody<{ matt?: unknown; perVecka?: unknown }>(req, 4 * 1024);
          try {
            return sendJson(res, 200, await sparaMal(body, identity.email ?? null));
          } catch (err) {
            return sendJson(res, 400, { error: err instanceof Error ? err.message : "Målet kunde inte sparas." });
          }
        }
        if (segments[2] === "oversikt" && segments.length === 3 && req.method === "GET") {
          const { oversikt } = await import("./data/oversikt.js");
          const { allaBesok } = await import("./data/besok.js");
          const { allaSessioner } = await import("./data/flode.js");
          const { referralStore } = await import("./referral/store.js");
          const { store: butikStore } = await import("./butik/store.js");
          const { allOrders } = await import("./butik/orders.js");
          const dagar = Math.min(365, Math.max(1, Number(url.searchParams.get("dagar")) || 30));
          const { renaBesok, renaSessioner } = await import("./data/intern.js");
          const [konton, jobb, lager, ordrar, besok, floden, inbjudningar] = await Promise.all([
            listAccounts(bearerToken(req)).then((r) => r.users).catch(() => []),
            listJobs(),
            butikStore().all().catch(() => []),
            allOrders().catch(() => []),
            renaBesok(),
            renaSessioner(),
            referralStore().handelser().catch(() => []),
          ]);
          return sendJson(
            res,
            200,
            oversikt({
              konton,
              // Samma regel för "färdig annons" som kontolistans cardCount (admin.ts), så att de två
              // flikarna aldrig räknar olika.
              jobb: jobb.map((j) => {
                const listing = j.result?.listing ?? j.listing ?? j.pendingListing ?? null;
                return { ownerId: ownerIdOf(j), createdAt: j.createdAt, fardig: listing?.status === "ok" && !!listing.result };
              }),
              butiksLagen: lager.map((r) => r.state),
              ordrar,
              besok,
              floden,
              inbjudningar,
              dagar,
            }),
          );
        }
        /**
         * Kundresan: från besöket till en såld möbel, och hur folk rör sig på vägen. Se
         * data/kundresa.ts.
         *
         * Annonsen sätts ihop här ur två källor — jobbet (överlämnad, godkänd) och butiken (såld) —
         * så att resan själv kan vara en ren funktion.
         */
        if (segments[2] === "kundresa" && segments.length === 3 && req.method === "GET") {
          const { helaResan } = await import("./data/kundresa.js");
          const { allaBesok } = await import("./data/besok.js");
          const { allaSessioner } = await import("./data/flode.js");
          const { store: butikStore } = await import("./butik/store.js");
          const dagar = Math.min(365, Math.max(1, Number(url.searchParams.get("dagar")) || 30));
          const kanal = url.searchParams.get("kanal")?.trim().slice(0, 40) || null;
          const enhet = url.searchParams.get("enhet");
          const { allaKampanjer } = await import("./data/kampanjer.js");
          const { renaBesok, renaSessioner } = await import("./data/intern.js");
          const [konton, jobb, lager, besok, floden, kampanjer] = await Promise.all([
            listAccounts(bearerToken(req)).then((r) => r.users).catch(() => []),
            listJobs(),
            butikStore().all().catch(() => []),
            renaBesok(),
            renaSessioner(),
            allaKampanjer(),
          ]);
          const postPerJobb = new Map(lager.filter((r) => r.jobId).map((r) => [r.jobId!, r]));
          return sendJson(
            res,
            200,
            helaResan({
              besok,
              floden,
              admins: new Set(konton.filter((k) => k.isAdmin || k.isIntern).map((k) => k.id)),
              dagar,
              kanal,
              kampanjkoder: kampanjer.map((k) => k.kod),
              enhet: enhet === "mobil" || enhet === "dator" ? enhet : null,
              annonser: jobb.map((j) => {
                const listing = j.result?.listing ?? j.listing ?? j.pendingListing ?? null;
                const post = postPerJobb.get(j.id);
                const t = j.tradera;
                return {
                  jobId: j.id,
                  ownerId: ownerIdOf(j),
                  skapad: j.createdAt,
                  // Samma regel som översikten och kontolistan.
                  fardig: listing?.status === "ok" && !!listing.result,
                  overlamnad: t?.startedAt ?? null,
                  // Äldre annonser publicerades innan godkännandet fanns; att de ligger uppe är godkännandet.
                  godkand: t?.approvedAt ?? (t?.status === "published" ? (t.publishedAt ?? t.startedAt) : null),
                  sald: post?.soldAt ?? null,
                  ersattning: j.saleTerms?.ersattning?.typ ?? null,
                };
              }),
            }),
          );
        }
        /**
         * Just nu: vilka som är inne de senaste fem minuterna, och var. Panelen frågar var tjugonde
         * sekund. Måste ligga före /kundresa/:sess, som annars tar "live" för ett besöks id.
         */
        if (segments[2] === "kundresa" && segments[3] === "live" && segments.length === 4 && req.method === "GET") {
          const { justNu } = await import("./data/kundresa.js");
          const { allaBesok } = await import("./data/besok.js");
          const { allaSessioner } = await import("./data/flode.js");
          const { renaBesok, renaSessioner } = await import("./data/intern.js");
          const [besok, floden, konton] = await Promise.all([
            renaBesok(),
            renaSessioner(),
            listAccounts(bearerToken(req)).then((r) => r.users).catch(() => []),
          ]);
          return sendJson(res, 200, justNu(besok, floden, new Set(konton.filter((k) => k.isAdmin || k.isIntern).map((k) => k.id))));
        }
        if (segments[2] === "kundresa" && segments.length === 4 && req.method === "GET") {
          const { tidslinje } = await import("./data/kundresa.js");
          const { allaBesok } = await import("./data/besok.js");
          const { allaSessioner } = await import("./data/flode.js");
          const b = (await allaBesok()).find((x) => x.sess === segments[3]);
          if (!b) return sendJson(res, 404, { error: "Besöket finns inte." });
          const f = (await allaSessioner()).find((x) => x.sess === b.sess) ?? null;
          return sendJson(res, 200, tidslinje(b, f));
        }
        if (segments[2] === "trafik" && segments.length === 3 && req.method === "GET") {
          const { allaBesok, trafik } = await import("./data/besok.js");
          const { allaSessioner } = await import("./data/flode.js");
          const dagar = Math.min(365, Math.max(1, Number(url.searchParams.get("dagar")) || 30));
          const { renaBesok, renaSessioner } = await import("./data/intern.js");
          const [besok, floden, konton] = await Promise.all([
            renaBesok(),
            renaSessioner(),
            listAccounts(bearerToken(req)).then((r) => r.users).catch(() => []),
          ]);
          return sendJson(res, 200, trafik(besok, floden, konton, dagar));
        }
        /**
         * Chatten över datan. POST och inte GET: frågan och samtalet ligger i kroppen, och en fråga
         * är inte något som ska hamna i en serverlogg som en adress.
         */
        if (segments[2] === "data" && segments[3] === "fraga" && segments.length === 4 && req.method === "POST") {
          const { bygg, objektFor } = await import("./data/dataset.js");
          const { svaraPaDatafraga, MAX_QUESTION_CHARS: MAX_DATA_FRAGA } = await import("./data/chat.js");
          const body = await readJsonBody<{ fraga?: unknown; id?: unknown; historik?: unknown }>(req, CHAT_BODY_BYTES);
          const fraga = typeof body.fraga === "string" ? body.fraga.trim() : "";
          if (!fraga) return sendJson(res, 400, { error: "Skriv en fråga." });
          if (fraga.length > MAX_DATA_FRAGA) {
            return sendJson(res, 400, { error: `Frågan får vara högst ${MAX_DATA_FRAGA} tecken.` });
          }
          try {
            const svar = await bygg();
            const fokus = typeof body.id === "string" && body.id ? await objektFor(body.id) : null;
            const ut = await svaraPaDatafraga(fraga, svar, fokus, readChatHistory(body.historik));
            return sendJson(res, 200, { answer: ut.answer, belagt: ut.belagt });
          } catch (err) {
            console.error("[data-chat]", err);
            return sendJson(res, 503, { error: "Chatten kunde inte nås just nu. Försök igen om en stund." });
          }
        }
        /**
         * Samtalen i "Hur fungerar det?", ord för ord.
         *
         * EGEN VÄG OCH INTE ETT FÄLT I DATASETET. Datasetet är en rad per MÖBEL; de här samtalen har
         * ofta ingen möbel alls — de flesta förs av någon som ännu inte bestämt sig — och att lägga
         * dem i samma svar hade betytt att panelens tyngsta anrop växte med varje fråga någon
         * ställer. Måste ligga FÖRE den generiska /data/:id nedan, som annars slukar "samtal".
         */
        if (segments[2] === "data" && segments[3] === "samtal" && segments.length === 4 && req.method === "GET") {
          const { allaSamtal } = await import("./data/samtal.js");
          return sendJson(res, 200, { samtal: await allaSamtal() });
        }
        if (segments[2] === "data" && segments.length === 4 && req.method === "GET") {
          const { objektFor } = await import("./data/dataset.js");
          const objekt = await objektFor(segments[3]);
          if (!objekt) return sendJson(res, 404, { error: "Objektet finns inte." });
          return sendJson(res, 200, objekt);
        }

        /**
         * Feedbackfliken: vad säljarna tyckte om processen.
         *
         * Bara läsning. Omdömena besvaras inte härifrån — den som vill höra av sig har adressen på
         * raden och skriver ett riktigt mejl. En svarsknapp här hade gjort en läslista till en
         * arbetskö utan att någon bestämt att den skulle vara det.
         */
        if (segments[2] === "feedback" && segments.length === 3 && req.method === "GET") {
          const { listaFeedback } = await import("./feedback.js");
          return sendJson(res, 200, await listaFeedback());
        }

        /**
         * Efterfrågepanelen: öppen efterfrågan per kategori, märke och prisband.
         *
         * Styr intaget och annonsutkasten. Rankad på OMÄTTAD efterfrågan — de som väntat utan att vi
         * hittat något alls — för det är den listan som säger vad vi ska be folk filma.
         *
         * Ingen köparidentitet, av samma skäl som på den publika väggen. Panelen behöver veta VAD
         * som söks, aldrig av vem.
         */
        if (segments[2] === "efterfragan" && req.method === "GET") {
          const { demandDashboard, toCsv } = await import("./efterlysning/wall.js");
          const rows = await demandDashboard();
          if (url.searchParams.get("format") === "csv") {
            res.writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="efterfragan.csv"',
            });
            return res.end(toCsv(rows));
          }
          return sendJson(res, 200, { rader: rows });
        }
        /**
         * Efterfrågeannonserna: godkännandekön.
         *
         * ALDRIG AUTONOMT. Utkasten genereras ur omättad efterfrågan och läggs i kö; en människa
         * godkänner, ändrar eller kastar. Publicering via API ligger bakom DEMAND_ADS_PUBLISH och är
         * av — och även påslagen kräver den ett godkännande först. En annons är Loopas ord i
         * offentligheten, på en budget som är riktiga pengar.
         */
        if (segments[2] === "demand-ads" && req.method === "GET") {
          const ads = await import("./efterlysning/demandAds.js");
          const state = url.searchParams.get("state") as never;
          const rows = await ads.list(state || undefined);
          if (url.searchParams.get("format") === "csv") {
            res.writeHead(200, {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": 'attachment; filename="efterfragan-annonser.csv"',
            });
            return res.end(ads.toCsv(rows.filter((a) => a.state === "approved")));
          }
          return sendJson(res, 200, { annonser: rows, publiceringPa: ads.publishingEnabled() });
        }
        if (segments[2] === "demand-ads" && segments[3] === "generera" && req.method === "POST") {
          const ads = await import("./efterlysning/demandAds.js");
          return sendJson(res, 200, await ads.generateDrafts());
        }
        if (segments[2] === "demand-ads" && segments.length === 4 && req.method === "POST") {
          const ads = await import("./efterlysning/demandAds.js");
          const body = await readJsonBody<{ beslut?: string; rubrik?: string; text?: string }>(req);
          if (body.beslut !== "approved" && body.beslut !== "rejected") {
            return sendJson(res, 400, { error: "beslut måste vara approved eller rejected." });
          }
          const ad = await ads.decide(segments[3], body.beslut, identity.email ?? identity.id, {
            headline: body.rubrik, body: body.text,
          });
          if (!ad) return sendJson(res, 404, { error: "Utkastet finns inte." });
          return sendJson(res, 200, { annons: ad });
        }
        /**
         * Tömningar: en känd hämtning matchas mot öppna efterlysningar innan något besiktigats.
         *
         * Breven lovar ett BESKED, inte en möbel — se clearance.ts. Läggs upp för hand av den som
         * bokat tömningen; vi har ingen väg in i någons flyttlista.
         */
        if (segments[2] === "tomningar" && req.method === "GET") {
          const t = await import("./efterlysning/clearance.js");
          return sendJson(res, 200, { tomningar: await t.list() });
        }
        if (segments[2] === "tomningar" && req.method === "POST") {
          const t = await import("./efterlysning/clearance.js");
          const body = await readJsonBody<{ namn?: string; hamtas?: string; besked?: string; poster?: unknown[] }>(req);
          if (!body.namn || !body.hamtas || !Array.isArray(body.poster) || body.poster.length === 0) {
            return sendJson(res, 400, { error: "namn, hamtas och minst en post krävs." });
          }
          const c = await t.create({
            name: body.namn.slice(0, 120),
            pickupDate: body.hamtas.slice(0, 10),
            verdictDate: body.besked?.slice(0, 10),
            expected: body.poster as never,
          });
          const skickade = await t.notifyForClearance(c);
          return sendJson(res, 201, { tomning: c, notiser: skickade.length });
        }
        return sendJson(res, 404, { error: "Not found" });
      }

      // Ägarskapet prövas på samma ställe, för varje jobbväg. Se jobbGrind.ts.
      if (segments[1] === "jobs" && segments.length >= 3) {
        const job = getJobSync(segments[2]) ?? (await getJob(segments[2]));
        if (!maRoraJobb(job, identity, req.method, segments)) return sendJson(res, 404, { error: "Job not found" });
      }

      if (segments[1] === "price" && segments.length === 2 && req.method === "POST") {
        return await handlePreliminaryPrice(req, res);
      }

      /**
       * SerpApi-flödet: Googles AI-läge och bildsök via SerpApi (identifiering, mått och referensbilder). INNANFÖR grinden — varje anrop kostar en sökning. Se serpapi/routes.ts.
       */
      if (segments[1] === "serpapi") {
        const { handleSerpApi } = await import("./serpapi/routes.js");
        if (await handleSerpApi(segments.slice(2), req, res, identity.id, sendJson, readJsonBody)) return;
        return sendJson(res, 404, { error: "Not found" });
      }

      if (segments[1] === "jobs") {
      if (segments.length === 2 && req.method === "POST") return await handleCreateJob(req, res, identity);
      if (segments.length === 2 && req.method === "GET") return await handleListJobs(res, identity);
      if (segments.length === 3 && req.method === "GET") return await handleGetJob(segments[2], res);
      // Säljarens borttagning. Ägargrinden ovanför har redan avvisat allt som inte är ägarens eget.
      if (segments.length === 3 && req.method === "DELETE") return await handleDeleteJob(segments[2], res);
      if (segments.length === 4 && segments[3] === "debug" && req.method === "GET") {
        return await handleGetDebug(segments[2], res);
      }
      if (segments.length === 4 && segments[3] === "cost" && req.method === "GET") return await handleGetCost(segments[2], res);
      if (segments.length === 4 && segments[3] === "model" && req.method === "POST") {
        return await handleSelectModel(segments[2], req, res);
      }
      // PROTOTYP: identifieringen gjordes av appens webbvy mot Googles AI-läge. Se externalIdentify.ts.
      if (segments.length === 4 && segments[3] === "external-identification" && req.method === "POST") {
        const body = await readJsonBody<{ answer?: unknown; links?: unknown; failed?: unknown; specsPending?: unknown; imagesPending?: unknown; furnitureType?: unknown; forslagLankar?: unknown }>(req, 400 * 1024);
        if (typeof body.failed === "string") return sendJson(res, 200, { ok: await failExternalIdentification(segments[2], body.failed) });
        const answer = typeof body.answer === "string" ? body.answer : "";
        const links = Array.isArray(body.links) ? body.links.filter((l): l is string => typeof l === "string") : [];
        if (answer.trim().length < 40) return sendJson(res, 400, { error: "answer krävs" });
        // Möbeltypen och källsidorna per förslag, när frågan ställdes före jobbet. Bara kända typer; källsidorna gäller bara om de också står bland länkarna (applyExternalIdentification).
        const furnitureType = renaTyp(body.furnitureType) ?? undefined;
        const forslagLankar = (Array.isArray(body.forslagLankar) ? (body.forslagLankar as Array<{ rubrik?: unknown; lankar?: unknown }>) : [])
          .slice(0, 8)
          .filter((f) => typeof f?.rubrik === "string" && Array.isArray(f.lankar))
          .map((f) => ({ rubrik: (f.rubrik as string).slice(0, 160), lankar: (f.lankar as unknown[]).filter((l): l is string => typeof l === "string").slice(0, 8) }));
        const r = await applyExternalIdentification(segments[2], answer, links, { specsPending: body.specsPending === true, imagesPending: body.imagesPending === true, furnitureType, forslagLankar });
        return sendJson(res, "error" in r ? 409 : 200, r);
      }
      // PROTOTYP: möbeltypen ur säljarens omslagsbild, innan appen ställer frågan till AI-läget.
      if (segments.length === 4 && segments[3] === "furniture-type" && req.method === "POST") {
        return sendJson(res, 200, await furnitureTypeOf(segments[2]));
      }
      // PROTOTYP: mått och material för förslag 1 (appens uppföljningsfråga) kommer efter korten.
      if (segments.length === 4 && segments[3] === "external-specs" && req.method === "POST") {
        const body = await readJsonBody<{ answer?: unknown; links?: unknown; failed?: unknown; model?: unknown }>(req, 400 * 1024);
        // `model`: modellen frågan gällde. Ett sent svar på en tidigare fråga (säljaren hann byta modell) ignoreras i applyExternalSpecs.
        const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
        if (typeof body.failed === "string") return sendJson(res, 200, await applyExternalSpecs(segments[2], { failed: body.failed, model }));
        const answer = typeof body.answer === "string" ? body.answer : "";
        const links = Array.isArray(body.links) ? body.links.filter((l): l is string => typeof l === "string") : [];
        if (answer.trim().length < 40) return sendJson(res, 400, { error: "answer krävs" });
        return sendJson(res, 200, await applyExternalSpecs(segments[2], { answer, links, model }));
      }
      // PROTOTYP: referensbilder ur Googles bildsök (appens webbvy). Servern väljer och kontrollerar; se externalImages.ts.
      if (segments.length === 4 && segments[3] === "external-images" && req.method === "POST") {
        const body = await readJsonBody<{ groups?: unknown; final?: unknown }>(req, 600 * 1024);
        const groups = Array.isArray(body.groups)
          ? (body.groups as Array<{ model?: unknown; rows?: unknown }>)
              .filter((g) => typeof g?.model === "string" && Array.isArray(g.rows))
              .map((g) => ({ model: g.model as string, rows: g.rows }))
          : [];
        return sendJson(res, 200, await applyExternalImages(segments[2], groups, { final: body.final === true }));
      }
      if (segments.length === 5 && segments[3] === "model" && segments[4] === "more" && req.method === "POST") {
        return await handleFindMoreCandidates(segments[2], res);
      }
      if (segments.length === 4 && segments[3] === "retry" && req.method === "POST") {
        return await handleRetry(segments[2], res);
      }
      if (segments.length === 4 && segments[3] === "price-plan" && req.method === "POST") {
        return await handleSetPricePlan(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "variant" && req.method === "POST") {
        return await handleSetVariant(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "disclosures" && req.method === "POST") {
        return await handleSetDisclosures(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "tradera") {
        if (req.method === "POST") return await handlePublishTradera(segments[2], req, res);
        if (req.method === "GET") return await handleGetTradera(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "cover" && req.method === "GET") {
        return await handleGetCover(segments[2], res);
      }
      if (segments.length === 5 && segments[3] === "images" && req.method === "GET") {
        return await handleGetImage(segments[2], segments[4], res);
      }
      if (segments.length === 5 && segments[3] === "crops" && req.method === "GET") {
        return await handleGetCrop(segments[2], segments[4], res);
      }
      if (segments.length === 5 && segments[3] === "damages" && segments[4] === "from-photo" && req.method === "POST") {
        return await handleAddFromPhoto(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "damages" && req.method === "POST") {
        return await handleAddDamage(segments[2], req, res);
      }
      // Säljarens rättelser av annonsens uppgifter — måtten och beskrivningen. Se handleListingEdit.
      if (segments.length === 4 && segments[3] === "listing" && req.method === "POST") {
        return await handleListingEdit(segments[2], req, res);
      }
      if (segments.length === 4 && segments[3] === "annonstext" && req.method === "GET") {
        return await handleGetAdText(segments[2], res);
      }
      if (segments.length === 6 && segments[3] === "damages" && segments[5] === "dispute" && req.method === "POST") {
        return await handleDispute(segments[2], segments[4], req, res);
      }
      if (segments.length === 5 && segments[3] === "damages" && req.method === "POST") {
        return await handleDamageAction(segments[2], segments[4], req, res);
      }
      }
    }

    /**
     * robots.txt och sitemap.xml.
     *
     * FÖRE serveStatic, och det är inte kosmetik: den serverar index.html för allt som inte är en
     * fil på disk (se static.ts), så utan de här raderna hade Googlebot fått en HTML-sida med
     * Content-Type text/html när den bad om robots.txt — vilket den tolkar som "ingen robots.txt
     * som går att läsa" och sitemapen som ett trasigt dokument.
     *
     * Byggs vid varje förfrågan ur lagerindexet, som redan är cachat i minnet. En kort
     * Cache-Control gör att en robot som frågar ofta inte bygger om den varje gång, utan att en
     * nypublicerad möbel behöver vänta på en utrullning för att stå med.
     */
    if (req.method === "GET" && url.pathname === "/robots.txt") {
      const { robotsTxt } = await import("./butik/sitemap.js");
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" });
      return res.end(robotsTxt());
    }
    if (req.method === "GET" && url.pathname === "/sitemap.xml") {
      const { sitemapXml } = await import("./butik/sitemap.js");
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=600" });
      return res.end(await sitemapXml());
    }

    /**
     * /kop → /butik, permanent.
     *
     * Landningssidan på /kop är borttagen. Adressen står i delade länkar, i bokmärken, i sökresultat
     * och i toppradens "Köp" i äldre klienter — en 301 är det enda svaret som tar dem alla med sig,
     * och den enda som talar om för en sökmotor att flytta värdet till butiken.
     *
     * BARA ROTEN, och det är viktigare här än det låter: /kop/analysera är Trygg affärs ingång och
     * /kop/mina-efterlysningar är köparens egen lista. Båda ligger kvar, båda skulle dö av en
     * omdirigering på prefixet.
     *
     * Riktningen var tidigare den motsatta — /butik 301:ades hit. Den raden är borta med sidan.
     */
    if (url.pathname === "/kop" || url.pathname === "/kop/") {
      res.writeHead(301, { Location: "/butik" });
      return res.end();
    }

    /**
     * /salj → /, permanent.
     *
     * /salj var säljflödets adress medan roten ännu gick till marknadssajtens företagssida. Roten
     * är nu vår (deploy/cloudflare/wrangler.toml), och då ska säljflödet ha EN adress: adressen
     * står i länkar vi själva delat den vecka den fanns, och två adresser med samma sida är en
     * dubblett för Google och en gissning för den som ska skriva den på ett papper.
     *
     * VARFÖR EN 301 OCH INTE EN BORTTAGEN RUTT. Tas Worker-rutten bort svarar marknadssajten på
     * /salj i stället, alltså en 404 från en annan sajt — de delade länkarna hade dött tysta.
     * Rutten ligger kvar och pekar hit; den här raden är vad "hit" betyder.
     *
     * Prefixet ingår med flit, till skillnad från /kop ovan: /salj ägde precis två mönster i
     * routern (/salj och /salj/*) och ingen av dem har någon egen sida att skydda.
     */
    if (url.pathname === "/salj" || url.pathname === "/salj/" || url.pathname.startsWith("/salj/")) {
      // Undantaget: en kampanjlänk, /salj/massproduction. Se saljKampanjSvar i data/kampanjer.ts.
      // Den får appskalet (eller en 302 till sin exakta stavning) — aldrig 301, som cachas för gott.
      const { saljKampanjSvar } = await import("./data/kampanjer.js");
      const kampanj = req.method === "GET" || req.method === "HEAD" ? await saljKampanjSvar(url.pathname, url.search) : null;
      if (kampanj?.typ === "omdirigera") {
        res.writeHead(302, { Location: kampanj.location, "Cache-Control": "no-store" });
        return res.end();
      }
      if (kampanj?.typ === "appen") {
        if (req.method === "HEAD") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
          return res.end();
        }
        if (await serveStatic(url.pathname, res, url.search)) return;
      }
      res.writeHead(301, { Location: "/" });
      return res.end();
    }

    /**
     * Kampanjlänken: /k/KOD. Se data/kampanjer.ts.
     *
     * TILL SÄLJSIDAN svarar appskalet direkt här, precis som inbjudans /i/KOD: roten går inte att nå
     * med en query (wrangler.toml), så koden måste bäras av sökvägen. Klienten läser den, skickar den
     * med besökets landning och byter adressen till roten.
     *
     * TILL ANDRA SIDOR räcker en omdirigering — /butik bär en query hela vägen — och koden följer med
     * som `?k=`. En okänd kod leder till säljsidan utan märkning: en tryckt affisch ska aldrig ge ett fel.
     *
     * 302 och inte 301: en webbläsare som cachat svaret skulle aldrig mer fråga, och länkens mål får
     * gå att ändra.
     */
    //
    // LÄSBARA KODER OCH VERSALER. Partnerlänkar bär ett namn (/k/massproduction, se FASTA_KAMPANJER),
    // och folk skriver av dem med versaler, bindestreck eller ett snedstreck för mycket. Allt som
    // leder till en kampanj men inte är dess exakta adress omdirigeras först till den exakta —
    // klienten läser bara den formen, och då räknas varje besök på en och samma kod.
    //
    // HEAD besvaras också: länkkontroller och förhandsvisningar i appar frågar ofta så, och ett
    // 404 där får länken att se trasig ut i samma ögonblick som den delas.
    if (/^\/k(\/|$)/i.test(url.pathname) && (req.method === "GET" || req.method === "HEAD")) {
      const { kampanjSvar } = await import("./data/kampanjer.js");
      const svar = await kampanjSvar(url.pathname, url.search);
      if (svar?.typ === "omdirigera") {
        res.writeHead(302, { Location: svar.location, "Cache-Control": "no-store" });
        return res.end();
      }
      if (svar?.typ === "appen" && req.method === "HEAD") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end();
      }
      // Faller igenom till appskalet nedan.
    }

    // Allt som inte är API är UI. Ligger bygget inte där svarar vi som förut, med 404 i JSON — det
    // är läget i utveckling, där sidan kommer från vite.
    if (req.method === "GET" && (await serveStatic(url.pathname, res, url.search))) return;

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Loopback som förval, och det ska det förbli.
 *
 * Skälet har ändrats: /api är inte längre oautentiserat, men servern har fortfarande ingen anledning
 * att synas på det lokala nätet. Cloudflare-tunneln kopplar upp sig UTIFRÅN maskinen mot 127.0.0.1,
 * så publiceringen kräver ingen öppen port. BIND_HOST finns för den som ändå kör bakom en egen
 * omvänd proxy på en annan maskin.
 */
const BIND_HOST = process.env.BIND_HOST ?? "127.0.0.1";

void failOrphanedJobs().then((n) => {
  if (n > 0) console.warn(`[condition-grading] ${n} avbrutna jobb märktes som fel vid uppstart`);
});

// Prisstegen lever i den här processen — alltid. Möbeln sjunker i butiken och på Blocket även på en
// server utan Tradera-nycklar; en kanal som inte går att nå bokförs på kanalen (priceLadder.ts).
startPriceLadderScheduler();
// Uppdateringar av marknadsplatserna som väntade när servern startades om. Se annonsUppdatering.ts.
void import("./integrations/annonsUppdatering.js").then((m) => m.aterupptaAnnonsUppdateringar());

/**
 * Butiken lär känna lagret vid uppstart: varje besiktigat och prissatt jobb får en post, och det som
 * redan ligger uppe på Tradera går live även här. Se syncFromJobs.
 */
void syncFromJobs().then(({ enrolled, published, withdrawn }) => {
  if (enrolled || published || withdrawn) {
    console.info(`[butik] ${enrolled} varor infogade, ${published} publicerade, ${withdrawn} tillbakadragna`);
  }
});

// Släpper reservationer som gått ut. Utan den låser en avbruten utcheckning möbeln för alltid.
startButikSweeper();

// Tradera-posten: Gmail läses var halvtimme, sålda möbler blir sålda i butiken, frågor når panelen
// och adminadressen. Av av sig själv tills GMAIL_USER/GMAIL_APP_PASSWORD finns i server/.env.
startTraderaMailWatch();

// SMS-saldot hos 46elks: läses vid start och var sjätte timme, mejl till FRAKT_NOTIFY_TO när det
// närmar sig noll. Av när 46elks-nycklarna saknas. Se notify/smsSaldo.ts.
void import("./notify/smsSaldo.js").then((m) => m.startaSaldoBevakning());

// Blocket-vakten: kontrollerar var tolfte timme att sessionen fortfarande gäller, skriver beskedet
// där panelen läser det, och mejlar adminadresserna när den gått ut — innan en säljare upptäcker
// det. Av av sig själv när ingen session finns i server/.env.
startBlocketVakt();
startBlocketSvar();
void import("./atgardsko.js").then((m) => m.startAtgardsko());
startBlocketFraktombyte();
// Samma förslagsrobot för Facebook Marketplace (integrations/facebook/svar.ts). Av tills FACEBOOK_SVAR=forslag.
startFacebookSvar();
// Förnyar allt under "Att förnya" på Marketplace (integrations/facebook/fornya.ts). Av tills FACEBOOK_FORNYA=pa.
startFacebookFornya();

// Robotarnas dagliga hälsokontroll: Blocket, Tradera och Facebook klockan sju, med rapport i panelen
// och brev till adminadresserna när något inte är grönt. Se robotHalsa.ts.
startRobotHalsa();

// Kontaktbrevet till Massproductions: försöker igen var 15:e minut med det som inte gått fram.
// Se massproductionsKontakt.ts.
void import("./massproductionsKontakt.js").then(({ startMassproductionsKontakt }) => startMassproductionsKontakt());

// Säljarens siffror från marknadsplatserna: Traderas och Blockets säljarsidor, lästa av robotarna var
// tredje timme. Se kanalStatistik.ts.
startKanalStatistik();

// Morgonrapporten (statistikbrevet) till säljarna: var STATISTIK_BREV_DAGAR:e dag kl. STATISTIK_BREV_TID (07:00) svensk
// tid, ur svepets senaste siffror. Av som förval. Se statistikBrev.ts.
void import("./statistikBrev.js").then(({ startStatistikBrev }) => startStatistikBrev());

/**
 * Facebook-distributionen: Marketplace och Stockholms köp/sälj-grupper.
 *
 * Utlösaren är butikens övergång till `live` — det enda ställe där "till salu" avgörs — och
 * ovanpå den en svepning i arbetarna, så att en tappad händelse ändå hamnar i kön. Facebook är en
 * VALFRI kanal: lyssnaren fångar allt, och ett Facebook-fel kan aldrig hindra att möbeln blir
 * synlig i Loopa. Av av sig själv tills FACEBOOK_ENABLED=1 står i server/.env, och varje körning
 * är en torrkörning tills FACEBOOK_DRY_RUN=false står där. Se integrations/facebook/.
 */
onPublished((record) => onListingLive(record.id, record.jobId));
startFacebookWorkers();

/**
 * Artig avstängning. En omstart (utrullning, systemctl restart, omstart av maskinen) fick förut
 * webbläsaren att dö mitt i ett grupp-inlägg, direkt efter Publicera — en okänd skrivning som en
 * människa fick kontrollera (2026-12-08). Nu startas inget nytt på Facebook, det som pågår får bli
 * klart (högst 150 s; systemd väntar 180 s, se deploy/), och sedan avslutar processen själv.
 */
let stangerAv = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stangerAv) return;
    stangerAv = true;
    const pagar = browserBusy();
    console.log(`[server] ${signal}: stänger av${pagar ? ` — väntar in pågående Facebook-körning (${pagar})` : ""}`);
    void drainFacebookBrowser(150_000).then((klar) => {
      console.log(klar ? "[server] Facebook-spåret är tomt, avslutar." : "[server] Facebook-körningen blev inte klar på 150 s, avslutar ändå.");
      process.exit(0);
    });
  });
}

/**
 * Efterlysningarna: migrering en gång, sedan sveparen.
 *
 * Migreringen körs vid VARJE uppstart och är byggd för det — den hoppar över rader som redan har en
 * efterlysning och flyttar undan den gamla filen först när något faktiskt flyttats. Att köra den en
 * gång manuellt hade betytt att en miljö som deployas innan någon kommit ihåg det tappar sina
 * bevakningar tyst.
 */
void migrateBevakningar()
  .then((r) => { if (r.migrated) console.info(`[efterlysning] migrerade ${r.migrated} bevakningar`); })
  .catch((err) => console.warn("[efterlysning] migreringen föll:", err));
startEfterlysningSweeper();

server.listen(PORT, BIND_HOST, () => {
  console.log(`[condition-grading-server] listening on http://${BIND_HOST}:${PORT}`);
  if (mediaSecretIsEphemeral()) {
    console.warn(
      "[condition-grading-server] MEDIA_COOKIE_SECRET saknas — bildkakor slumpas per start och slutar " +
        "gälla vid omstart. Sätt den i server/.env innan drift.",
    );
  }
  if (!process.env.CONDITION_SERVICE_KEY) {
    console.info("[condition-grading-server] CONDITION_SERVICE_KEY saknas — mätharnessen kan inte logga in.");
  }
  /**
   * KASSAN ÖPPEN OCH POSTEN STÄNGD ÄR DEN FARLIGA KOMBINATIONEN.
   *
   * Varje utskick faller tillbaka på `file` — breven skrivs till /outbox och ingen får dem. För en
   * bevakning är det en missad artighet. För en order är det att köparen betalat, valt sina tider
   * och väntar på en leverans ingen påbörjat, eftersom arbetsordern "BOKA FRAKT" ligger som en
   * textfil på en server. Kombinationen kan bara uppstå i drift, och den syns inte i något
   * gränssnitt — därför sägs den vid start, där den som rullar ut faktiskt tittar.
   */
  void import("./notify/outbox.js").then(async ({ sender, RIKTIGA_LEVERANTORER }) => {
    const { checkoutConfigured } = await import("./butik/checkout.js");
    const kanal = sender().name;
    const kassa = checkoutConfigured();
    console.log(`[condition-grading-server] e-post: ${kanal} · kassa: ${kassa ? "konfigurerad" : "avstängd"}`);
    if (kassa && !RIKTIGA_LEVERANTORER.includes(kanal)) {
      console.warn(
        `[condition-grading-server] VARNING: kassan tar emot köp men breven går till "${kanal}". ` +
          "Köparens kvitto och arbetsordern BOKA FRAKT når då ingen. Sätt EMAIL_PROVIDER=smtp (eller gmail) i server/.env.",
      );
    }
  });
  void distExists().then((yes) => {
    console.log(yes ? "[condition-grading-server] serverar web/dist" : "[condition-grading-server] web/dist saknas — kör npm run web:build för att servera UI:t härifrån");
  });
  if (!process.env.GEMINI_API_KEY) {
    console.warn(
      "[condition-grading-server] WARNING: GEMINI_API_KEY is not set. Analysis requests will fail until it is configured " +
        "(see experiments/condition-grading/server/.env.example).",
    );
  }
});
