// The recipe feed: recipes people published, with votes, comments and reports.
//   list           { query?, category?, sort?, lang?, page?, liked?, have? } -> { posts, more }   (no account needed;
//                  liked: only the posts the user gave a thumbs up, the latest first, in every language;
//                  have: { products, equipment } — "What can I cook?": the recipes that fit, those
//                  needing nothing first, each with `missing`, the ingredients to buy)
//   get            { id }                      -> { post, comments, translatable } (no account needed)
//   translate      { id, lang }                -> { translation: { name, ingredients, steps } }   (api/_translate.js)
//   me                                         -> { name, rulesAccepted, banned }
//   profile        { name, acceptRules }       -> the same as "me"; needed before publishing or commenting
//   publish        { recipeId, recipe, category, lang } -> { post }   one post per recipe; publishing again updates it
//   unpublish      { id }                      -> { ok }
//   vote           { id, value: 1 | -1 | 0 }   -> { likes, dislikes, myVote }
//   comment        { id, text }                -> { comment }
//   delete-comment { id }                      -> { ok }
//   report         { kind: post | comment, id, reason } -> { ok }
//   hide-author    { kind: post | comment, id } -> { ok }   the author's posts and comments stop showing
//   unhide-author  { authorId }                -> { ok }
//   hidden-authors                             -> { authors: [{ id, name }] }
//   mine                                       -> { posts: [{ id, recipeId, status, category, likes, dislikes, comments }] }
//                  the author's own posts with how people rated them   which of the user's recipes are published
// Moderation of what is reported: api/admin.js.
import { HttpError, authenticate, clientAddress, database, json, preflight, readJson, route, takeAttempt, randomToken } from "./_lib.js";
import { translateRecipe, translationEnabled } from "./_translate.js";
import { languageOf } from "./_i18n.js";
import { cleanRecipeContent } from "./_clean.js";
import { cleanEquipment } from "../shared/equipment.js";
import {
  CATEGORIES, LANGUAGES, MAX_HIDDEN_AUTHORS, PAGE_SIZE, QUICK_MINUTES, REPORTS_TO_HIDE, REPORT_REASONS,
  commentView, deletePost, minutesOf, missingFor, namesOf, postCard, postDetails, prefixesOf, productStems, rankOf, recount, searchFilter, searchWords, votesOf,
} from "./_feed.js";

const HOUR = 3600;
const DAY = 24 * HOUR;
const MAX_COMMENT = 500;
const MAX_PAGES = 25;

// The signed-in user when the request has a valid session; the feed can be read without one.
async function optionalUser(request) {
  if (!request.headers.get("authorization")) return null;
  try {
    return await authenticate(request);
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) return null;
    throw error;
  }
}

async function required(request) {
  return authenticate(request);
}

function me(user) {
  return { name: user.publicName ?? "", rulesAccepted: Boolean(user.rulesAcceptedAt), banned: user.banned === true };
}

// Votes, reports, comments and posts come only from accounts with a confirmed email: otherwise
// anyone could make accounts on made-up addresses and, with three reports, hide any recipe or
// pile up likes. (A Google sign-in confirms the address.)
function mustBeConfirmed(user) {
  if (!user.emailVerified) throw new HttpError(403, "Подтвердите почту в настройках, чтобы участвовать в ленте.");
  if (user.banned) throw new HttpError(403, "Вы не можете публиковать в ленте: аккаунт заблокирован модератором.");
}

// Publishing and commenting also need a name to show and agreement with the community rules.
function mustTakePart(user) {
  mustBeConfirmed(user);
  if (!user.publicName || !user.rulesAcceptedAt) throw new HttpError(428, "Укажите имя для ленты и примите правила.");
}

// Reading the feed needs no account, so it is limited per address: a stream of requests (the
// "what can I cook" search looks through hundreds of recipes each time) cannot wear the server out.
async function readingLimit(request) {
  await takeAttempt(`feed-read:${clientAddress(request)}`, 300, 5 * 60);
}

