/**
 * Tolkningen av det som lästs av Facebooks sidor. Rena funktioner, verifierade mot den svenska ytan 2026-12-14.
 *
 * PERSONUPPGIFTER: säljarens namn läses aldrig in. Ett gruppinlägg börjar med gruppens namn och författarens namn;
 * de raderna ligger före datumraden och kastas. Kvar blir varan: titel, pris, ort, text, bilder, datum, länk.
 *
 * BARA OFFENTLIGA GRUPPER (förvalet). Ett inlägg i en privat grupp är skrivet för medlemmarna, och att visa det för
 * vem som helst på en webbsida är att bredda publiken. Saknas uppgiften om publik räknas inlägget som privat.
 */

import type { Listing } from "../types.js";

export interface RawCard {
  href: string;
  text: string;
  img: string;
}

export interface RawPost {
  id: string;
  lines: string[];
  imgs: { src: string; w: number }[];
  audience: string[];
}

/** Länskoderna Facebook skriver efter orten, så att ett ortsfilter på "Stockholm" träffar "Älvsjö, AB". */
const COUNTIES: Record<string, string> = {
  AB: "Stockholms län", AC: "Västerbottens län", BD: "Norrbottens län", C: "Uppsala län", D: "Södermanlands län",
  E: "Östergötlands län", F: "Jönköpings län", G: "Kronobergs län", H: "Kalmar län", I: "Gotlands län", K: "Blekinge län",
  M: "Skåne län", N: "Hallands län", O: "Västra Götalands län", S: "Värmlands län", T: "Örebro län", U: "Västmanlands län",
  W: "Dalarnas län", X: "Gävleborgs län", Y: "Västernorrlands län", Z: "Jämtlands län",
};

export function location(raw: string): string | null {
  const s = raw.replace(/^·\s*/, "").trim();
  if (!s) return null;
  const m = s.match(/^(.*),\s*([A-ZÅÄÖ]{1,2})$/);
  if (!m) return s;
  const name = m[1].charAt(0) === m[1].charAt(0).toUpperCase() && m[1] !== m[1].toUpperCase() ? m[1] : m[1].toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
  return COUNTIES[m[2]] ? `${name}, ${COUNTIES[m[2]]}` : name;
}

/** "1 500 kr", "200 KR", "Gratis". Allt annat: null. */
export function price(line: string): number | null {
  const s = line.trim();
  if (/^gratis$/i.test(s)) return 0;
  const m = s.match(/^(\d{1,3}(?:[\s.]\d{3})+|\d+)\s*(kr|sek|:-)$/i);
  return m ? Number(m[1].replace(/[\s.]/g, "")) : null;
}

export function parseMarketplaceCards(cards: RawCard[]): Listing[] {
  const out: Listing[] = [];
  const seen = new Set<string>();
  for (const c of cards) {
    const id = c.href.match(/\/marketplace\/item\/(\d+)/)?.[1];
    if (!id || seen.has(id)) continue;
    const lines = c.text.split("\n").map((l) => l.trim()).filter((l) => l && l !== "·" && !/^nyligen publicerat$/i.test(l));
    const p = lines.findIndex((l) => price(l) !== null);
    if (p < 0) continue;
    // Efter priset kan ett överstruket gammalt pris stå.
    let i = p + 1;
    while (i < lines.length && price(lines[i]) !== null) i++;
    const title = lines[i];
    if (!title || /\bsåld\b/i.test(title)) continue;
    seen.add(id);
    out.push({
      key: `facebook:${id}`,
      source: "facebook",
      url: `https://www.facebook.com/marketplace/item/${id}/`,
      title: title.slice(0, 200),
      description: null,
      priceSek: price(lines[p]),
      shippingSek: null,
      location: lines[i + 1] ? location(lines[i + 1]) : null,
      imageUrls: c.img.startsWith("https://") ? [c.img] : [],
      sellerCondition: null,
      endsAt: null,
      listedAt: null,
      isAuction: false,
    });
  }
  return out;
}

const MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];
const DATE_LINE = new RegExp(`(\\d{1,2}) (${MONTHS.join("|")})(?: (\\d{4}))?(?: kl\\. (\\d{1,2}):(\\d{2}))?`, "i");

function postedAt(line: string, now: number): string | null {
  const m = line.match(DATE_LINE);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase());
  let year = m[3] ? Number(m[3]) : new Date(now).getUTCFullYear();
  let at = Date.UTC(year, month, Number(m[1]), Number(m[4] ?? 12), Number(m[5] ?? 0));
  // Ett datum utan år som ligger i framtiden är från förra året.
  if (!m[3] && at > now + 86_400_000) at = Date.UTC(--year, month, Number(m[1]), 12);
  return new Date(at).toISOString();
}

const NOISE = /^(\+\d+|har|det som finns kvar är|meddelande|visa mer|…\s*visa mer)$/i;

export function parseGroupPosts(posts: RawPost[], opts: { now?: number; maxAgeDays?: number; includePrivate?: boolean } = {}): Listing[] {
  const now = opts.now ?? Date.now();
  const maxAge = (opts.maxAgeDays ?? 60) * 86_400_000;
  const out: Listing[] = [];
  const seen = new Set<string>();

  for (const post of posts) {
    if (!/^\d+$/.test(post.id) || seen.has(post.id)) continue;
    const audience = post.audience.join(" ");
    const isPublic = /offentlig/i.test(audience) && !/privat/i.test(audience);
    if (!isPublic && !opts.includePrivate) continue;

    const lines = post.lines;
    const d = lines.findIndex((l) => l.length < 60 && DATE_LINE.test(l) && /kl\.|^\S*dag\b|^\d{1,2} /i.test(l));
    let p = -1;
    for (let i = Math.max(d + 1, 0); i < lines.length; i++) {
      if (price(lines[i]) !== null) {
        p = i;
        break;
      }
    }
    if (p < 0) continue; // inget säljblock: inlägg utan pris hoppas över
    const hasPlace = lines[p + 1]?.startsWith("·") ?? false;
    const title = lines[hasPlace ? p + 2 : p + 1];
    if (!title || /\((såld|väntande)\)|^såld\b/i.test(title)) continue;

    const listedAt = d >= 0 ? postedAt(lines[d], now) : null;
    if (listedAt && now - new Date(listedAt).getTime() > maxAge) continue;

    // Utan datumrad vet vi inte var författarens namn slutar, och då tas ingen text alls.
    const body = d >= 0 ? lines.slice(d + 1, p).filter((l) => !NOISE.test(l)).join(" ").replace(/…\s*Visa mer/gi, "…").trim() : "";

    seen.add(post.id);
    out.push({
      key: `facebook_grupper:${post.id}`,
      source: "facebook_grupper",
      url: `https://www.facebook.com/commerce/listing/${post.id}/`,
      title: title.slice(0, 200),
      description: body ? body.slice(0, 800) : null,
      priceSek: price(lines[p]),
      shippingSek: null,
      location: hasPlace ? location(lines[p + 1]) : null,
      imageUrls: post.imgs.filter((i) => i.w >= 150 && i.src.startsWith("https://")).map((i) => i.src).slice(0, 5),
      sellerCondition: null,
      endsAt: null,
      listedAt,
      isAuction: false,
    });
  }
  return out;
}
