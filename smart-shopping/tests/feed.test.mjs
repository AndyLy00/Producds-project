// Tests of the recipe feed (api/feed.js) and its moderation (api/admin.js) against a real MongoDB.
// MONGODB_URI must point at a disposable database; without it the tests are skipped.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { searchFilter, stemOf, wordsOf } from "../api/_feed.js";

const skip = process.env.MONGODB_URI ? false : "MONGODB_URI is not set";
process.env.AUTH_SECRET ??= "test-secret";
process.env.MONGODB_DB = `korzina-feed-test-${Date.now()}`;
process.env.EMAIL_TRANSPORT = "memory";
process.env.ADMIN_EMAILS = "moder@example.com";
delete process.env.GOOGLE_CLIENT_ID;

let api;
let db;

before(async () => {
  if (skip) return;
  const [auth, feed, admin, photo, sync, lib] = await Promise.all([import("../api/auth.js"), import("../api/feed.js"), import("../api/admin.js"), import("../api/photo.js"), import("../api/sync.js"), import("../api/_lib.js")]);
  api = { auth: auth.POST, feed: feed.POST, admin: admin.POST, photo: photo.POST, sync: sync.POST };
  db = await lib.database();
});

after(async () => {
  if (skip) return;
  await db.dropDatabase();
  await db.client.close();
});

let address = 0;
beforeEach(() => {
  address += 1;
  globalThis.korzinaOutbox = [];
});

