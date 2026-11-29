// Tests of the server (api/*.js) against a real MongoDB.
// MONGODB_URI must point at a disposable database; without it the tests are skipped.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

const skip = process.env.MONGODB_URI ? false : "MONGODB_URI is not set";
process.env.AUTH_SECRET ??= "test-secret";
process.env.MONGODB_DB = `korzina-test-${Date.now()}`;
process.env.EMAIL_TRANSPORT = "memory";
delete process.env.GOOGLE_CLIENT_ID;

let api;
let db;

before(async () => {
  if (skip) return;
  const [auth, sync, share, photo, familyApi, pricesApi, lib] = await Promise.all([import("../api/auth.js"), import("../api/sync.js"), import("../api/share.js"), import("../api/photo.js"), import("../api/family.js"), import("../api/prices.js"), import("../api/_lib.js")]);
  api = { auth: auth.POST, config: auth.GET, sync: sync.POST, share: share.POST, photoUpload: photo.POST, photoGet: photo.GET, family: familyApi.POST, prices: pricesApi.POST };
  db = await lib.database();
});

after(async () => {
  if (skip) return;
  await db.dropDatabase();
  await db.client.close();
});

// Each test calls from its own address so that the per-address limits do not add up across tests.
let address = 0;
beforeEach(() => {
  address += 1;
  globalThis.korzinaOutbox = [];
});

async function call(handler, body, { token, ip = `198.51.100.${address}` } = {}) {
  const response = await handler(
    new Request("https://korzina.example/api", {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-real-ip": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
}

const auth = (body, options) => call(api.auth, body, options);
const register = async (email, password = "long-enough") => (await auth({ action: "register", email, password })).body;
const lastCode = (to) => /\d{6}/.exec(globalThis.korzinaOutbox.filter((mail) => mail.to === to).at(-1)?.subject ?? "")?.[0];

const item = (id, name, updatedAt, extra = {}) => ({ id, name, quantity: "1", unit: "шт.", category: "Бакалея", note: "", purchased: false, favorite: false, order: 1, updatedAt, ...extra });
const list = (id, name, updatedAt, items = []) => ({ id, name, createdAt: 1, updatedAt, sortMode: "category", items });
const profile = (extra = {}) => ({ stores: [], templates: [], recipes: [], categories: [], settings: { darkMode: false, updatedAt: 0 }, ...extra });

test("registration validates input, refuses a duplicate email and sends a verification code", { skip }, async () => {
  assert.equal((await auth({ action: "register", email: "not-an-email", password: "long-enough" })).status, 400);
  assert.equal((await auth({ action: "register", email: "a@example.com", password: "short" })).status, 400);

  const created = await auth({ action: "register", email: " Anna@Example.com ", password: "long-enough" });
  assert.equal(created.status, 201);
  assert.deepEqual({ ...created.body, token: "…" }, { token: "…", email: "anna@example.com", verified: false, hasPassword: true });
  assert.match(lastCode("anna@example.com"), /^\d{6}$/);

  assert.equal((await auth({ action: "register", email: "anna@example.com", password: "another-pass" })).status, 409);
  assert.deepEqual((await call(api.config)).body, { googleClientId: null, email: true });
});

test("the email address is confirmed with the code, and a wrong code is refused", { skip }, async () => {
  const { token } = await register("boris@example.com");
  assert.equal((await auth({ action: "verify-email", code: "000000" }, { token })).status, 400);
  const verified = await auth({ action: "verify-email", code: lastCode("boris@example.com") }, { token });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.verified, true);
  assert.equal((await auth({ action: "me" }, { token })).body.verified, true);
});

test("the password is stored hashed and wrong passwords lock the account for a while", { skip }, async () => {
  await register("dasha@example.com", "correct-horse");
  const stored = await db.collection("users").findOne({ email: "dasha@example.com" });
  assert.ok(!JSON.stringify(stored).includes("correct-horse"));

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await auth({ action: "login", email: "dasha@example.com", password: `guess-${attempt}-x` })).status, 401);
  }
  assert.equal((await auth({ action: "login", email: "dasha@example.com", password: "correct-horse" }, { ip: "203.0.113.50" })).status, 429);
});

