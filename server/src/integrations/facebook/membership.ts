/**
 * Medlemskapets tillståndsmaskin och behörigheterna — REN, ingen webbläsare.
 *
 * Övergångstabellen ÄR regeln, som i butik/types.ts: en övergång som inte står här kan inte ske av
 * misstag någonstans. Den som flyttar en grupp gör det genom `applyMembership`, som också skriver
 * historiken och tidsstämplarna.
 *
 * IDEMPOTENS FÖR ANSÖKNINGAR. En grupp i något av `NON_JOINABLE` får aldrig ett nytt klick på "Gå med":
 * antingen är vi redan medlemmar, väntar på svar, eller väntar på en människa. Det är den listan
 * som hindrar att samma ansökan skickas var sjätte timme.
 */

import type { FacebookLimits } from "./config.js";
import { brandInGroupName, detectGeography } from "./ranking.js";
import { adsStatusAllowsPosting, joinBlockedBy } from "./rules.js";
import type { FacebookGroup, FacebookSettings, MembershipStatus } from "./types.js";

export const MEMBERSHIP_TRANSITIONS: Readonly<Record<MembershipStatus, readonly MembershipStatus[]>> = {
  UNKNOWN: ["NOT_MEMBER", "MEMBER", "PENDING_APPROVAL", "JOIN_BLOCKED", "NEEDS_MANUAL_ACTION"],
  NOT_MEMBER: ["JOIN_REQUESTED", "MEMBER", "PENDING_APPROVAL", "QUESTIONS_REQUIRED", "JOIN_BLOCKED", "NEEDS_MANUAL_ACTION"],
  JOIN_REQUESTED: ["PENDING_APPROVAL", "MEMBER", "QUESTIONS_REQUIRED", "JOIN_BLOCKED", "JOIN_REJECTED", "NEEDS_MANUAL_ACTION", "NOT_MEMBER"],
  PENDING_APPROVAL: ["MEMBER", "JOIN_REJECTED", "NOT_MEMBER", "NEEDS_MANUAL_ACTION"],
  MEMBER: ["NOT_MEMBER", "NEEDS_MANUAL_ACTION"],
  QUESTIONS_REQUIRED: ["JOIN_REQUESTED", "MEMBER", "PENDING_APPROVAL", "NOT_MEMBER", "NEEDS_MANUAL_ACTION"],
  JOIN_REJECTED: ["NOT_MEMBER", "MEMBER"],
  JOIN_BLOCKED: ["NOT_MEMBER", "MEMBER"],
  NEEDS_MANUAL_ACTION: ["NOT_MEMBER", "MEMBER", "PENDING_APPROVAL", "QUESTIONS_REQUIRED"],
};

export function canTransition(from: MembershipStatus, to: MembershipStatus): boolean {
  return from === to || MEMBERSHIP_TRANSITIONS[from].includes(to);
}

/** Lägen där ett nytt klick på "Gå med" vore dubbelt eller osäkert. */
export const NON_JOINABLE: readonly MembershipStatus[] = [
  "MEMBER",
  "JOIN_REQUESTED",
  "PENDING_APPROVAL",
  "QUESTIONS_REQUIRED",
  "JOIN_BLOCKED",
  "JOIN_REJECTED",
  "NEEDS_MANUAL_ACTION",
];

/** Lägen som vakten ska titta till igen: en ansökan som väntar på Facebook eller på en admin. */
export const PENDING_STATUSES: readonly MembershipStatus[] = ["JOIN_REQUESTED", "PENDING_APPROVAL"];

export class MembershipTransitionError extends Error {}

/**
 * Flyttar gruppen. Skriver historiken och de tidsstämplar övergången äger. Kastar när övergången inte
 * står i tabellen — det är ett programfel, inte ett Facebook-utfall.
 *
 * Samma läge igen är tillåtet och skriver bara `membershipLastCheckedAt` och detaljen: vakten ser
 * PENDING_APPROVAL varje gång den tittar, och det ska synas att den tittat.
 */