async function call(handler, body, { token, lang } = {}) {
  const response = await handler(
    new Request("https://korzina.example/api", {
      method: "POST",
      headers: { "x-real-ip": `198.51.100.${address}`, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lang ? { "X-Lang": lang } : {}) },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
}

let people = 0;
// A signed-in, confirmed account; with `name`, it has also chosen its name and accepted the rules.
async function person(name, email = `person${++people}@example.com`) {
  const created = await call(api.auth, { action: "register", email, password: "long-enough" });
  const code = /\d{6}/.exec(globalThis.korzinaOutbox.filter((mail) => mail.to === email).at(-1).subject)[0];
  const verified = await call(api.auth, { action: "verify-email", code }, { token: created.body.token });
  const token = verified.body.token ?? created.body.token;
  if (name) assert.equal((await call(api.feed, { action: "profile", name, acceptRules: true }, { token })).status, 200);
  return token;
}

// The moderator's account (listed in ADMIN_EMAILS above), made once.
let moderator;
const moder = async () => (moderator ??= await person(undefined, "moder@example.com"));

const feed = (body, options) => call(api.feed, body, options);
const recipe = (name, ingredients = ["Мука 500 г"], steps = [{ id: "s1", text: "Смешать", minutes: 10 }]) => ({
  name,
  ingredients: ingredients.map((line) => ({ name: line, quantity: "1", unit: "шт.", category: "", note: "" })),
  steps,
});
const publish = (token, recipeId, content, extra = {}) => feed({ action: "publish", recipeId, recipe: content, category: "main", lang: "ru", ...extra }, { token });
const listNames = async (body, options) => (await feed({ action: "list", lang: "all", ...body }, options)).body.posts.map((post) => post.name);

test("search words: lower case, ё as е, and the shared part of a word's forms", () => {
  assert.deepEqual(wordsOf("Курица с Картошкой, ёжики!"), ["курица", "картошкой", "ежики"]);
  assert.equal(stemOf("курица"), "кури");
  assert.equal(stemOf("суп"), "суп");
  assert.equal(stemOf("картошкой"), "картошк");
  assert.deepEqual(searchFilter("  "), {});
});

test("taking part needs a confirmed email: unconfirmed accounts cannot vote, report, comment or publish", { skip }, async () => {
  const author = await person("Автор рецепта");
  const id = (await publish(author, "conf", recipe("Компот"))).body.post.id;
  const created = await call(api.auth, { action: "register", email: `unconfirmed${++people}@example.com`, password: "long-enough" });
  const token = created.body.token;
  assert.equal((await feed({ action: "vote", id, value: 1 }, { token })).status, 403);
  assert.equal((await feed({ action: "report", kind: "post", id, reason: "spam" }, { token })).status, 403);
  await feed({ action: "profile", name: "Без почты", acceptRules: true }, { token });
  assert.equal((await feed({ action: "comment", id, text: "Привет" }, { token })).status, 403);
  assert.equal((await publish(token, "x", recipe("Чужое"))).status, 403);
  assert.equal((await feed({ action: "get", id }, { token })).status, 200, "reading is fine");
});

test("reading the feed needs no account; taking part needs a name and the rules", { skip }, async () => {
  assert.equal((await feed({ action: "list" })).status, 200);
  const token = await person();
  assert.deepEqual((await feed({ action: "me" }, { token })).body, { name: "", rulesAccepted: false, banned: false });
  assert.equal((await publish(token, "r1", recipe("Блины"))).status, 428);
  assert.equal((await feed({ action: "profile", name: "a" }, { token })).status, 400);
  assert.equal((await feed({ action: "profile", name: "me@mail.com", acceptRules: true }, { token })).status, 400);
  assert.equal((await feed({ action: "profile", name: "Анна" }, { token })).status, 400, "the rules must be accepted once");
  assert.deepEqual((await feed({ action: "profile", name: "  Анна  К. ", acceptRules: true }, { token })).body, { name: "Анна К.", rulesAccepted: true, banned: false });
  assert.equal((await feed({ action: "profile", name: "Аня" }, { token })).status, 200, "renaming later needs no new agreement");
});

test("publishing a recipe: shown at once, found by its words, updated by publishing again", { skip }, async () => {
  const anna = await person("Анна");
  const created = await publish(anna, "soup-1", recipe("Куриный суп", ["Курица 1 кг", "Картофель 3 шт."], [{ id: "a", text: "Варить", minutes: 40 }]), { category: "soup" });
  assert.equal(created.status, 201);
  assert.equal(created.body.post.author, "Анна");
  assert.equal(created.body.post.minutes, 40);
  assert.ok(!JSON.stringify(created.body).includes("@"), "no email in what the feed shows");

  assert.ok((await listNames({ query: "курицей" })).includes("Куриный суп"), "another form of an ingredient's word");
  assert.ok((await listNames({ query: "КАРТОФ суп" })).includes("Куриный суп"));
  assert.ok(!(await listNames({ query: "рыба" })).includes("Куриный суп"));
  assert.ok((await listNames({ category: "soup" })).includes("Куриный суп"));
  assert.ok(!(await listNames({ category: "quick" })).includes("Куриный суп"), "40 minutes is not quick");
  assert.ok(!(await listNames({ lang: "en" })).includes("Куриный суп"), "another language's feed");
  assert.ok((await listNames({}, { lang: "ru" })).includes("Куриный суп"));

  const updated = await publish(anna, "soup-1", recipe("Куриный суп с лапшой", ["Курица 1 кг", "Лапша"], [{ id: "a", text: "Варить", minutes: 20 }]), { category: "soup" });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.post.id, created.body.post.id, "the same post");
  assert.ok((await listNames({ query: "лапша", category: "quick" })).includes("Куриный суп с лапшой"));

  assert.equal((await publish(anna, "x", recipe(""))).status, 400);
  assert.equal((await publish(anna, "x", recipe("Пусто", []))).status, 400);
  assert.equal((await publish(anna, "x", recipe("Без категории"), { category: "nope" })).status, 400);
  assert.equal((await publish(anna, "x", { ...recipe("С фото"), photo: "a".repeat(32) })).status, 409, "a photo not uploaded yet");
});

test("votes: one per person, changeable, not for one's own recipe; they order Popular", { skip }, async () => {
  const author = await person("Автор");
  const [a, b, c] = [await person(), await person(), await person()];
  const good = (await publish(author, "good", recipe("Хороший пирог"))).body.post.id;
  const plain = (await publish(author, "plain", recipe("Обычный пирог"))).body.post.id;
  assert.equal((await feed({ action: "vote", id: good, value: 1 }, { token: author })).status, 400);
  await feed({ action: "vote", id: good, value: 1 }, { token: a });
  await feed({ action: "vote", id: good, value: 1 }, { token: a });
  assert.deepEqual((await feed({ action: "vote", id: good, value: 1 }, { token: b })).body, { likes: 2, dislikes: 0, myVote: 1 });
  assert.deepEqual((await feed({ action: "vote", id: good, value: -1 }, { token: b })).body, { likes: 1, dislikes: 1, myVote: -1 });
  assert.deepEqual((await feed({ action: "vote", id: good, value: 0 }, { token: b })).body, { likes: 1, dislikes: 0, myVote: 0 });
  await feed({ action: "vote", id: good, value: 1 }, { token: c });
  await feed({ action: "vote", id: plain, value: -1 }, { token: c });
  const popular = await listNames({ query: "пирог" }, { token: a });
  assert.ok(popular.indexOf("Хороший пирог") < popular.indexOf("Обычный пирог"));
  // The author sees how their recipes were rated.
  const mine = (await feed({ action: "mine" }, { token: author })).body.posts;
  assert.deepEqual(mine.map((post) => [post.likes, post.dislikes]).sort(), [[0, 1], [2, 0]]);

  // What the user liked, the latest like first; a vote taken back leaves it.
  assert.deepEqual((await feed({ action: "list", liked: true }, { token: c })).body.posts.map((post) => post.name), ["Хороший пирог"]);
  await feed({ action: "vote", id: plain, value: 1 }, { token: c });
  assert.deepEqual((await feed({ action: "list", liked: true }, { token: c })).body.posts.map((post) => post.name), ["Обычный пирог", "Хороший пирог"]);
  await feed({ action: "vote", id: plain, value: 0 }, { token: c });
  assert.deepEqual((await feed({ action: "list", liked: true }, { token: c })).body.posts.map((post) => post.name), ["Хороший пирог"]);
  assert.equal((await feed({ action: "list", liked: true })).status, 401);
  const seen = (await feed({ action: "get", id: good }, { token: a })).body.post;
  assert.equal(seen.myVote, 1);
  assert.equal(seen.likes, 2);
});

test("comments: need a name, are counted, can be deleted by their author only", { skip }, async () => {
  const author = await person("Повар");
  const post = (await publish(author, "c", recipe("Салат"))).body.post.id;
  const silent = await person();
  assert.equal((await feed({ action: "comment", id: post, text: "Вкусно" }, { token: silent })).status, 428);
  const guest = await person("Гость");
  assert.equal((await feed({ action: "comment", id: post, text: "   " }, { token: guest })).status, 400);
  assert.equal((await feed({ action: "comment", id: post, text: "x".repeat(501) }, { token: guest })).status, 400);
  const comment = (await feed({ action: "comment", id: post, text: "Очень вкусно!" }, { token: guest })).body.comment;
  assert.equal(comment.author, "Гость");
  const read = (await feed({ action: "get", id: post })).body;
  assert.equal(read.post.comments, 1);
  assert.deepEqual(read.comments.map((entry) => entry.text), ["Очень вкусно!"]);
  assert.equal((await feed({ action: "delete-comment", id: comment.id }, { token: author })).status, 404);
  assert.equal((await feed({ action: "delete-comment", id: comment.id }, { token: guest })).status, 200);
  assert.equal((await feed({ action: "get", id: post })).body.post.comments, 0);
});

test("reports: once per person; three hide the post until a moderator restores or removes it", { skip }, async () => {
  const author = await person("Спамер");
  const post = (await publish(author, "spam", recipe("Купи дёшево"))).body.post.id;
  assert.equal((await feed({ action: "report", kind: "post", id: post, reason: "spam" }, { token: author })).status, 400);
  const [a, b, c] = [await person(), await person(), await person()];
  assert.equal((await feed({ action: "report", kind: "post", id: post, reason: "bad" }, { token: a })).status, 400);
  await feed({ action: "report", kind: "post", id: post, reason: "spam" }, { token: a });
  await feed({ action: "report", kind: "post", id: post, reason: "spam" }, { token: a });
  await feed({ action: "report", kind: "post", id: post, reason: "abuse" }, { token: b });
  assert.equal((await feed({ action: "get", id: post })).status, 200, "two people are not enough");
  await feed({ action: "report", kind: "post", id: post, reason: "spam" }, { token: c });
  assert.equal((await feed({ action: "get", id: post })).status, 404);
  assert.equal((await feed({ action: "get", id: post }, { token: author })).body.post.status, "hidden", "the author still sees it");

  const outsider = await person(undefined, "nobody@example.com");
  assert.equal((await call(api.admin, { action: "queue" }, { token: outsider })).status, 403);
  const moderToken = await moder();
  const queue = (await call(api.admin, { action: "queue" }, { token: moderToken })).body.items;
  const item = queue.find((entry) => entry.id === post);
  assert.equal(item.openReports, 3);
  assert.deepEqual(item.reasons.sort(), ["abuse", "spam", "spam"]);
  assert.equal(item.author.name, "Спамер");

  await call(api.admin, { action: "restore", kind: "post", id: post }, { token: moderToken });
  assert.equal((await feed({ action: "get", id: post })).status, 200);
  assert.ok(!(await call(api.admin, { action: "queue" }, { token: moderToken })).body.items.some((entry) => entry.id === post));

  await call(api.admin, { action: "remove", kind: "post", id: post }, { token: moderToken });
  assert.equal((await feed({ action: "get", id: post })).status, 404);
  assert.equal((await publish(author, "spam", recipe("Купи дёшево снова"))).status, 403, "a removed recipe cannot come back");
  const log = (await call(api.admin, { action: "log" }, { token: moderToken })).body.entries;
  assert.deepEqual(log.slice(0, 2).map((entry) => entry.action), ["remove", "restore"]);
});

test("hiding an author and banning one", { skip }, async () => {
  const rude = await person("Грубиян");
  const post = (await publish(rude, "r", recipe("Странный рецепт"))).body.post.id;
  const reader = await person("Читатель");
  await feed({ action: "comment", id: post, text: "Хм" }, { token: reader });
  assert.equal((await feed({ action: "hide-author", kind: "post", id: post }, { token: rude })).status, 400);
  await feed({ action: "hide-author", kind: "post", id: post }, { token: reader });
  assert.ok(!(await listNames({}, { token: reader })).includes("Странный рецепт"));
  assert.ok((await listNames({})).includes("Странный рецепт"), "others still see it");
  const hidden = (await feed({ action: "hidden-authors" }, { token: reader })).body.authors;
  assert.deepEqual(hidden.map((author) => author.name), ["Грубиян"]);
  await feed({ action: "unhide-author", authorId: hidden[0].id }, { token: reader });
  assert.ok((await listNames({}, { token: reader })).includes("Странный рецепт"));

  const moderToken = await moder();
  await call(api.admin, { action: "ban", authorId: hidden[0].id }, { token: moderToken });
  assert.ok(!(await listNames({})).includes("Странный рецепт"));
  assert.equal((await publish(rude, "r2", recipe("Ещё"))).status, 403);
  assert.equal((await feed({ action: "me" }, { token: rude })).body.banned, true);
  await call(api.admin, { action: "unban", authorId: hidden[0].id }, { token: moderToken });
  assert.ok((await listNames({})).includes("Странный рецепт"));
});

test("deleting the account removes its posts, comments and votes; post photos outlive the recipe", { skip }, async () => {
  const leaving = await person("Уходящий");
  const staying = await person("Остающийся");
  const photoId = "p".repeat(32);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const uploaded = await api.photo(new Request(`https://korzina.example/api/photo?id=${photoId}`, { method: "POST", headers: { Authorization: `Bearer ${staying}`, "Content-Type": "image/jpeg" }, body: jpeg }));
  assert.equal(uploaded.status, 201);
  const kept = (await publish(staying, "kept", { ...recipe("Остаётся"), photo: photoId })).body.post.id;
  const gone = (await publish(leaving, "gone", recipe("Уходит"))).body.post.id;
  await feed({ action: "vote", id: kept, value: 1 }, { token: leaving });
  await feed({ action: "comment", id: kept, text: "Пока!" }, { token: leaving });

  // The recipe leaves the profile, and the photo was uploaded long ago: still kept for the post.
  await db.collection("photos").updateOne({ _id: photoId }, { $set: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
  await call(api.sync, { since: 0, lists: [], profile: { stores: [], templates: [], recipes: [], categories: [], settings: { darkMode: false, updatedAt: 0 } } }, { token: staying });
  assert.ok(await db.collection("photos").findOne({ _id: photoId }));

  assert.equal((await call(api.auth, { action: "delete-account", password: "long-enough" }, { token: leaving })).status, 200);
  assert.equal((await feed({ action: "get", id: gone })).status, 404);
  const after = (await feed({ action: "get", id: kept })).body;
  assert.equal(after.post.likes, 0);
  assert.equal(after.post.comments, 0);
  assert.deepEqual(after.comments, []);
});

test("translation: kept per post and language, made again after an edit, refused when it does not fit", { skip }, async () => {
  const author = await person("Повар");
  const id = (await publish(author, "tr", recipe("Борщ", ["Свёкла 2 шт.", "Капуста"], [{ id: "a", text: "Варить час", minutes: 60 }]))).body.post.id;
  assert.equal((await feed({ action: "translate", id, lang: "en" })).status, 503, "no key: not set up");

  const realFetch = globalThis.fetch;
  const sent = [];
  let answer = { name: "Borscht", ingredients: ["Beetroot", "Cabbage"], steps: ["Boil for an hour"] };
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, options);
    sent.push(JSON.parse(options.body).contents[0].parts[0].text);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }), { status: 200 });
  };
  process.env.GEMINI_API_KEY = "test-key";
  try {
    assert.equal((await feed({ action: "get", id })).body.translatable, true);
    const first = await feed({ action: "translate", id, lang: "en" });
    assert.deepEqual(first.body.translation, answer);
    assert.ok(sent[0].includes("Свёкла 2 шт.") && !sent[0].includes("@"), "only the recipe is sent");
    await feed({ action: "translate", id, lang: "en" });
    assert.equal(sent.length, 1, "the kept translation is reused");
    assert.equal((await feed({ action: "translate", id, lang: "ru" })).status, 400, "already in Russian");

    await publish(author, "tr", recipe("Борщ красный", ["Свёкла 2 шт.", "Капуста"], [{ id: "a", text: "Варить час", minutes: 60 }]));
    answer = { name: "Red borscht", ingredients: ["Beetroot"], steps: ["Boil for an hour"] };
    assert.equal((await feed({ action: "translate", id, lang: "en" })).status, 502, "a translation that lost an ingredient is refused");
    answer = { name: "Red borscht", ingredients: ["Beetroot", "Cabbage"], steps: ["Boil for an hour"] };
    assert.equal((await feed({ action: "translate", id, lang: "en" })).body.translation.name, "Red borscht", "made again after the edit");
    assert.equal(sent.length, 3);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});