test("a forgotten password is reset with a code from the email, which signs out other devices", { skip }, async () => {
  const { token: oldToken } = await register("egor@example.com", "first-password");
  assert.deepEqual((await auth({ action: "forgot", email: "nobody@example.com" })).body, { ok: true });
  assert.equal((await auth({ action: "forgot", email: "egor@example.com" })).status, 200);
  const code = lastCode("egor@example.com");

  assert.equal((await auth({ action: "reset", email: "egor@example.com", code: "999999", password: "second-password" })).status, 400);
  const reset = await auth({ action: "reset", email: "egor@example.com", code, password: "second-password" });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.verified, true);
  assert.equal((await auth({ action: "reset", email: "egor@example.com", code, password: "third-password" })).status, 400, "a code works once");

  assert.equal((await auth({ action: "me" }, { token: oldToken })).status, 401, "old sessions end");
  assert.equal((await auth({ action: "login", email: "egor@example.com", password: "second-password" })).status, 200);
});

test("changing the password needs the current one", { skip }, async () => {
  const { token } = await register("zhenya@example.com", "first-password");
  assert.equal((await auth({ action: "change-password", current: "wrong-password", password: "second-password" }, { token })).status, 400);
  const changed = await auth({ action: "change-password", current: "first-password", password: "second-password" }, { token });
  assert.equal(changed.status, 200);
  assert.equal((await auth({ action: "me" }, { token })).status, 401);
  assert.equal((await auth({ action: "me" }, { token: changed.body.token })).status, 200);
});

test("Google sign-in is refused until it is configured, and its one-time code needs the right verifier", { skip }, async () => {
  assert.equal((await auth({ action: "google", credential: "anything" })).status, 503);
  const { token } = await register("google@example.com");
  const user = await db.collection("users").findOne({ email: "google@example.com" });
  const verifier = "v".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  await db.collection("handoffs").insertOne({ _id: "one-time", userId: user._id, challenge, expiresAt: new Date(Date.now() + 60_000) });
  assert.equal((await auth({ action: "google-handoff", code: "one-time", verifier: "w".repeat(43) })).status, 400);
  await db.collection("handoffs").insertOne({ _id: "second", userId: user._id, challenge, expiresAt: new Date(Date.now() + 60_000) });
  const handed = await auth({ action: "google-handoff", code: "second", verifier });
  assert.equal(handed.status, 200);
  assert.equal(handed.body.email, "google@example.com");
  assert.ok(token);
});

test("the app can claim its Google sign-in with the verifier when the return link was blocked", { skip }, async () => {
  await register("claim@example.com");
  const user = await db.collection("users").findOne({ email: "claim@example.com" });
  const verifier = "c".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  assert.deepEqual((await auth({ action: "google-handoff-claim", verifier })).body, { pending: true });
  await db.collection("handoffs").insertOne({ _id: "claimed", userId: user._id, challenge, expiresAt: new Date(Date.now() + 60_000) });
  assert.deepEqual((await auth({ action: "google-handoff-claim", verifier: "d".repeat(43) })).body, { pending: true });
  const claimed = await auth({ action: "google-handoff-claim", verifier });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.email, "claim@example.com");
  // One use only: the link that arrives late finds nothing.
  assert.equal((await auth({ action: "google-handoff", code: "claimed", verifier })).status, 400);
  assert.deepEqual((await auth({ action: "google-handoff-claim", verifier })).body, { pending: true });
});

test("lists need a valid session", { skip }, async () => {
  assert.equal((await call(api.sync, { lists: [] })).status, 401);
  assert.equal((await call(api.sync, { lists: [] }, { token: "forged.token" })).status, 401);
});

test("edits made on two devices at once are merged instead of overwritten", { skip }, async () => {
  const { token } = await register("vera@example.com");
  const t = Date.now() - 60_000;
  const base = list("L1", "Дом", t + 10, [item("a", "Хлеб", t + 10), item("b", "Молоко", t + 10)]);
  const first = await call(api.sync, { lists: [base], profile: profile(), since: 0 }, { token });
  assert.equal(first.status, 200);

  // Phone renames the list and buys bread; laptop (still holding the old copy) deletes milk and adds eggs.
  const phone = { ...base, name: "Дом и дача", updatedAt: t + 20, items: [item("a", "Хлеб", t + 21, { purchased: true }), item("b", "Молоко", t + 10)] };
  const laptop = { ...base, items: [item("a", "Хлеб", t + 10), item("b", "Молоко", t + 22, { deleted: true }), item("c", "Яйца", t + 23)] };
  await call(api.sync, { lists: [phone], profile: null, since: first.body.now }, { token });
  const merged = await call(api.sync, { lists: [laptop], profile: null, since: 0 }, { token });
  const saved = merged.body.lists.find((entry) => entry.id === "L1");
  assert.equal(saved.name, "Дом и дача");
  assert.deepEqual(
    Object.fromEntries(saved.items.map((entry) => [entry.name, entry.deleted ? "deleted" : entry.purchased ? "bought" : "to buy"])),
    { Хлеб: "bought", Молоко: "deleted", Яйца: "to buy" },
  );

  // Asking only for news returns nothing new until something changes.
  const quiet = await call(api.sync, { lists: [], since: merged.body.now + 60_000 }, { token });
  assert.deepEqual(quiet.body.lists, []);
});