// What a viewer must not see: hidden by reports or removed, by a banned author or by an author
// the viewer hid.
function visibleTo(user) {
  return { status: "visible", authorBanned: { $ne: true }, ...(user?.hiddenAuthors?.length ? { authorId: { $nin: user.hiddenAuthors } } : {}) };
}

async function visiblePost(db, user, id) {
  const post = typeof id === "string" ? await db.collection("posts").findOne({ _id: id }) : null;
  if (!post) throw new HttpError(404, "Рецепт не найден. Возможно, его сняли с публикации.");
  const own = user && post.authorId === user._id;
  if (!own && (post.status !== "visible" || post.authorBanned || user?.hiddenAuthors?.includes(post.authorId))) {
    throw new HttpError(404, "Рецепт не найден. Возможно, его сняли с публикации.");
  }
  return post;
}

async function authorOf(db, kind, id) {
  const collection = kind === "post" ? "posts" : kind === "comment" ? "comments" : null;
  const found = collection && typeof id === "string" ? await db.collection(collection).findOne({ _id: id }, { projection: { authorId: 1, postId: 1 } }) : null;
  if (!found) throw new HttpError(404, kind === "comment" ? "Комментарий не найден." : "Рецепт не найден. Возможно, его сняли с публикации.");
  return found;
}

