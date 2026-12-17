// Moderation of the recipe feed (api/feed.js), used by the admin page (public/admin.html).
// Only accounts whose confirmed email is listed in ADMIN_EMAILS (comma-separated, set on Vercel)
// may call it.
//   me                                   -> { email }   (403 for everyone else)
//   queue                                -> { items }   reported posts and comments, most reported first
//   posts      { query?, status? }       -> { posts }
//   restore    { kind, id }              -> { ok }      shown again; its reports are closed
//   remove     { kind, id }              -> { ok }      a post stays as "removed" so it cannot be published again
//   ban        { authorId }              -> { ok }      the author's posts and comments disappear; they cannot take part
//   unban      { authorId }              -> { ok }
//   log                                  -> { entries }
//   stats                                -> { users, verified, new7, active7, active30, lists, families, posts, devices, push }
//   push                                 -> { enabled, project, devices }   phones registered for push
//   push-test                            -> { enabled, results }   a test notification to the admin's own phones
//   users      { query? }                -> { users }   accounts whose email contains the query
import { HttpError, authenticate, database, json, preflight, readJson, route } from "./_lib.js";
import { authorName, recount, searchFilter } from "./_feed.js";
import { pushEnabled, pushProject, pushToDevices, tokenTail } from "./_push.js";

const DAY = 86_400_000;
const daysAgo = (days) => new Date(Date.now() - days * DAY);
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const time = (date) => (date instanceof Date ? date.getTime() : null);