test("the profile (stores, templates, recipes, categories, theme) is merged and kept per account", { skip }, async () => {
  const { token } = await register("gleb@example.com");
  await call(api.sync, { lists: [], profile: profile({ recipes: [{ id: "r1", name: "Борщ", note: "", ingredients: [], updatedAt: 5 }] }), since: 0 }, { token });
  const result = await call(api.sync, { lists: [], profile: profile({ stores: [{ id: "s1", name: "У дома", categoryOrder: ["Напитки"], updatedAt: 6 }], settings: { darkMode: true, updatedAt: 7 } }), since: 0 }, { token });
  assert.deepEqual(result.body.profile.recipes.map((recipe) => recipe.name), ["Борщ"]);
  assert.deepEqual(result.body.profile.stores.map((store) => store.name), ["У дома"]);
  assert.equal(result.body.profile.settings.darkMode, true);
  assert.equal(JSON.stringify(result.body.profile).includes("Борщ"), true);

  const { token: other } = await register("other@example.com");
  assert.deepEqual((await call(api.sync, { lists: [], since: 0 }, { token: other })).body.profile.recipes, []);
});

test("a list is shared through an invitation link, and leaving it stops access", { skip }, async () => {
  const owner = (await register("owner@example.com")).token;
  const guest = (await register("guest@example.com")).token;
  await call(api.sync, { lists: [list("S1", "Семья", 5, [item("x", "Сыр", 5)])], profile: profile(), since: 0 }, { token: owner });

  assert.equal((await call(api.share, { action: "invite", listId: "S1" }, { token: guest })).status, 404, "only members can invite");
  const invite = await call(api.share, { action: "invite", listId: "S1" }, { token: owner });
  assert.match(invite.body.link, /^https:\/\/korzina\.example\/join\?invite=/);
  assert.equal((await call(api.share, { action: "invite", listId: "S1", email: "friend@example.com" }, { token: owner })).status, 403, "unconfirmed senders cannot email");

  const joined = await call(api.share, { action: "join", token: new URL(invite.body.link).searchParams.get("invite") }, { token: guest });
  assert.deepEqual(joined.body, { listId: "S1", name: "Семья" });

  const guestView = await call(api.sync, { lists: [], since: 0 }, { token: guest });
  assert.deepEqual(guestView.body.lists.map((entry) => entry.name), ["Семья"]);
  assert.deepEqual(guestView.body.sharing, { S1: { members: 2, owner: false, family: false } });

  // The guest adds a product; the owner sees it.
  await call(api.sync, { lists: [{ ...guestView.body.lists[0], items: [...guestView.body.lists[0].items, item("y", "Хлеб", 9)] }], since: 0 }, { token: guest });
  const ownerView = await call(api.sync, { lists: [], since: 0 }, { token: owner });
  assert.deepEqual(ownerView.body.lists[0].items.map((entry) => entry.name).sort(), ["Сыр", "Хлеб"]);
  const members = await call(api.share, { action: "members", listId: "S1" }, { token: owner });
  assert.deepEqual(members.body.members.map((member) => member.email).sort(), ["guest@example.com", "owner@example.com"]);

  await call(api.share, { action: "leave", listId: "S1" }, { token: guest });
  const afterLeave = await call(api.sync, { lists: guestView.body.lists, since: 0 }, { token: guest });
  assert.deepEqual(afterLeave.body.revoked, ["S1"]);
  assert.deepEqual(afterLeave.body.lists, []);
});