export function applyMembership(
  group: FacebookGroup,
  to: MembershipStatus,
  detail: string,
  opts: { at?: string; screenshot?: string | null; countAttempt?: boolean } = {},
): FacebookGroup {
  const from = group.membershipStatus;
  if (!canTransition(from, to)) {
    throw new MembershipTransitionError(`Medlemskapet kan inte gå från ${from} till ${to} (${group.id}).`);
  }
  const at = opts.at ?? new Date().toISOString();
  const next: FacebookGroup = {
    ...group,
    membershipStatus: to,
    membershipDetail: detail,
    membershipLastCheckedAt: at,
    joinAttempts: group.joinAttempts + (opts.countAttempt ? 1 : 0),
    history: from === to ? group.history : [...group.history, { at, from, to, detail, screenshot: opts.screenshot ?? null }].slice(-100),
  };
  if (to === "JOIN_REQUESTED" || (to === "PENDING_APPROVAL" && from !== "PENDING_APPROVAL")) {
    next.joinRequestedAt = group.joinRequestedAt ?? at;
  }
  if (to === "MEMBER" && from !== "MEMBER") next.joinedAt = at;
  if (to === "NOT_MEMBER" && from === "MEMBER") next.joinedAt = null;
  return next;
}

// ---------------------------------------------------------------------------
// Behörigheterna
// ---------------------------------------------------------------------------

export interface Eligibility {
  eligible: boolean;
  reasons: string[];
}

/**
 * Får roboten försöka gå med? Kräver relevans, storlek, att ingen regel förbjuder företag som medlemmar,
 * och att medlemskapet står i ett läge där ett klick betyder något.
 */
export function computeJoinEligibility(
  group: Pick<FacebookGroup, "membershipStatus" | "relevanceScore" | "memberCount" | "rulesText" | "aboutText" | "adsStatus" | "category">,
  limits: Pick<FacebookLimits, "minRelevanceToJoin" | "minMembersToJoin">,
): Eligibility {
  const reasons: string[] = [];
  if (NON_JOINABLE.includes(group.membershipStatus)) reasons.push(`medlemskapet är ${group.membershipStatus}`);
  if (group.relevanceScore < limits.minRelevanceToJoin) reasons.push(`relevans ${group.relevanceScore} under gränsen ${limits.minRelevanceToJoin}`);
  if (group.memberCount !== null && group.memberCount < limits.minMembersToJoin) reasons.push(`${group.memberCount} medlemmar, under gränsen ${limits.minMembersToJoin}`);
  if (group.category === "OTHER") reasons.push("kategorin OTHER — ingen möbel- eller köp/sälj-grupp");
  /**
   * PROHIBITED hindrar inte medlemskap i sig — men det finns inget att vinna: vi publicerar aldrig dit.
   * En ansökan vi inte har någon användning för är en ansökan för mycket.
   */
  if (group.adsStatus === "PROHIBITED") reasons.push("reglerna förbjuder företagsinlägg — inget att vinna på medlemskap");
  const blocked = joinBlockedBy(`${group.rulesText ?? ""} ${group.aboutText ?? ""}`);
  if (blocked) reasons.push(`reglerna begränsar medlemskapet: "${blocked}"`);
  return { eligible: reasons.length === 0, reasons };
}

/**
 * Får en annons läggas ut i gruppen? Medlem + regler som tillåter + en skrivruta.
 *
 * Båda rutorna duger: textinlägget ("Skriv något") och säljinlägget ("Sälj något", annonsformuläret
 * i köp/sälj-grupper — stött sedan 2026-09-26, se publisher.ts). Bara en grupp helt utan ruta för
 * medlemmar är opostbar.
 */
