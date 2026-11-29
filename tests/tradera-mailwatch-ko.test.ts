// ─── Tradera-posten: ett mejl som kraschar stoppar inte kön, och "Alla mail" läses ─────────────
//
// Låtsad Gmail. Det som skyddas: ett Betalt-mejl som kastar tas igen vid nästa hämtning (och mejlen
// efter det väntar), efter tre försök läggs det i posten som misslyckat och kön går vidare — och ett
// mejl som arkiverats ur inkorgen hittas ändå.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.TRADERA_MAIL_DIR = mkdtempSync(path.join(tmpdir(), "loopa-mailko-"));
process.env.OUTBOX_DIR = mkdtempSync(path.join(tmpdir(), "loopa-mailko-outbox-"));
process.env.EMAIL_PROVIDER = "file";
process.env.GMAIL_USER = "test@example.com";
process.env.GMAIL_APP_PASSWORD = "x";
delete process.env.TRADERA_MAIL_MAILBOX;
after(() => {
  for (const d of [process.env.TRADERA_MAIL_DIR!, process.env.OUTBOX_DIR!]) rmSync(d, { recursive: true, force: true });
});

const { pollTraderaMail, listTraderaPost, resetTraderaPost, __sattImapForTest } = await import("../server/src/integrations/tradera/mailwatch.js");

function mejl(uid: number, subject: string): { uid: number; source: Buffer } {
  return {
    uid,
    source: Buffer.from(
      [`From: Tradera <confirmation.noreply@tradera.com>`, `To: test@example.com`, `Subject: ${subject}`, `Message-ID: <m${uid}@tradera.test>`, `Date: ${new Date().toUTCString()}`, "", "Hej!"].join("\r\n"),
    ),
  };
}

const lador: Record<string, { validity: number; mejl: { uid: number; source: Buffer }[] }> = {
  INBOX: { validity: 1, mejl: [] },
  "[Gmail]/All e-post": { validity: 11, mejl: [mejl(100, "Betalt objekt - Testbord (111)"), mejl(101, "Betalt objekt - Teststol (222)")] },
};
let oppnad = "";

function fakeKlient() {
  return {
    mailbox: null as null | { uidValidity: number },
    async connect() {},
    async list() {
      return [{ path: "INBOX", specialUse: "\\Inbox" }, { path: "[Gmail]/All e-post", specialUse: "\\All" }];
    },
    async getMailboxLock(box: string) {
      oppnad = box;
      this.mailbox = { uidValidity: lador[box].validity };
      return { release() {} };
    },
    async search(q: { uid?: string }) {
      const fran = q.uid ? Number(q.uid.split(":")[0]) : 0;
      return lador[oppnad].mejl.map((m) => m.uid).filter((u) => u >= fran);
    },
    async *fetch(uids: number[]) {
      for (const m of lador[oppnad].mejl) if (uids.includes(m.uid)) yield m;
    },
    async logout() {},
    close() {},
  };
}

let kast = true;
const forsok: string[] = [];

test("ett mejl som kastar: tas igen, mejlen efter väntar, efter tre försök går kön vidare", async () => {
  __sattImapForTest(() => fakeKlient() as never, async (mail) => {
    forsok.push(mail.subject);
    if (kast && mail.subject.includes("Testbord")) throw new Error("disken full");
    return { ...mail, loopaId: null, outcome: "noterad", outcomeNote: null };
  });
  resetTraderaPost();

  const r1 = await pollTraderaMail();
  assert.equal(oppnad, "[Gmail]/All e-post", "Alla mail ska läsas, inte INBOX");
  assert.match(r1.error ?? "", /försök 1/);
  assert.deepEqual(forsok, ["Betalt objekt - Testbord (111)"], "stolen ska vänta på bordet");

  await pollTraderaMail();
  const r3 = await pollTraderaMail();
  assert.equal(r3.error, null);
  const { poster } = await listTraderaPost();
  const bord = poster.find((p) => p.subject.includes("Testbord"))!;
  assert.equal(bord.outcome, "betald-fel");
  assert.match(bord.outcomeNote ?? "", /disken full/);
  assert.ok(poster.some((p) => p.subject.includes("Teststol")), "stolen ska ha hanterats efter att vi gav upp på bordet");

  const cursor = JSON.parse(readFileSync(path.join(process.env.TRADERA_MAIL_DIR!, "tradera-post-cursor.json"), "utf-8"));
  assert.equal(cursor.mailbox, "[Gmail]/All e-post");
  assert.equal(cursor.lastUid, 101);
  assert.deepEqual(cursor.fel, {});
});

test("ett fel som går över: andra försöket lyckas, ingenting markeras som misslyckat", async () => {
  lador["[Gmail]/All e-post"].mejl.push(mejl(102, "Betalt objekt - Testbord igen (333)"));
  let gang = 0;
  __sattImapForTest(() => fakeKlient() as never, async (mail) => {
    if (mail.subject.includes("igen") && gang++ === 0) throw new Error("tillfälligt");
    return { ...mail, loopaId: null, outcome: "noterad", outcomeNote: null };
  });
  assert.match((await pollTraderaMail()).error ?? "", /tillfälligt/);
  assert.equal((await pollTraderaMail()).nya, 1);
  const post = (await listTraderaPost()).poster.find((p) => p.subject.includes("igen"))!;
  assert.equal(post.outcome, "noterad");
  __sattImapForTest(null);
});