test("what can I cook: fitting recipes first, what to buy named, equipment the user lacks leaves a recipe out", { skip }, async () => {
  const cook = await person("Хозяйка");
  const lines = (names) => names.map((name) => ({ name, quantity: "1", unit: "шт.", category: "", note: "" }));
  const post = async (id, name, ingredients, equipment = []) => feed({ action: "publish", recipeId: id, category: "main", lang: "ru", recipe: { name, ingredients: lines(ingredients), steps: [], equipment } }, { token: cook });
  await post("c1", "Картофель с курицей", ["Курица", "Картофель", "Соль", "Масло растительное"], ["oven"]);
  await post("c2", "Курица с рисом", ["Куриное филе", "Рис", "Лук", "Морковь"], ["frying-pan"]);
  await post("c3", "Торт", ["Мука", "Яйца", "Сахар", "Масло сливочное", "Какао"]);
  // Only this test's recipes: the others in the database may fit too.
  const ours = new Set(["Картофель с курицей", "Курица с рисом", "Торт"]);
  const fit = async (products, equipment = []) => (await feed({ action: "list", lang: "ru", have: { products, equipment } })).body.posts.filter((entry) => ours.has(entry.name)).map((entry) => [entry.name, entry.missing]);

  assert.deepEqual(await fit(["картошка", "курица", "рис"]), [["Картофель с курицей", []], ["Курица с рисом", ["Лук", "Морковь"]]], "staples count as at hand; up to two to buy");
  assert.deepEqual(await fit(["картошка", "курица"]), [["Картофель с курицей", []]], "three to buy (rice, onion, carrot) is too many");
  assert.deepEqual(await fit(["картошка", "курица", "рис"], ["frying-pan"]), [["Курица с рисом", ["Лук", "Морковь"]]], "no oven ticked: the oven recipe is left out");
  assert.deepEqual(await fit(["яйцо"]), [], "a cake missing four things does not fit");
  assert.equal((await feed({ action: "list", have: { products: [" "] } })).status, 400);
  const saved = (await feed({ action: "get", id: (await feed({ action: "list", lang: "ru", query: "торт" })).body.posts[0].id })).body.post;
  assert.deepEqual(saved.equipment, []);
});