/**
 * Handlar gruppen om något möbler hör hemma i? Före 2026-12-07 validerades nästan inga medlemsgrupper,
 * så frågan kom aldrig upp. Nu läses alla — och kontot är också medlem i krypto-, aktie-, surf-, skid-,
 * föräldra- och bostadsgrupper. En möbelannons där är spam: den tas bort och kan spärra kontot.
 *
 *   - möbelgrupp (FURNITURE_BUY_SELL)                   -> ja
 *   - tydligt annat ämne i namnet (surf, krypto, bostad) -> nej, oavsett kategori
 *   - OTHER                                              -> nej
 *   - GENERAL                                            -> bara när namnet säger köp/sälj, loppis,
 *                                                           anslagstavla eller marketplace
 *   - LOCAL_BUY_SELL, SECONDHAND, BRAND_COMMUNITY        -> ja (märket prövas per annons i urvalet)
 *
 * Returnerar skälet till ett nej, annars null. Ren logik, testas.
 */
const OFF_TOPIC = /surf|\bski\b|skidor|skid[åa]k|skibum|säsongare|crypto|krypto|memecoin|meme\s*coin|solana|bitcoin|aktie|fonder|\bppm\b|wallstreet|trading|lägenhet|bostad|hyra\s|uthyrning|flytthjälp|flyttstäd|restaurang|jobb|lediga\s+tjänster|bil(ar)?\s+(köp|sälj)|båt|motorcykel|\bmc\b|dator|mobil|(?<!inga\s)kläder|barnkläder|\bhund(ar)?\b|\bkatt(er)?\b|\bhäst(ar)?\b|husbil|husvagn|högtalar|hifi|topptur|\bljud/i;
const GENERAL_OK = /k[öo]p|s[äa]lj|bortsk[äa]nk|loppis|anslagstavla|marketplace|second\s*hand|begagna/i;

export function topicMismatch(group: Pick<FacebookGroup, "name" | "category">): string | null {
  // NAMNET FÖRST, oavsett kategori. Valideringen klassar om ur Om-texten, och 2026-12-07 blev
  // "Santa Teresa Surfboards (Buy & Sell)" en FURNITURE_BUY_SELL — möbelgrupper släpptes förr igenom direkt.
  const off = group.name.match(OFF_TOPIC);
  if (off) return `gruppen handlar om något annat än möbler ("${off[0].trim()}" i namnet)`;
  if (/bortsk[äa]nk|ge\s+bort|gratis/i.test(group.name) && !/k[öo]p|s[äa]lj|byt|marketplace|loppis/i.test(group.name))
    return "gruppen är för saker som skänks bort, inte för försäljning";
  if (group.category === "FURNITURE_BUY_SELL") return null;
  if (group.category === "OTHER") return "gruppen handlar inte om möbler eller köp/sälj (kategori OTHER)";
  if (group.category === "GENERAL" && !GENERAL_OK.test(group.name)) return "allmän grupp utan köp/sälj i namnet";
  return null;
}

export function computePostEligibility(
  group: Pick<FacebookGroup, "membershipStatus" | "adsStatus" | "composerKind" | "rulesLastCheckedAt"> & Partial<Pick<FacebookGroup, "name" | "category">>,
): Eligibility {
  const reasons: string[] = [];
  const topic = group.name && group.category ? topicMismatch({ name: group.name, category: group.category }) : null;
  if (topic) reasons.push(topic);
  if (group.membershipStatus !== "MEMBER") reasons.push(`inte medlem (${group.membershipStatus})`);
  if (!adsStatusAllowsPosting(group.adsStatus)) reasons.push(`reglerna är ${group.adsStatus}`);
  if (group.composerKind === "none") reasons.push("ingen skrivruta för medlemmar");
  if (!group.rulesLastCheckedAt) reasons.push("reglerna har inte lästs");
  return { eligible: reasons.length === 0, reasons };
}

/**
 * Räknar om båda behörigheterna och sätter distributionsbrytaren AUTOMATISKT när gruppen blir postbar
 * — men rör den aldrig när en admin satt den för hand.
 */