test("deleting the account removes it and keeps shared lists for the others", { skip }, async () => {
  const owner = (await register("leaving@example.com", "my-password")).token;
  const friend = (await register("staying@example.com")).token;
  await call(api.sync, { lists: [list("D1", "Общий", 5), list("D2", "Личный", 5)], profile: profile(), since: 0 }, { token: owner });
  const invite = await call(api.share, { action: "invite", listId: "D1" }, { token: owner });
  await call(api.share, { action: "join", token: new URL(invite.body.link).searchParams.get("invite") }, { token: friend });

  assert.equal((await auth({ action: "delete-account", password: "wrong-password" }, { token: owner })).status, 400);
  assert.equal((await auth({ action: "delete-account", password: "my-password" }, { token: owner })).status, 200);
  assert.equal((await auth({ action: "login", email: "leaving@example.com", password: "my-password" })).status, 401);
  assert.equal(await db.collection("lists").countDocuments({ _id: "D2" }), 0);
  assert.deepEqual((await call(api.sync, { lists: [], since: 0 }, { token: friend })).body.lists.map((entry) => entry.name), ["Общий"]);
});

test("wrong passwords sent all at once are still limited", { skip }, async () => {
  await register("rush@example.com", "correct-horse");
  const guesses = await Promise.all(
    Array.from({ length: 20 }, (_, index) => auth({ action: "login", email: "rush@example.com", password: `guess-${index}-x` })),
  );
  const checked = guesses.filter((result) => result.status === 401).length;
  assert.ok(checked <= 5, `only 5 passwords may be checked, ${checked} were`);
  assert.equal(guesses.filter((result) => result.status === 429).length, 20 - checked);
});

test("a correct password does not use up the address's attempts", { skip }, async () => {
  await register("often@example.com", "correct-horse");
  for (let attempt = 0; attempt < 35; attempt += 1) {
    assert.equal((await auth({ action: "login", email: "often@example.com", password: "correct-horse" }, { ip: "192.0.2.77" })).status, 200);
  }
});

test("Google sign-in takes over an account whose address was never confirmed", { skip }, async () => {
  // Someone registers with another person's address and a password of their own.
  const squatter = await register("victim@example.com", "squatter-pass");
  const realFetch = globalThis.fetch;
  process.env.GOOGLE_CLIENT_ID = "client-id";
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ aud: "client-id", iss: "accounts.google.com", sub: "g-1", email: "victim@example.com", email_verified: "true", exp: String(Math.floor(Date.now() / 1000) + 600) }));
  try {
    const signedIn = await auth({ action: "google", credential: "token" });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.hasPassword, false);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GOOGLE_CLIENT_ID;
  }
  assert.equal((await auth({ action: "me" }, { token: squatter.token })).status, 401, "the registrant's session ends");
  assert.equal((await auth({ action: "login", email: "victim@example.com", password: "squatter-pass" })).status, 401, "and the password no longer works");
});

test("Google sign-in keeps the password of a confirmed account", { skip }, async () => {
  const { token } = await register("owner-g@example.com", "own-password");
  await auth({ action: "verify-email", code: lastCode("owner-g@example.com") }, { token });
  const realFetch = globalThis.fetch;
  process.env.GOOGLE_CLIENT_ID = "client-id";
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ aud: "client-id", iss: "accounts.google.com", sub: "g-2", email: "owner-g@example.com", email_verified: "true", exp: String(Math.floor(Date.now() / 1000) + 600) }));
  try {
    assert.equal((await auth({ action: "google", credential: "token" })).body.hasPassword, true);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GOOGLE_CLIENT_ID;
  }
  assert.equal((await auth({ action: "me" }, { token })).status, 200);
});

test("changes stamped far in the future cannot win forever", { skip }, async () => {
  const { token } = await register("clock@example.com");
  const future = Date.now() + 365 * 86_400_000;
  const result = await call(api.sync, { lists: [list("C1", "Будущее", future, [item("a", "Хлеб", future)])], profile: null, since: 0 }, { token });
  const saved = result.body.lists.find((entry) => entry.id === "C1");
  const limit = Date.now() + 5 * 60_000;
  assert.ok(saved.updatedAt <= limit && saved.items[0].updatedAt <= limit, "stamps are held to at most 5 minutes ahead");
  // So an edit made a little later wins.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const fixed = await call(api.sync, { lists: [list("C1", "Сейчас", Date.now() + 5 * 60_000 + 5, [])], profile: null, since: 0 }, { token });
  assert.equal(fixed.body.lists.find((entry) => entry.id === "C1").name, "Сейчас");
});

