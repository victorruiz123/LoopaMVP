import { arAnnonssajt, avkodad } from "./referensbild.js";
import { basnamn } from "./storlek.js";

/**
 * Länken under ett modellkort (2026-12-16). Den ska bara finnas när den pekar på RÄTT modell.
 *
 * Felet den ersätter: kort för "Valen 250" och "Valen 330" fick Sweefs Elefanten-sida. Länkvalet (lankbilder.lankarForKort) kastade alla Valen-sidor för dem (kortet "Valen (XL)" har ett kortare namn som ingår i
 * deras), och det som blev kvar var en sida på märkets egen sajt som ingen annan modell gjort anspråk på: Elefanten. pickModelPage tog den, eftersom en sida på märkets sajt ger poäng även utan modellens namn.
 *
 * Reglerna här är därför de omvända: adressen MÅSTE bära modellens egna namn (första ordet, "valen", "elefanten"), annars finns ingen länk. Bland sidorna som gör det väljs den som bäst stämmer med kortets
 * egna tillägg ("250", "XL", "rak - Casual"), och en sida för en ANNAN variant (?v=VAL-4 när kortet är Valen 250) väljs aldrig före modellens egen grundsida. Ren funktion.
 */

const slug = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Modellens eget namn: första ordet i namnet utan storlek ("Valen 250" -> "valen", "Elefanten rak - Casual" -> "elefanten"). Tomt när namnet saknar ett ord på minst tre tecken. */
export function familjeord(model: string): string {
  const ord = slug(basnamn(model)).split(" ").filter(Boolean);
  const forsta = ord[0] ?? "";
  return forsta.length >= 3 && !/^\d+$/.test(forsta) ? forsta : "";
}

/** Orden i modellnamnet utöver det första: det som skiljer ett kort från ett annat av samma modell ("250", "xl", "rak", "casual"). Mått som "cm" räknas inte. */
export function tillagg(model: string): string[] {
  return slug(model)
    .split(" ")
    .slice(1)
    .filter((o) => o !== "" && o !== "cm" && o !== "mm" && o !== "sits");
}

/** Ord som får stå i adressens sista led utan att sidan blir en annan produkt än kortets ("valen", "soffa", "3-sits"). Allt annat ("pre-made", "rak") gör sidan mer specifik än kortet. */
const GENERISKA = new Set(["p", "produkt", "produkter", "product", "products", "soffa", "soffor", "sofa", "sits", "hornsoffa", "divansoffa", "modulsoffa", "stol", "stolar", "bord", "fatolj", "fatoljer", "puff", "puffar"]);

function delar(url: string): { host: string; sokvag: string; fraga: string } | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return { host: u.hostname.replace(/^www\./, "").toLowerCase(), sokvag: slug(avkodad(u.pathname)), fraga: slug(avkodad(u.search)) };
  } catch {
    return null;
  }
}

/** Bär adressens SÖKVÄG modellens eget namn som helt ord? (Värdnamnet räknas inte: "sweef.se" säger inget om vilken modell sidan gäller.) */
export function familjeIAdress(url: string, model: string): boolean {
  const fam = familjeord(model);
  const d = delar(url);
  if (!fam || !d) return false;
  // Hela ordet, eller ordet följt av siffror ("valen250"); aldrig bara ett ord som börjar likadant ("valencia").
  return d.sokvag.split(" ").some((o) => o === fam || new RegExp(`^${fam}\\d+$`).test(o));
}

/**
 * Är adressen modellens RENA grundsida (ingen frågedel, inga siffror, sista ledet bara modellens namn och tillägg)? En sådan sida kan inte vara en annan storleks eller variants sida, så den duger även när
 * kortets namn bär ett mått ("Valen (285 cm) Xl") som adressen aldrig nämner. Sweefs "valen" är en sådan; "valen-pre-made" och "valen?v=VAL-250" är det inte.
 */
export function renFamiljesida(url: string, model: string): boolean {
  const d = delar(url);
  if (!d || !familjeIAdress(url, model) || d.fraga !== "" || /\d/.test(d.sokvag)) return false;
  let sist = "";
  try {
    sist = slug(avkodad(new URL(url).pathname.replace(/\/+$/, "").split("/").pop() ?? ""));
  } catch {
    return false;
  }
  const tillatna = new Set([familjeord(model), ...tillagg(model), ...GENERISKA]);
  return sist.split(" ").filter(Boolean).every((o) => tillatna.has(o));
}

/**
 * Bästa länken åt kortet, eller null. `links`: sidorna AI-läget gav (ofiltrerade). `ledtrad`: länken AI-läget själv kopplade till just det här förslaget, om någon.
 * Poäng: modellens sida är grunden (0). +3 per tillägg som står som eget ord i adressen ("250" i ?v=VAL-250), +2 per tillägg på minst fyra bokstäver vars tre första tecken avslutar en variantkod
 * ("casual" och ?v=ELE-35CAS), +4 för AI-lägets egen koppling. En sida med variantparameter som inte stämmer med något av tilläggen får -2: den visar en annan variant än kortets och går efter grundsidan.
 */
export function kortLank(links: string[], model: string, brand: string, ledtrad: string | null = null): string | null {
  const fam = familjeord(model);
  if (!fam) return null;
  const tillagg_ = tillagg(model);
  const b = slug(brand).replace(/ /g, "");
  const kandidater = [...new Set(links)].filter((u) => /^https?:\/\//i.test(u) && !arAnnonssajt(u) && !/\.(pdf|jpe?g|png|webp|gif)(\?|$)/i.test(u) && familjeIAdress(u, model));
  if (kandidater.length === 0) return null;
  const poang = (u: string): number => {
    const d = delar(u)!;
    const alla = `${d.sokvag} ${d.fraga}`.split(" ").filter(Boolean);
    let p = 0;
    let traff = 0;
    for (const t of tillagg_) {
      if (alla.includes(t)) {
        p += 3;
        traff++;
      } else if (t.length >= 4 && /^[a-z]+$/.test(t) && alla.some((a) => a.length > 3 && a.replace(/^\d+/, "").startsWith(t.slice(0, 3)) && /\d/.test(a))) {
        p += 2;
        traff++;
      }
    }
    if (d.fraga !== "" && traff === 0) p -= 2;
    if (ledtrad && u === ledtrad) p += 4;
    if (renFamiljesida(u, model)) p += 1;
    if (b && d.host.replace(/[^a-z0-9]/g, "").includes(b)) p += 1;
    return p;
  };
  const ranked = kandidater.map((u, i) => ({ u, p: poang(u), i })).sort((x, y) => y.p - x.p || x.i - y.i);
  return ranked[0]?.u ?? null;
}