export function refreshEligibility(group: FacebookGroup, limits: FacebookLimits): FacebookGroup {
  const join = computeJoinEligibility(group, limits);
  const post = computePostEligibility(group);
  let enabled = group.enabledForDistribution;
  if (group.enabledForDistributionSetBy !== "admin") {
    enabled = post.eligible;
  } else if (!post.eligible) {
    // Adminens ja gäller bara så länge gruppen faktiskt går att publicera i. Ett nej står alltid.
    enabled = false;
  }
  return {
    ...group,
    joinEligible: join.eligible,
    joinReasons: join.reasons,
    postEligible: post.eligible,
    postReasons: post.reasons,
    enabledForDistribution: enabled,
    enabledForDistributionSetBy: group.enabledForDistributionSetBy === "admin" ? "admin" : enabled ? "auto" : group.enabledForDistributionSetBy,
  };
}

// ---------------------------------------------------------------------------
// Urvalet per annons
// ---------------------------------------------------------------------------

/** Det urvalet behöver veta om möbeln. Byggs ur FacebookListing eller ur butikens Product — samma fält. */
export interface ListingProfile {
  categorySlug: string;
  brand: string | null;
  /** Regionen på varan, t.ex. "Stockholm". */
  location: string;
  /** Rubrik, modell, material och beskrivning i ett — för att se om möbeln är vintage. Tom när okänd. */
  text?: string;
}

/** Grupper bara för gamla saker: antikt, vintage, retro, "50-60-tals", "minst 50 år". */
const VINTAGE_GROUP = /antik|vintage|retro|\b[1-9]0[- ]?(och\s+|[-–/]\s*)?([1-9]0[- ]?)?tal|minst\s+\d+\s+år/i;
/** Det som gör en möbel till vintage i texten, eller ett klassiskt formgivarmärke. */
const VINTAGE_ITEM = /vintage|retro|antik|\b[1-9]0[- ]?tal|1[89]\d\d|teak|jakaranda|jacaranda|palisander|gustaviansk|allmoge|art\s+deco|mid[- ]?century|carl\s+malmsten|bruno\s+mathsson|svenskt\s+tenn|string|swedese|\bdux\b|fritz\s+hansen|josef\s+frank|alvar\s+aalto|arne\s+jacobsen|hans\s+wegner|g[äa]rsn[äa]s|stolab/i;

/** Märkesgrupp ("IkeaFyndet") för ett annat märke än möbelns? Ren logik, testas. */
export function otherBrandGroup(groupName: string, category: string, listingBrand: string | null): boolean {
  const b = brandInGroupName(groupName);
  if (!b && category !== "BRAND_COMMUNITY") return false;
  if (!listingBrand) return true;
  const lb = listingBrand.toLowerCase();
  return b ? !lb.includes(b.split(" ")[0]) : !brandInName(listingBrand, groupName);
}

/** Vintagegrupp för en möbel som inte är vintage? Ren logik, testas. */
export function vintageMismatch(groupName: string, listing: Pick<ListingProfile, "brand" | "text">): boolean {
  if (!VINTAGE_GROUP.test(groupName)) return false;
  return !VINTAGE_ITEM.test(`${listing.brand ?? ""} ${listing.text ?? ""}`);
}

export interface GroupSelection {
  group: FacebookGroup;
  score: number;
  reasons: string[];
}

export interface SelectionOptions {
  /** Taket: panelens inställning eller miljöns FACEBOOK_MAX_GROUPS_PER_LISTING. */
  max: number;
  /** Minsta paus per grupp när reglerna inte säger en strängare. */
  defaultCooldownHours: number;
  /** Grupper med en olöst manuell åtgärd — där är läget okänt och ingenting publiceras. */
  blockedGroupIds?: ReadonlySet<string>;
  now?: Date;
  /**
   * Pausen prövas när inlägget KÖRS (runnableGroupPosts), inte när det köas. Kön sätter detta: annars
   * köades en ny uppladdning bara till de få grupper som råkade vara lediga just då (2026-12-08).
   */
  cooldownAtRunTime?: boolean;
}