test("removed products never push out live ones, and old removals are forgotten", { skip }, async () => {
  const { token } = await register("churn@example.com");
  const now = Date.now();
  const removed = Array.from({ length: 1500 }, (_, index) => item(`old-${index}`, `Удалён ${index}`, now - 1000, { deleted: true }));
  const ancient = item("ancient", "Давно удалён", now - 90 * 86_400_000, { deleted: true });
  const result = await call(api.sync, { lists: [list("T1", "Много", now, [...removed, ancient, item("live", "Хлеб", now)])], profile: null, since: 0 }, { token });
  const saved = result.body.lists.find((entry) => entry.id === "T1");
  assert.ok(saved.items.some((entry) => entry.id === "live" && !entry.deleted));
  assert.ok(!saved.items.some((entry) => entry.id === "ancient"));
});

const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const photoRequest = (id, { token, body = photoBytes, type = "image/jpeg" } = {}) =>
  new Request(`https://korzina.example/api/photo?id=${id}`, {
    method: body === null ? "GET" : "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === null ? {} : { "Content-Type": type }) },
    body: body === null ? undefined : body,
  });

test("a recipe keeps its steps, timers and photo", { skip }, async () => {
  const { token } = await register("cook@example.com");
  const recipe = {
    id: "r1",
    name: "Плов",
    note: "1. Обжарить\n2. Тушить",
    ingredients: [],
    steps: [{ id: "s1", text: "Обжарить", minutes: 7 }, { id: "s2", text: "Тушить", minutes: 99_999 }, { id: "", text: "без id" }],
    photo: "p".repeat(32),
    updatedAt: Date.now(),
  };
  const result = await call(api.sync, { lists: [], profile: profile({ recipes: [recipe] }), since: 0 }, { token });
  const saved = result.body.profile.recipes[0];
  assert.deepEqual(saved.steps, [{ id: "s1", text: "Обжарить", minutes: 7 }, { id: "s2", text: "Тушить", minutes: 1440 }]);
  assert.equal(saved.photo, "p".repeat(32));
  const bad = await call(api.sync, { lists: [], profile: profile({ recipes: [{ ...recipe, id: "r2", photo: "../etc" }] }), since: 0 }, { token });
  assert.equal(bad.body.profile.recipes.find((entry) => entry.id === "r2").photo, undefined);
});

test("photos are uploaded by their owner, read by id, and limited in size and type", { skip }, async () => {
  const { token } = await register("photo@example.com");
  const { token: other } = await register("photo-other@example.com");
  const id = "a".repeat(32);
  assert.equal((await api.photoUpload(photoRequest(id))).status, 401, "needs a session");
  assert.equal((await api.photoUpload(photoRequest("short", { token }))).status, 400);
  assert.equal((await api.photoUpload(photoRequest(id, { token, type: "text/html" }))).status, 415);
  assert.equal((await api.photoUpload(photoRequest(id, { token, body: new Uint8Array(900_000) }))).status, 413);
  // A page dressed up as an image, and an image of another type than declared, are refused.
  assert.equal((await api.photoUpload(photoRequest(id, { token, body: new TextEncoder().encode("<html><script>alert(1)</script>") }))).status, 415);
  assert.equal((await api.photoUpload(photoRequest(id, { token, type: "image/png" }))).status, 415);
  assert.equal((await api.photoUpload(photoRequest(id, { token }))).status, 201);
  assert.equal((await api.photoUpload(photoRequest(id, { token }))).status, 200, "a retry is fine");
  assert.equal((await api.photoUpload(photoRequest(id, { token: other }))).status, 409, "someone else's id is refused");

  const read = await api.photoGet(photoRequest(id, { body: null }));
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("content-type"), "image/jpeg");
  assert.equal(read.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()), photoBytes);
  assert.equal((await api.photoGet(photoRequest("b".repeat(32), { body: null }))).status, 404);
});