const actions = {
  async list(request, body, db) {
    await readingLimit(request);
    const user = await optionalUser(request);
    const page = Math.min(Math.max(Math.floor(Number(body.page) || 0), 0), MAX_PAGES);
    const lang = LANGUAGES.includes(body.lang) ? body.lang : body.lang === "all" ? null : languageOf(request);
    const filter = {
      ...visibleTo(user),
      ...(lang ? { lang } : {}),
      ...(body.category === "quick" ? { minutes: { $gt: 0, $lte: QUICK_MINUTES } } : CATEGORIES.includes(body.category) ? { category: body.category } : {}),
      ...(typeof body.query === "string" ? searchFilter(body.query.slice(0, 100)) : {}),
    };
    let found;
    let missing = new Map();
    if (body.have && typeof body.have === "object") {
      const products = Array.isArray(body.have.products) ? body.have.products.filter((product) => typeof product === "string").slice(0, 60).map((product) => product.slice(0, 60)) : [];
      const stems = productStems(products);
      if (!stems.length) throw new HttpError(400, "Добавьте хотя бы один продукт.");
      const equipment = cleanEquipment(body.have.equipment);
      // A recipe that needs equipment the user did not tick is left out; with nothing ticked,
      // equipment does not narrow the choice.
      if (equipment.length) filter.equipment = { $not: { $elemMatch: { $nin: equipment } } };
      // Candidates share a word with the products; the best known ones are looked at first.
      filter.words = { $in: [...new Set(stems.flat().flatMap(prefixesOf))].map((stem) => new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)) };
      const candidates = await db.collection("posts").find(filter).sort({ rank: -1, _id: -1 }).limit(500).toArray();
      const fitting = candidates.map((post) => ({ post, missing: missingFor(post, stems) })).filter((entry) => entry.missing);
      fitting.sort((a, b) => a.missing.length - b.missing.length);
      const pageOf = fitting.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE + 1);
      missing = new Map(pageOf.map((entry) => [entry.post._id, entry.missing]));
      found = pageOf.map((entry) => entry.post);
    } else if (body.liked === true) {
      if (!user) throw new HttpError(401, "Войдите в аккаунт заново.");
      // The latest likes first; the posts found among them keep that order.
      const likes = await db.collection("votes").find({ userId: user._id, value: 1 }, { projection: { postId: 1 } }).sort({ at: -1 }).limit(1000).toArray();
      const order = likes.map((like) => like.postId);
      delete filter.lang;
      const liked = await db.collection("posts").find({ ...filter, _id: { $in: order } }).toArray();
      found = liked.sort((a, b) => order.indexOf(a._id) - order.indexOf(b._id)).slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE + 1);
    } else {
      const order = body.sort === "new" ? { createdAt: -1, _id: -1 } : { rank: -1, _id: -1 };
      found = await db.collection("posts").find(filter).sort(order).skip(page * PAGE_SIZE).limit(PAGE_SIZE + 1).toArray();
    }
    const posts = found.slice(0, PAGE_SIZE);
    const [names, myVotes] = await Promise.all([namesOf(db, posts.map((post) => post.authorId)), votesOf(db, user?._id, posts.map((post) => post._id))]);
    return json(200, { posts: posts.map((post) => ({ ...postCard(post, names, myVotes, user?._id), ...(missing.has(post._id) ? { missing: missing.get(post._id) } : {}) })), more: found.length > PAGE_SIZE && page < MAX_PAGES });
  },

  async get(request, body, db) {
    await readingLimit(request);
    const user = await optionalUser(request);
    const post = await visiblePost(db, user, body.id);
    const comments = await db.collection("comments")
      .find({ postId: post._id, status: "visible", authorBanned: { $ne: true }, ...(user?.hiddenAuthors?.length ? { authorId: { $nin: user.hiddenAuthors } } : {}) })
      .sort({ createdAt: 1 })
      .limit(200)
      .toArray();
    const [names, myVotes] = await Promise.all([namesOf(db, [post.authorId, ...comments.map((comment) => comment.authorId)]), votesOf(db, user?._id, [post._id])]);
    return json(200, { post: postDetails(post, names, myVotes, user?._id), comments: comments.map((comment) => commentView(comment, names, user?._id)), translatable: translationEnabled() });
  },

  // A kept translation is given at once; a new one counts against the person's and the app's limits.
  async translate(request, body, db) {
    if (!translationEnabled()) throw new HttpError(503, "Перевод пока не настроен.");
    if (!LANGUAGES.includes(body.lang)) throw new HttpError(400, "Некорректный запрос.");
    const user = await optionalUser(request);
    const post = await visiblePost(db, user, body.id);
    if (post.lang === body.lang) throw new HttpError(400, "Некорректный запрос.");
    const translations = db.collection("translations");
    const _id = `${post._id}:${body.lang}`;
    const kept = await translations.findOne({ _id });
    if (kept && kept.sourceUpdatedAt >= post.updatedAt.getTime()) return json(200, { translation: { name: kept.name, ingredients: kept.ingredients, steps: kept.steps } });
    await takeAttempt(user ? `translate:${user._id}` : `translate:ip:${clientAddress(request)}`, 40, HOUR);
    await takeAttempt("translate:all", Number(process.env.GEMINI_DAILY_LIMIT) || 800, DAY);
    const translation = await translateRecipe(post, body.lang);
    await translations.replaceOne({ _id }, { postId: post._id, lang: body.lang, sourceUpdatedAt: post.updatedAt.getTime(), ...translation, at: new Date() }, { upsert: true });
    return json(200, { translation });
  },

  async me(request) {
    return json(200, me(await required(request)));
  },

  async profile(request, body, db) {
    const user = await required(request);
    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    if (name.length < 2 || name.length > 40) throw new HttpError(400, "Имя для ленты — от 2 до 40 символов.");
    // The feed never shows an email address, not even one typed as a name.
    if (name.includes("@")) throw new HttpError(400, "Не указывайте почту в имени — его видят все.");
    if (body.acceptRules !== true && !user.rulesAcceptedAt) throw new HttpError(400, "Чтобы публиковать, примите правила ленты.");
    await takeAttempt(`feed-profile:${user._id}`, 20, HOUR);
    const set = { publicName: name, ...(user.rulesAcceptedAt ? {} : { rulesAcceptedAt: new Date() }) };
    await db.collection("users").updateOne({ _id: user._id }, { $set: set });
    return json(200, me({ ...user, ...set }));
  },

  async publish(request, body, db) {
    const user = await required(request);
    mustTakePart(user);
    const recipe = cleanRecipeContent(body.recipe);
    const recipeId = typeof body.recipeId === "string" && body.recipeId.length > 0 && body.recipeId.length <= 100 ? body.recipeId : null;
    if (!recipe || !recipeId) throw new HttpError(400, "Некорректный запрос.");
    if (!recipe.name) throw new HttpError(400, "Дайте рецепту название.");
    if (!recipe.ingredients.length) throw new HttpError(400, "Добавьте в рецепт хотя бы один ингредиент.");
    if (!CATEGORIES.includes(body.category)) throw new HttpError(400, "Выберите, что это за блюдо.");
    if (recipe.photo) {
      const photo = await db.collection("photos").findOne({ _id: recipe.photo }, { projection: { owner: 1 } });
      if (!photo) throw new HttpError(409, "Фото ещё не загрузилось. Попробуйте через минуту.");
      if (photo.owner !== user._id) throw new HttpError(400, "Некорректный запрос.");
    }
    const posts = db.collection("posts");
    const existing = await posts.findOne({ authorId: user._id, recipeId });
    if (existing?.status === "removed") throw new HttpError(403, "Этот рецепт удалён модератором и не может быть опубликован снова.");
    const now = new Date();
    const content = {
      ...recipe,
      lang: LANGUAGES.includes(body.lang) ? body.lang : languageOf(request),
      category: body.category,
      minutes: minutesOf(recipe.steps),
      words: searchWords(recipe),
      updatedAt: now,
    };
    if (existing) {
      await takeAttempt(`feed-update:${user._id}`, 60, DAY);
      await posts.updateOne({ _id: existing._id }, { $set: content, ...(recipe.photo ? {} : { $unset: { photo: "" } }) });
    } else {
      await takeAttempt(`feed-publish:${user._id}`, 20, DAY);
      await posts.insertOne({
        _id: randomToken(16), authorId: user._id, recipeId, ...content,
        likes: 0, dislikes: 0, comments: 0, score: 0, rank: rankOf(0, 0, now), reports: 0, status: "visible", createdAt: now,
      });
    }
    const post = await posts.findOne({ authorId: user._id, recipeId });
    const names = new Map([[user._id, user.publicName]]);
    return json(existing ? 200 : 201, { post: postDetails(post, names, new Map(), user._id) });
  },

  async unpublish(request, body, db) {
    const user = await required(request);
    const post = typeof body.id === "string" ? await db.collection("posts").findOne({ _id: body.id, authorId: user._id }) : null;
    if (!post) throw new HttpError(404, "Рецепт не найден. Возможно, его сняли с публикации.");
    // A post a moderator removed stays (as "removed") so that it cannot simply be published again.
    if (post.status === "removed") return json(200, { ok: true });
    await deletePost(db, post._id);
    return json(200, { ok: true });
  },

  async vote(request, body, db) {
    const user = await required(request);
    mustBeConfirmed(user);
    const value = body.value === 1 || body.value === -1 ? body.value : body.value === 0 ? 0 : null;
    if (value === null) throw new HttpError(400, "Некорректный запрос.");
    const post = await visiblePost(db, user, body.id);
    if (post.authorId === user._id) throw new HttpError(400, "За свой рецепт голосовать нельзя.");
    await takeAttempt(`feed-vote:${user._id}`, 300, HOUR);
    const votes = db.collection("votes");
    const _id = `${post._id}:${user._id}`;
    if (value === 0) await votes.deleteOne({ _id });
    else await votes.updateOne({ _id }, { $set: { postId: post._id, userId: user._id, value, at: new Date() } }, { upsert: true });
    await recount(db, post._id);
    const counted = await db.collection("posts").findOne({ _id: post._id }, { projection: { likes: 1, dislikes: 1 } });
    return json(200, { likes: counted.likes, dislikes: counted.dislikes, myVote: value });
  },

  async comment(request, body, db) {
    const user = await required(request);
    mustTakePart(user);
    const text = typeof body.text === "string" ? body.text.trim().replace(/\n{3,}/g, "\n\n") : "";
    if (!text) throw new HttpError(400, "Напишите комментарий.");
    if (text.length > MAX_COMMENT) throw new HttpError(400, "Комментарий длиннее {max} символов.", { max: MAX_COMMENT });
    const post = await visiblePost(db, user, body.id);
    await takeAttempt(`feed-comment:${user._id}`, 60, HOUR);
    const comment = { _id: randomToken(16), postId: post._id, authorId: user._id, text, status: "visible", reports: 0, createdAt: new Date() };
    await db.collection("comments").insertOne(comment);
    await recount(db, post._id);
    return json(201, { comment: commentView(comment, new Map([[user._id, user.publicName]]), user._id) });
  },

  async "delete-comment"(request, body, db) {
    const user = await required(request);
    const comment = typeof body.id === "string" ? await db.collection("comments").findOne({ _id: body.id, authorId: user._id }) : null;
    if (!comment) throw new HttpError(404, "Комментарий не найден.");
    await Promise.all([db.collection("comments").deleteOne({ _id: comment._id }), db.collection("reports").deleteMany({ kind: "comment", targetId: comment._id })]);
    await recount(db, comment.postId);
    return json(200, { ok: true });
  },

  async report(request, body, db) {
    const user = await required(request);
    mustBeConfirmed(user);
    if (!REPORT_REASONS.includes(body.reason)) throw new HttpError(400, "Выберите причину жалобы.");
    const kind = body.kind === "comment" ? "comment" : "post";
    const target = await authorOf(db, kind, body.id);
    if (target.authorId === user._id) throw new HttpError(400, "На себя пожаловаться нельзя.");
    await takeAttempt(`feed-report:${user._id}`, 30, HOUR);
    const postId = kind === "post" ? body.id : target.postId;
    try {
      await db.collection("reports").insertOne({ _id: `${kind}:${body.id}:${user._id}`, kind, targetId: body.id, postId, authorId: target.authorId, reporterId: user._id, reason: body.reason, open: true, createdAt: new Date() });
    } catch (error) {
      // The same person reporting the same thing again counts once.
      if (error?.code === 11000) return json(200, { ok: true });
      throw error;
    }
    const collection = db.collection(kind === "post" ? "posts" : "comments");
    const counted = await collection.findOneAndUpdate({ _id: body.id }, { $inc: { reports: 1 } }, { returnDocument: "after" });
    // Enough people saw a problem: hidden until a moderator looks (api/admin.js).
    if (counted && counted.reports >= REPORTS_TO_HIDE && counted.status === "visible") {
      await collection.updateOne({ _id: body.id }, { $set: { status: "hidden", hiddenAt: new Date() } });
      if (kind === "comment") await recount(db, postId);
    }
    return json(200, { ok: true });
  },

  async "hide-author"(request, body, db) {
    const user = await required(request);
    const target = await authorOf(db, body.kind === "comment" ? "comment" : "post", body.id);
    if (target.authorId === user._id) throw new HttpError(400, "Себя скрыть нельзя.");
    if ((user.hiddenAuthors?.length ?? 0) >= MAX_HIDDEN_AUTHORS) throw new HttpError(400, "Скрыто слишком много авторов.");
    await db.collection("users").updateOne({ _id: user._id }, { $addToSet: { hiddenAuthors: target.authorId } });
    return json(200, { ok: true });
  },

  async "unhide-author"(request, body, db) {
    const user = await required(request);
    if (typeof body.authorId !== "string") throw new HttpError(400, "Некорректный запрос.");
    await db.collection("users").updateOne({ _id: user._id }, { $pull: { hiddenAuthors: body.authorId } });
    return json(200, { ok: true });
  },

  async mine(request, body, db) {
    const user = await required(request);
    const posts = await db.collection("posts").find({ authorId: user._id }, { projection: { recipeId: 1, status: 1, category: 1, likes: 1, dislikes: 1, comments: 1 } }).toArray();
    return json(200, { posts: posts.map((post) => ({ id: post._id, recipeId: post.recipeId, status: post.status, category: post.category, likes: post.likes, dislikes: post.dislikes, comments: post.comments })) });
  },

  async "hidden-authors"(request, body, db) {
    const user = await required(request);
    const ids = user.hiddenAuthors ?? [];
    const names = await namesOf(db, ids);
    return json(200, { authors: ids.map((id) => ({ id, name: names.get(id) || "" })) });
  },
};

export const OPTIONS = preflight;

export const POST = route(async (request) => {
  const body = await readJson(request, 120_000);
  const handler = Object.hasOwn(actions, body.action) ? actions[body.action] : null;
  if (!handler) throw new HttpError(400, "Некорректный запрос.");
  return handler(request, body, await database());
});