export interface SelectionResult {
  selected: GroupSelection[];
  skipped: Array<{ id: string; name: string; reason: string }>;
}

function brandInName(brand: string | null, name: string): boolean {
  if (!brand) return false;
  const b = brand.toLowerCase().replace(/[^a-zåäö0-9]+/g, " ").trim();
  return b.length >= 3 && name.toLowerCase().includes(b);
}

/**
 * Vilka grupper JUST DEN HÄR möbeln ska ut i, och i vilken ordning.
 *
 * Poolen är `distributionTargets` (medlem + postbar + påslagen). Ovanpå det, per annons:
 *
 *   - en olöst manuell åtgärd på gruppen  -> hoppas över (läget är okänt tills en människa tittat)
 *   - länkförbud i reglerna                -> hoppas över (våra inlägg bär alltid Loopa-adressen)
 *   - en annan stad i gruppens geografi    -> hoppas över (möbeln står i Stockholm)
 *   - märkesgrupp för ett annat märke      -> hoppas över
 *   - paus per grupp (gruppens egen takt eller förvalet) sedan senaste Loopa-inlägget -> hoppas över
 *
 * Poängen är gruppens relevans plus det möbeln tillför: möbelspecifik köp/sälj-grupp, samma märke i
 * gruppnamnet, Storstockholm. Skälen följer med — panelen ska kunna svara på "varför den gruppen".
 * Taket kapar sist. Idempotensen ligger inte här utan i lagret (listing × grupp).
 */
export function selectGroupsForListing(groups: FacebookGroup[], listing: ListingProfile, opts: SelectionOptions): SelectionResult {
  const now = opts.now ?? new Date();
  const skipped: SelectionResult["skipped"] = [];
  const pool = distributionTargets(groups, Number.MAX_SAFE_INTEGER);
  const poolIds = new Set(pool.map((g) => g.id));
  for (const g of groups) {
    if (!poolIds.has(g.id) && g.membershipStatus === "MEMBER") {
      skipped.push({ id: g.id, name: g.name, reason: g.postReasons.length ? g.postReasons.join("; ") : g.enabledForDistribution ? "inte postbar" : "avstängd i panelen" });
    }
  }
  const selected: GroupSelection[] = [];
  for (const g of pool) {
    if (opts.blockedGroupIds?.has(g.id)) {
      skipped.push({ id: g.id, name: g.name, reason: "olöst manuell åtgärd på gruppen" });
      continue;
    }
    if (g.linksProhibited) {
      skipped.push({ id: g.id, name: g.name, reason: "reglerna förbjuder länkar" });
      continue;
    }
    const geo = detectGeography(`${g.name} ${g.geography ?? ""}`);
    if (geo.score === 0) {
      skipped.push({ id: g.id, name: g.name, reason: `annan stad (${geo.geography})` });
      continue;
    }
    if (otherBrandGroup(g.name, g.category, listing.brand)) {
      skipped.push({ id: g.id, name: g.name, reason: "märkesgrupp för ett annat märke" });
      continue;
    }
    if (vintageMismatch(g.name, listing)) {
      skipped.push({ id: g.id, name: g.name, reason: "grupp för vintage/antikt — möbeln är inte det" });
      continue;
    }
    const cooldownHours = Math.max(g.postCooldownHours ?? 0, opts.defaultCooldownHours);
    if (!opts.cooldownAtRunTime && g.lastPostedAt && now.getTime() - Date.parse(g.lastPostedAt) < cooldownHours * 3_600_000) {
      skipped.push({ id: g.id, name: g.name, reason: `Loopa postade där för mindre än ${cooldownHours} timmar sedan` });
      continue;
    }
    const reasons: string[] = [`relevans ${g.relevanceScore}`];
    let score = g.relevanceScore;
    if (g.category === "FURNITURE_BUY_SELL") {
      score += 10;
      reasons.push("möbelspecifik köp/sälj-grupp: +10");
    }
    if (brandInName(listing.brand, g.name)) {
      score += 15;
      reasons.push(`${listing.brand} i gruppnamnet: +15`);
    }
    if (geo.score >= 0.9) {
      score += 5;
      reasons.push(`${geo.geography} — samma region som möbeln: +5`);
    }
    selected.push({ group: g, score, reasons });
  }
  selected.sort((a, b) => b.score - a.score || (b.group.memberCount ?? 0) - (a.group.memberCount ?? 0) || a.group.id.localeCompare(b.group.id));
  const max = Math.max(0, Math.floor(opts.max));
  for (const cut of selected.slice(max)) skipped.push({ id: cut.group.id, name: cut.group.name, reason: `över taket ${max} grupper per annons` });
  return { selected: selected.slice(0, max), skipped };
}