export function adminEmails() {
  return (process.env.ADMIN_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
}

async function admin(request) {
  const user = await authenticate(request);
  if (!user.emailVerified || !adminEmails().includes(user.email)) throw new HttpError(403, "Нет доступа.");
  return user;
}

async function log(db, user, action, target) {
  await db.collection("modlog").insertOne({ adminEmail: user.email, action, target, at: new Date() });
}

// The comment counts of the posts an author commented on change when the author is (un)banned.
async function recountCommented(db, authorId) {
  for (const postId of await db.collection("comments").distinct("postId", { authorId })) await recount(db, postId);
}

const kindOf = (body) => (body.kind === "comment" ? "comment" : body.kind === "post" ? "post" : null);

async function target(db, body) {
  const kind = kindOf(body);
  const found = kind && typeof body.id === "string" ? await db.collection(kind === "post" ? "posts" : "comments").findOne({ _id: body.id }) : null;
  if (!found) throw new HttpError(404, "Не найдено.");
  return { kind, found, collection: db.collection(kind === "post" ? "posts" : "comments") };
}

async function people(db, ids) {
  const users = await db.collection("users").find({ _id: { $in: [...new Set(ids)] } }, { projection: { email: 1, publicName: 1, banned: 1 } }).toArray();
  return new Map(users.map((user) => [user._id, { name: authorName(user), email: user.email, banned: user.banned === true }]));
}

const postView = (post, authors) => ({
  kind: "post", id: post._id, name: post.name, photo: post.photo ?? null, status: post.status, reports: post.reports,
  likes: post.likes, dislikes: post.dislikes, comments: post.comments, lang: post.lang, createdAt: post.createdAt.getTime(),
  ingredients: post.ingredients.map((ingredient) => ingredient.name), steps: post.steps.map((step) => step.text),
  authorId: post.authorId, author: authors.get(post.authorId) ?? null,
});

const actions = {
  async me(request, body, user) {
    return json(200, { email: user.email });
  },

  async queue(request, body, user, db) {
    const groups = await db.collection("reports").aggregate([
      { $match: { open: true } },
      { $group: { _id: { kind: "$kind", id: "$targetId" }, count: { $sum: 1 }, reasons: { $push: "$reason" }, last: { $max: "$createdAt" } } },
      { $sort: { count: -1, last: -1 } },
      { $limit: 100 },
    ]).toArray();
    const postIds = groups.filter((group) => group._id.kind === "post").map((group) => group._id.id);
    const commentIds = groups.filter((group) => group._id.kind === "comment").map((group) => group._id.id);
    const [posts, comments] = await Promise.all([
      db.collection("posts").find({ _id: { $in: postIds } }).toArray(),
      db.collection("comments").find({ _id: { $in: commentIds } }).toArray(),
    ]);
    const parents = await db.collection("posts").find({ _id: { $in: comments.map((comment) => comment.postId) } }, { projection: { name: 1 } }).toArray();
    const authors = await people(db, [...posts, ...comments].map((entry) => entry.authorId));
    const byId = new Map([...posts.map((post) => [`post:${post._id}`, postView(post, authors)]), ...comments.map((comment) => [`comment:${comment._id}`, {
      kind: "comment", id: comment._id, text: comment.text, status: comment.status, reports: comment.reports, createdAt: comment.createdAt.getTime(),
      postId: comment.postId, postName: parents.find((post) => post._id === comment.postId)?.name ?? "",
      authorId: comment.authorId, author: authors.get(comment.authorId) ?? null,
    }])]);
    const items = groups
      .map((group) => ({ ...byId.get(`${group._id.kind}:${group._id.id}`), openReports: group.count, reasons: group.reasons, lastReport: group.last.getTime() }))
      .filter((item) => item.id);
    return json(200, { items });
  },

  async posts(request, body, user, db) {
    const status = ["visible", "hidden", "removed"].includes(body.status) ? { status: body.status } : {};
    const posts = await db.collection("posts")
      .find({ ...status, ...(typeof body.query === "string" ? searchFilter(body.query.slice(0, 100)) : {}) })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    const authors = await people(db, posts.map((post) => post.authorId));
    return json(200, { posts: posts.map((post) => postView(post, authors)) });
  },

  async restore(request, body, user, db) {
    const { kind, found, collection } = await target(db, body);
    await collection.updateOne({ _id: found._id }, { $set: { status: "visible", reports: 0 }, $unset: { hiddenAt: "" } });
    await db.collection("reports").updateMany({ kind, targetId: found._id }, { $set: { open: false, decision: "restore" } });
    if (kind === "comment") await recount(db, found.postId);
    await log(db, user, "restore", { kind, id: found._id, name: found.name ?? found.text?.slice(0, 80) });
    return json(200, { ok: true });
  },

  async remove(request, body, user, db) {
    const { kind, found, collection } = await target(db, body);
    await collection.updateOne({ _id: found._id }, { $set: { status: "removed", removedAt: new Date() } });
    await db.collection("reports").updateMany({ kind, targetId: found._id }, { $set: { open: false, decision: "remove" } });
    if (kind === "comment") await recount(db, found.postId);
    await log(db, user, "remove", { kind, id: found._id, name: found.name ?? found.text?.slice(0, 80) });
    return json(200, { ok: true });
  },

  async ban(request, body, user, db) {
    const author = typeof body.authorId === "string" ? await db.collection("users").findOne({ _id: body.authorId }, { projection: { email: 1 } }) : null;
    if (!author) throw new HttpError(404, "Не найдено.");
    if (author._id === user._id) throw new HttpError(400, "Нельзя заблокировать себя.");
    await db.collection("users").updateOne({ _id: author._id }, { $set: { banned: true } });
    await Promise.all([
      db.collection("posts").updateMany({ authorId: author._id }, { $set: { authorBanned: true } }),
      db.collection("comments").updateMany({ authorId: author._id }, { $set: { authorBanned: true } }),
      db.collection("reports").updateMany({ authorId: author._id, open: true }, { $set: { open: false, decision: "ban" } }),
    ]);
    await recountCommented(db, author._id);
    await log(db, user, "ban", { authorId: author._id, email: author.email });
    return json(200, { ok: true });
  },

  async unban(request, body, user, db) {
    const author = typeof body.authorId === "string" ? await db.collection("users").findOne({ _id: body.authorId }, { projection: { email: 1 } }) : null;
    if (!author) throw new HttpError(404, "Не найдено.");
    await db.collection("users").updateOne({ _id: author._id }, { $unset: { banned: "" } });
    await Promise.all([
      db.collection("posts").updateMany({ authorId: author._id }, { $unset: { authorBanned: "" } }),
      db.collection("comments").updateMany({ authorId: author._id }, { $unset: { authorBanned: "" } }),
    ]);
    await recountCommented(db, author._id);
    await log(db, user, "unban", { authorId: author._id, email: author.email });
    return json(200, { ok: true });
  },

  async stats(request, body, user, db) {
    const users = db.collection("users");
    const [all, verified, new7, active7, active30, lists, families, posts, devices] = await Promise.all([
      users.countDocuments({}),
      users.countDocuments({ emailVerified: true }),
      users.countDocuments({ createdAt: { $gte: daysAgo(7) } }),
      users.countDocuments({ seenAt: { $gte: daysAgo(7) } }),
      users.countDocuments({ seenAt: { $gte: daysAgo(30) } }),
      db.collection("lists").countDocuments({ "data.deleted": { $ne: true } }),
      db.collection("families").countDocuments({}),
      db.collection("posts").countDocuments({ status: "visible" }),
      db.collection("devices").countDocuments({}),
    ]);
    return json(200, { users: all, verified, new7, active7, active30, lists, families, posts, devices, push: pushEnabled() });
  },

  async push(request, body, user, db) {
    const devices = await db.collection("devices").find({}).sort({ updatedAt: -1 }).limit(100).toArray();
    const owners = await db.collection("users").find({ _id: { $in: [...new Set(devices.map((device) => device.userId))] } }, { projection: { email: 1 } }).toArray();
    const emails = new Map(owners.map((owner) => [owner._id, owner.email]));
    return json(200, {
      enabled: pushEnabled(),
      project: pushProject(),
      devices: devices.map((device) => ({ email: emails.get(device.userId) ?? null, lang: device.lang ?? null, updatedAt: time(device.updatedAt), token: tokenTail(device._id), mine: device.userId === user._id })),
    });
  },

  async "push-test"(request, body, user, db) {
    if (!pushEnabled()) return json(200, { enabled: false, results: [] });
    const devices = await db.collection("devices").find({ userId: user._id }).toArray();
    const results = await pushToDevices(db, devices, { title: "Проверка уведомлений", body: "Если вы это видите, уведомления «Корзины» работают", data: { kind: "test" } });
    const langs = new Map(devices.map((device) => [tokenTail(device._id), device.lang ?? null]));
    await log(db, user, "push-test", { sent: results.filter((result) => result.ok).length, devices: results.length });
    return json(200, { enabled: true, results: results.map((result) => ({ ...result, lang: langs.get(result.token) ?? null })) });
  },

  async users(request, body, user, db) {
    const query = typeof body.query === "string" ? body.query.trim().toLowerCase().slice(0, 100) : "";
    const found = await db.collection("users")
      .find(query ? { email: { $regex: escapeRegex(query) } } : {}, { projection: { email: 1, createdAt: 1, seenAt: 1, emailVerified: 1, googleId: 1, banned: 1 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    const ids = found.map((entry) => entry._id);
    const count = async (collection, field) => new Map((await db.collection(collection).aggregate([
      { $match: { [field]: { $in: ids } } },
      { $unwind: `$${field}` },
      { $match: { [field]: { $in: ids } } },
      { $group: { _id: `$${field}`, n: { $sum: 1 } } },
    ]).toArray()).map((entry) => [entry._id, entry.n]));
    const [lists, devices] = await Promise.all([count("lists", "members"), count("devices", "userId")]);
    return json(200, {
      users: found.map((entry) => ({
        id: entry._id, email: entry.email, createdAt: time(entry.createdAt), seenAt: time(entry.seenAt),
        verified: entry.emailVerified === true, google: Boolean(entry.googleId), banned: entry.banned === true,
        lists: lists.get(entry._id) ?? 0, devices: devices.get(entry._id) ?? 0,
      })),
    });
  },

  async log(request, body, user, db) {
    const entries = await db.collection("modlog").find({}).sort({ at: -1 }).limit(200).toArray();
    return json(200, { entries: entries.map((entry) => ({ admin: entry.adminEmail, action: entry.action, target: entry.target, at: entry.at.getTime() })) });
  },
};

export const OPTIONS = preflight;

export const POST = route(async (request) => {
  const user = await admin(request);
  const body = await readJson(request, 5_000);
  const handler = Object.hasOwn(actions, body.action) ? actions[body.action] : null;
  if (!handler) throw new HttpError(400, "Некорректный запрос.");
  return handler(request, body, user, await database());
});