test("admin overview, users search and push status", { skip }, async () => {
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  const someone = await person(undefined, "find.me+tag@example.com");
  const moderToken = await moder();
  assert.equal((await call(api.admin, { action: "stats" }, { token: someone })).status, 403);

  const stats = (await call(api.admin, { action: "stats" }, { token: moderToken })).body;
  assert.ok(stats.users >= 2 && stats.verified >= 2 && stats.new7 >= 2);
  assert.ok(stats.active7 >= 2, "signing in counts as a visit");

  const found = (await call(api.admin, { action: "users", query: "Find.Me+tag" }, { token: moderToken })).body.users;
  assert.deepEqual(found.map((entry) => entry.email), ["find.me+tag@example.com"]);
  assert.equal(found[0].verified, true);
  assert.equal(typeof found[0].seenAt, "number");
  assert.equal((await call(api.admin, { action: "users", query: "(" }, { token: moderToken })).status, 200, "regex characters are plain text");

  await call(api.auth, { action: "push-register", token: "phone-token-of-the-moderator-123456" }, { token: moderToken });
  const push = (await call(api.admin, { action: "push" }, { token: moderToken })).body;
  assert.equal(push.enabled, false);
  const mine = push.devices.find((device) => device.email === "moder@example.com");
  assert.equal(mine.token, "…123456");
  assert.equal(mine.mine, true);
  assert.deepEqual((await call(api.admin, { action: "push-test" }, { token: moderToken })).body, { enabled: false, results: [] });
});