/** Grupperna en ny annons ska ut i: medlem, postbar, påslagen. Bäst först. */
export function distributionTargets(groups: FacebookGroup[], maxGroups: number): FacebookGroup[] {
  return groups
    .filter((g) => g.membershipStatus === "MEMBER" && g.postEligible && g.enabledForDistribution)
    .sort((a, b) => b.relevanceScore - a.relevanceScore || (b.memberCount ?? 0) - (a.memberCount ?? 0))
    .slice(0, Math.max(0, maxGroups));
}

/** Ska vakten titta på gruppen nu? Väntande ansökningar, inte oftare än intervallet. */
export function shouldRecheckMembership(group: FacebookGroup, intervalMinutes: number, now: Date = new Date()): boolean {
  if (!PENDING_STATUSES.includes(group.membershipStatus)) return false;
  if (!group.membershipLastCheckedAt) return true;
  return now.getTime() - Date.parse(group.membershipLastCheckedAt) >= intervalMinutes * 60_000;
}

/** Är automatiska ansökningar på just nu? Miljön OCH panelens pausknapp måste båda säga ja. */
export function autoJoinActive(envAutoJoin: boolean, settings: Pick<FacebookSettings, "autoJoinPaused">): boolean {
  return envAutoJoin && !settings.autoJoinPaused;
}

// ---------------------------------------------------------------------------
// Kön: i vilken ordning köade grupp-inlägg körs
// ---------------------------------------------------------------------------

/**
 * Ordningen för köade grupp-inlägg, och vilka som får köras NU.
 *
 * Pausen per grupp prövades förr bara när inlägget KÖADES. Svepet köar alla live-möbler mot alla grupper
 * på en gång, så samma grupp kunde få en möbel per skrivpaus — nio annonser i samma grupp på några
 * timmar. Här prövas pausen när inlägget KÖRS, och bara ett inlägg per grupp släpps per varv.
 *
 * Ordningen: möbeln med FÄRST grupper ute först — en ny uppladdning (noll grupper) går före de äldre
 * annonsernas påfyllnad, så varje ny möbel kommer ut i alla sina grupper så fort grupperna tillåter.
 * Sedan köordning. Ren logik, testas.
 */