test("photos no recipe uses are removed after a day, and with the account", { skip }, async () => {
  const { token } = await register("tidy@example.com", "tidy-password");
  const used = "u".repeat(32);
  const unused = "x".repeat(32);
  const fresh = "f".repeat(32);
  for (const id of [used, unused, fresh]) await api.photoUpload(photoRequest(id, { token }));
  await db.collection("photos").updateMany({ _id: { $in: [used, unused] } }, { $set: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
  const recipe = { id: "r", name: "Суп", note: "", ingredients: [], steps: [], photo: used, updatedAt: Date.now() };
  await call(api.sync, { lists: [], profile: profile({ recipes: [recipe] }), since: 0 }, { token });
  assert.deepEqual((await db.collection("photos").find({}, { projection: { _id: 1 } }).toArray()).map((photo) => photo._id).filter((id) => [used, unused, fresh].includes(id)).sort(), [fresh, used].sort());

  await auth({ action: "delete-account", password: "tidy-password" }, { token });
  assert.equal(await db.collection("photos").countDocuments({ _id: { $in: [used, fresh] } }), 0);
});

const family = (body, token) => call(api.family, body, { token });
const tokenOf = (link) => new URL(link).searchParams.get("family");

test("a family sees all of each other's lists except personal ones", { skip }, async () => {
  const anna = (await register("anna-f@example.com")).token;
  const boris = (await register("boris-f@example.com")).token;
  const now = Date.now();
  await call(api.sync, { lists: [list("F1", "Продукты", now), { ...list("F2", "Подарок", now), personal: true }], profile: profile(), since: 0 }, { token: anna });

  assert.deepEqual((await family({ action: "get" }, anna)).body, { family: null });
  const { link } = (await family({ action: "invite" }, anna)).body;
  assert.match(link, /\/join\?family=/);
  assert.deepEqual((await family({ action: "preview", token: tokenOf(link) }, boris)).body, { from: "anna-f@example.com", members: 1, already: false });
  assert.equal((await family({ action: "join", token: tokenOf(link) }, boris)).status, 200);

  const members = (await family({ action: "get" }, boris)).body.family.members;
  assert.deepEqual(members.map((member) => [member.email, member.owner, member.you]), [["anna-f@example.com", true, false], ["boris-f@example.com", false, true]]);

  // Boris sees Anna's lists at once, but not the personal one.
  const borisView = await call(api.sync, { lists: [], since: 0 }, { token: boris });
  assert.deepEqual(borisView.body.lists.map((entry) => entry.name), ["Продукты"]);
  assert.deepEqual(borisView.body.sharing.F1, { members: 2, owner: false, family: true });

  // Boris adds a product to it and creates a list; Anna, who last looked before, gets both.
  const annaSince = (await call(api.sync, { lists: [], since: 0 }, { token: anna })).body.now;
  await call(api.sync, { lists: [{ ...borisView.body.lists[0], items: [item("b1", "Хлеб", now + 1)] }, list("F3", "Дача", now)], since: 0 }, { token: boris });
  const annaView = await call(api.sync, { lists: [], since: annaSince }, { token: anna });
  // (Her own lists come too: the server answers with a margin of a few seconds.)
  assert.ok(["Дача", "Продукты"].every((name) => annaView.body.lists.some((entry) => entry.name === name)));
  assert.equal(annaView.body.lists.find((entry) => entry.id === "F1").items[0].name, "Хлеб");

  // Boris can invite an outsider to a family list and sees everyone who has it.
  assert.equal((await call(api.share, { action: "invite", listId: "F1" }, { token: boris })).status, 200);
  const who = await call(api.share, { action: "members", listId: "F1" }, { token: boris });
  assert.deepEqual(who.body.members.map((member) => member.email).sort(), ["anna-f@example.com", "boris-f@example.com"]);
});

test("joining with keepPersonal keeps the newcomer's own lists to themselves, also after the app syncs", { skip }, async () => {
  const lena = (await register("lena-f@example.com")).token;
  const pavel = (await register("pavel-f@example.com")).token;
  const old = Date.now() - 60_000;
  await call(api.sync, { lists: [list("K1", "Ленины старые", old)], profile: profile(), since: 0 }, { token: lena });
  await call(api.sync, { lists: [list("K2", "Павла", old)], profile: profile(), since: 0 }, { token: pavel });
  // Pavel shares a list with Lena on his own; joining must not change his list.
  const shared = await call(api.share, { action: "invite", listId: "K2" }, { token: pavel });
  await call(api.share, { action: "join", token: new URL(shared.body.link).searchParams.get("invite") }, { token: lena });

  const { link } = (await family({ action: "invite" }, pavel)).body;
  assert.equal((await family({ action: "join", token: tokenOf(link), keepPersonal: true }, lena)).status, 200);

  // Lena's app sends its older copy without the flag: the server's newer one wins.
  const lenaView = await call(api.sync, { lists: [list("K1", "Ленины старые", old)], since: 0 }, { token: lena });
  assert.equal(lenaView.body.lists.find((entry) => entry.id === "K1").personal, true);
  assert.equal(lenaView.body.lists.find((entry) => entry.id === "K2").personal, undefined);
  // Pavel, now in her family, does not see her old list.
  const pavelView = await call(api.sync, { lists: [], since: 0 }, { token: pavel });
  assert.deepEqual(pavelView.body.lists.map((entry) => entry.id), ["K2"]);
});

test("leaving a family takes the access away on both sides", { skip }, async () => {
  const vera = (await register("vera-f@example.com")).token;
  const gleb = (await register("gleb-f@example.com")).token;
  const now = Date.now();
  await call(api.sync, { lists: [list("G1", "Верин", now)], profile: profile(), since: 0 }, { token: vera });
  await call(api.sync, { lists: [list("G2", "Глебов", now)], profile: profile(), since: 0 }, { token: gleb });
  await family({ action: "join", token: tokenOf((await family({ action: "invite" }, vera)).body.link) }, gleb);
  assert.deepEqual((await call(api.sync, { lists: [], since: 0 }, { token: gleb })).body.lists.map((entry) => entry.id).sort(), ["G1", "G2"]);

  await family({ action: "leave" }, gleb);
  // Only checking for news, each device still learns which of its lists it lost.
  const glebView = await call(api.sync, { lists: [], known: ["G1", "G2"], since: 0 }, { token: gleb });
  assert.deepEqual(glebView.body.revoked, ["G1"]);
  assert.deepEqual(glebView.body.lists.map((entry) => entry.id), ["G2"]);
  assert.deepEqual((await call(api.sync, { lists: [], known: ["G1", "G2"], since: 0 }, { token: vera })).body.revoked, ["G2"]);
  assert.equal((await family({ action: "get" }, vera)).body.family.members.length, 1);
});

test("an account is in one family at a time, and the creator can take people out", { skip }, async () => {
  const one = (await register("one-f@example.com")).token;
  const two = (await register("two-f@example.com")).token;
  const other = (await register("other-f@example.com")).token;
  await family({ action: "join", token: tokenOf((await family({ action: "invite" }, one)).body.link) }, two);
  const elsewhere = (await family({ action: "invite" }, other)).body.link;
  assert.equal((await family({ action: "join", token: tokenOf(elsewhere) }, two)).status, 409);
  assert.equal((await call(api.share, { action: "join", token: tokenOf(elsewhere) }, { token: two })).status, 404, "a family link is not a list link");

  assert.equal((await family({ action: "remove", email: "one-f@example.com" }, two)).status, 403, "only the creator removes people");
  assert.equal((await family({ action: "remove", email: "two-f@example.com" }, one)).status, 200);
  assert.equal((await family({ action: "get" }, two)).body.family, null);
  // Now free to join the other family.
  assert.equal((await family({ action: "join", token: tokenOf(elsewhere) }, two)).status, 200);
});

test("a family of one (made by 'start a family and invite', or left by everyone else) does not block joining another", { skip }, async () => {
  const alone = (await register("alone-f@example.com")).token;
  const host = (await register("host-f@example.com")).token;
  const ownLink = (await family({ action: "invite" }, alone)).body.link;
  assert.equal((await family({ action: "get" }, alone)).body.family.members.length, 1);
  const hostLink = (await family({ action: "invite" }, host)).body.link;
  assert.equal((await family({ action: "join", token: tokenOf(hostLink) }, alone)).status, 200);
  assert.deepEqual((await family({ action: "get" }, alone)).body.family.members.map((member) => member.email).sort(), ["alone-f@example.com", "host-f@example.com"]);
  assert.equal((await family({ action: "preview", token: tokenOf(ownLink) }, host)).status, 404, "the dropped family's links stop working");
});

test("a list made personal leaves the family's devices", { skip }, async () => {
  const dad = (await register("dad-f@example.com")).token;
  const kid = (await register("kid-f@example.com")).token;
  const now = Date.now();
  await call(api.sync, { lists: [list("P1", "Сюрприз", now)], profile: profile(), since: 0 }, { token: dad });
  await family({ action: "join", token: tokenOf((await family({ action: "invite" }, dad)).body.link) }, kid);
  assert.deepEqual((await call(api.sync, { lists: [], since: 0 }, { token: kid })).body.lists.map((entry) => entry.id), ["P1"]);
  await call(api.sync, { lists: [{ ...list("P1", "Сюрприз", now + 5), personal: true }], since: 0 }, { token: dad });
  const kidView = await call(api.sync, { lists: [], known: ["P1"], since: 0 }, { token: kid });
  assert.deepEqual(kidView.body.revoked, ["P1"]);
  assert.deepEqual(kidView.body.lists, []);
});

test("the server answers in the app's language", { skip }, async () => {
  const ask = (lang) =>
    api.auth(new Request("https://korzina.example/api", { method: "POST", headers: { "x-real-ip": `198.51.100.${address}`, ...(lang ? { "x-lang": lang } : {}) }, body: JSON.stringify({ action: "register", email: "bad", password: "long-enough" }) })).then((response) => response.json());
  assert.equal((await ask("en")).error, "Enter a valid email address.");
  assert.equal((await ask("ro")).error, "Introduceți o adresă de e-mail validă.");
  assert.equal((await ask()).error, "Укажите корректный адрес почты.");

  // Placeholders are filled in every language.
  await register("lang@example.com", "right-password");
  for (let attempt = 0; attempt < 5; attempt += 1) await auth({ action: "login", email: "lang@example.com", password: `wrong-${attempt}-xx` });
  const blocked = await api.auth(new Request("https://korzina.example/api", { method: "POST", headers: { "x-real-ip": "203.0.113.9", "x-lang": "en" }, body: JSON.stringify({ action: "login", email: "lang@example.com", password: "right-password" }) }));
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /^Too many attempts\. Try again in \d+ min\.$/);
});

test("list items get Linella's prices: the median of the best-fitting products", { skip }, async () => {
  assert.deepEqual((await call(api.prices, { names: ["Молоко"] })).body, { store: "linella", updatedAt: null, prices: {} }, "nothing before the first crawl");
  const product = (id, ru, ro, price, extra = {}) => ({ _id: `linella:${id}`, store: "linella", name: { ru, ro }, url: { ru: `https://linella.md/ru/${id}/`, ro: `https://linella.md/${id}/` }, search: `${ru} ${ro}`.toLowerCase(), price, inStock: true, available: true, ...extra });
  await db.collection("prices").insertMany([
    product("m1", "Молоко 2.5% 1л JLC", "Lapte 2.5% 1l JLC", 1799),
    product("m2", "Молоко 3.5% 930мл CASUTA MEA", "Lapte 3.5% 930ml CASUTA MEA", 2399),
    product("m3", "Молоко UHT 3.2% 1л MLEKOVITA", "Lapte UHT 3.2% 1l MLEKOVITA", 3399),
    product("m4", "Шоколад молочный 90г MILKA", "Ciocolată cu lapte 90g MILKA", 2999),
    product("m5", "Молоко миндальное 1л", "Lapte de migdale 1l", 4799, { inStock: false }),
    product("c1", "Сыр Салями 45%, кг LATTI", "Cașcaval Salami 45%, kg LATTI", 8000, { perKg: 15999, step: "за 500 г" }),
    product("old", "Молоко старое", "Lapte vechi", 100, { available: false }),
  ]);
  await db.collection("priceRuns").insertOne({ store: "linella", ok: true, startedAt: new Date(), finishedAt: new Date(), products: 6, pages: 1 });

  const { body } = await call(api.prices, { names: ["Молоко", "lapte", "Сыр салями", "Молоко деревенское", "Ананасы в коньяке", 42] });
  // Milk in stock: 17.99, 23.99, 33.99 -> 23.99 (the chocolate starts with another word, the almond milk is out of stock).
  assert.equal(body.prices["Молоко"].price, 2399);
  assert.equal(body.prices["Молоко"].name, "Молоко 3.5% 930мл CASUTA MEA");
  assert.equal(body.prices["lapte"].price, 2399, "Romanian names find the same products");
  assert.equal(body.prices["lapte"].url, "https://linella.md/m2/");
  assert.deepEqual({ ...body.prices["Сыр салями"], url: undefined }, { price: 8000, perKg: 15999, step: "за 500 г", name: "Сыр Салями 45%, кг LATTI", url: undefined, matches: 1 });
  assert.equal(body.prices["Молоко деревенское"].price, 2399, "an unknown second word falls back to the first");
  assert.equal(body.prices["Ананасы в коньяке"], null);
  assert.equal(Object.keys(body.prices).length, 5, "only text names are looked up");
  assert.equal((await call(api.prices, { names: "Молоко" })).status, 400);
});