export function runnableGroupPosts<P extends { listingId: string; groupId: string; queuedAt: string }>(
  queued: P[],
  groups: ReadonlyMap<string, Pick<FacebookGroup, "lastPostedAt" | "postCooldownHours">>,
  publishedPerListing: ReadonlyMap<string, number>,
  opts: { defaultCooldownHours: number; now: number; /** Torrkörning: inget publiceras, så varken paus eller en-per-grupp. */ dryRun?: boolean },
): P[] {
  const ordered = [...queued].sort(
    (a, b) => (publishedPerListing.get(a.listingId) ?? 0) - (publishedPerListing.get(b.listingId) ?? 0) || a.queuedAt.localeCompare(b.queuedAt),
  );
  const taken = new Set<string>();
  const out: P[] = [];
  if (opts.dryRun) return ordered;
  for (const p of ordered) {
    if (taken.has(p.groupId)) continue;
    const g = groups.get(p.groupId);
    const cooldownHours = Math.max(g?.postCooldownHours ?? 0, opts.defaultCooldownHours);
    if (g?.lastPostedAt && opts.now - Date.parse(g.lastPostedAt) < cooldownHours * 3_600_000) continue;
    taken.add(p.groupId);
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Att alltid nå alla grupper: det som inte blev av ställs i kö igen
// ---------------------------------------------------------------------------

/** Så länge en okänd skrivning (UNVERIFIED_WRITE) pausar HELA gruppen. Paret annons × grupp spärras av sin egen post. */
export const UNVERIFIED_GROUP_PAUSE_HOURS = 48;
/** Väntan efter ett fel innan svepningen provar igen, och hur många gånger den gör det. */
export const AUTO_RETRY_AFTER_HOURS = 6;
export const MAX_AUTO_RETRIES = 3;

/**
 * Grupper som inte ska få något nytt inlägg alls: en olöst manuell åtgärd i gruppen. Ett avbrott
 * (kontrollpunkt, begränsning) spärrar tills en människa löst det. En okänd skrivning pausar gruppen
 * UNVERIFIED_GROUP_PAUSE_HOURS — därefter spärrade den förut gruppen för ALLA annonser för alltid
 * (tre av de mest relevanta möbelgrupperna stod spärrade sedan oktober–november, 2026-12-08).
 */
export function blockingGroupIds(
  actions: ReadonlyArray<{ kind: string; at: string; resolvedAt: string | null; context: { groupId?: string } }>,
  now: number,
): Set<string> {
  const ids = new Set<string>();
  for (const a of actions) {
    if (a.resolvedAt || !a.context.groupId) continue;
    if (a.kind === "UNVERIFIED_WRITE" && now - Date.parse(a.at) >= UNVERIFIED_GROUP_PAUSE_HOURS * 3_600_000) continue;
    ids.add(a.context.groupId);
  }
  return ids;
}

export type RetryKind = "WOULD_PUBLISH" | "FAILED";

/**
 * Grupp-poster som ska i kö igen för en live-annons, bara i grupper som urvalet fortfarande vill ha:
 * - WOULD_PUBLISH från en torrkörning i skarpt läge — inget publicerades, men posten räknades som klar.
 * - FAILED där Publicera aldrig trycktes (fas null, ingen adress, inte publicerad) — "Ingen skrivruta",
 *   tidsgränser, utloggad profil. Efter AUTO_RETRY_AFTER_HOURS, högst MAX_AUTO_RETRIES gånger.
 * Aldrig: PUBLISHED, NEEDS_MANUAL_ACTION, och FAILED efter Publicera (t.ex. "Borttagen på Facebook").
 */
export function retryableGroupPublications<
  P extends { groupId: string; status: string; phase: string | null; publishedAt: string | null; facebookPostUrl: string | null; updatedAt: string; autoRetries?: number },
>(pubs: P[], wantedGroupIds: ReadonlySet<string>, opts: { now: number; dryRun: boolean }): Array<{ pub: P; kind: RetryKind }> {
  if (opts.dryRun) return [];
  const out: Array<{ pub: P; kind: RetryKind }> = [];
  for (const p of pubs) {
    if (!wantedGroupIds.has(p.groupId)) continue;
    if (p.status === "WOULD_PUBLISH") out.push({ pub: p, kind: "WOULD_PUBLISH" });
    else if (
      p.status === "FAILED" &&
      (p.phase === null || p.phase === "before_publish") &&
      !p.publishedAt &&
      !p.facebookPostUrl &&
      (p.autoRetries ?? 0) < MAX_AUTO_RETRIES &&
      opts.now - Date.parse(p.updatedAt) >= AUTO_RETRY_AFTER_HOURS * 3_600_000
    )
      out.push({ pub: p, kind: "FAILED" });
  }
  return out;
}
