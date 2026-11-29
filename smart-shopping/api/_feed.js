// Shared code of the recipe feed (api/feed.js) and its moderation (api/admin.js).
//
// Collections:
//   posts     a published recipe: a copy of one of the author's recipes, one per recipe
//   votes     { _id: "<post>:<user>", value: 1 | -1 }; the post keeps the totals
//   comments  { postId, authorId, text }
//   reports   one per person and reported thing; REPORTS_TO_HIDE of them hide it until a
//             moderator decides
//   modlog    what the moderators did
// The author's name in the feed, their agreement with the rules, the authors they hid and
// whether they were banned live in the user's own document (users).

export const LANGUAGES = ["ru", "en", "ro"];
export const CATEGORIES = ["breakfast", "soup", "main", "salad", "baking", "dessert", "drink", "other"];
export const REPORT_REASONS = ["spam", "abuse", "danger", "adult", "other"];
export const REPORTS_TO_HIDE = 3;
export const PAGE_SIZE = 20;
export const QUICK_MINUTES = 30;
export const MAX_HIDDEN_AUTHORS = 500;

// --- Search ------------------------------------------------------------------------------------

// Lower-case words of a text; "ё" is searched as "е".
export function wordsOf(text) {
  return String(text ?? "")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 2);
}

// The part of a searched word that its other forms share: "курица" finds "курицей" and
// "курицу". Long words lose their last two letters, but never get shorter than four.
export function stemOf(word) {
  return word.length > 5 ? word.slice(0, Math.max(4, word.length - 2)) : word;
}

// What a post is found by: the words of its name and of its ingredients.
export function searchWords(recipe) {
  return [...new Set([...wordsOf(recipe.name), ...recipe.ingredients.flatMap((ingredient) => wordsOf(ingredient.name))])].slice(0, 300);
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The filter for a search query: every word of the query must start one of the post's words.
export function searchFilter(query) {
  const stems = [...new Set(wordsOf(query).map(stemOf))].slice(0, 8);
  return stems.length ? { words: { $all: stems.map((stem) => new RegExp(`^${escapeRegex(stem)}`)) } } : {};
}

// --- What can I cook? ---------------------------------------------------------------------------
//
// The user says which products and which kitchen equipment they have. A recipe fits when it needs
// no equipment they lack, at least one of its ingredients is among their products, and at most
// MAX_MISSING ingredients are not: those are named as what to buy. Salt, water, black pepper and
// cooking oil are taken to be in every kitchen.

export const MAX_MISSING = 2;
const STAPLE_WORDS = new Set([
  "соль", "вода", "перец", "черный", "молотый", "масло", "растительное", "подсолнечное", "оливковое", "по", "вкусу",
  "salt", "water", "pepper", "black", "ground", "oil", "vegetable", "sunflower", "olive", "to", "taste",
  "sare", "apa", "apă", "piper", "negru", "macinat", "măcinat", "ulei", "vegetal", "floarea", "soarelui", "masline", "măsline", "dupa", "după", "gust",
]);
const UNIT_WORDS = new Set(["шт", "кг", "мл", "ст", "ч", "уп", "пачка", "щепотка", "kg", "ml", "pcs", "tbsp", "tsp", "pinch", "buc", "lingura", "lingurita"]);

const ingredientWords = (name) => wordsOf(name).filter((word) => !/\d/.test(word) && !UNIT_WORDS.has(word));

export function isStaple(name) {
  const words = ingredientWords(name);
  return words.length > 0 && words.every((word) => STAPLE_WORDS.has(word));
}

// The user's products as lists of words: "Куриное филе" -> ["куриное", "филе"].
export function productStems(products) {
  return products.map((product) => wordsOf(product)).filter((words) => words.length);
}

// The beginnings an ingredient's word may share with a word the user typed: short words whole
// ("сыр" finds "сырок"), words of 4–5 letters without the last ("яйца" finds "яйцо"), longer ones
// their stem or their first five letters ("картошка" finds "картофель", "курица" does not find
// "куркума").
export function prefixesOf(word) {
  if (word.length <= 3) return [word];
  if (word.length <= 5) return [word.slice(0, -1)];
  return [stemOf(word), word.slice(0, 5)];
}

// An ingredient is at hand when every word of one of the user's products matches one of its words.
export function hasIngredient(name, products) {
  const words = ingredientWords(name);
  return products.some((product) => product.every((typed) => prefixesOf(typed).some((prefix) => words.some((word) => word.startsWith(prefix)))));
}

// What the post still needs from the store; null when it does not fit at all.
export function missingFor(post, stems) {
  let matched = 0;
  const missing = [];
  for (const ingredient of post.ingredients) {
    if (hasIngredient(ingredient.name, stems)) matched += 1;
    else if (!isStaple(ingredient.name)) missing.push(ingredient.name);
  }
  return matched > 0 && missing.length <= MAX_MISSING ? missing : null;
}

// --- Ranking -----------------------------------------------------------------------------------

// "Popular" order: the balance of votes, counted in orders of magnitude, plus the age, so that
// ten times more votes outweigh 12.5 hours of being newer (as on Reddit).
export function rankOf(likes, dislikes, createdAt) {
  const balance = likes - dislikes;
  const order = Math.log10(Math.max(Math.abs(balance), 1));
  return Math.sign(balance) * order + createdAt.getTime() / 1000 / 45_000;
}

export const minutesOf = (steps) => steps.reduce((sum, step) => sum + (step.minutes ?? 0), 0);

// --- What the app gets ------------------------------------------------------------------------

export function authorName(user) {
  return user?.publicName || "";
}

// A post in the feed's list: enough for its card.
export function postCard(post, names, myVotes, viewerId) {
  return {
    id: post._id,
    name: post.name,
    ...(post.photo ? { photo: post.photo } : {}),
    lang: post.lang,
    category: post.category,
    minutes: post.minutes,
    ingredientCount: post.ingredients.length,
    author: names.get(post.authorId) ?? "",
    mine: post.authorId === viewerId,
    likes: post.likes,
    dislikes: post.dislikes,
    comments: post.comments,
    myVote: myVotes.get(post._id) ?? 0,
    createdAt: post.createdAt.getTime(),
    equipment: post.equipment ?? [],
  };
}

// The whole post, for its own screen.
export function postDetails(post, names, myVotes, viewerId) {
  return {
    ...postCard(post, names, myVotes, viewerId),
    recipeId: post.recipeId,
    ingredients: post.ingredients,
    steps: post.steps,
    status: post.status,
    updatedAt: post.updatedAt.getTime(),
  };
}

export function commentView(comment, names, viewerId) {
  return {
    id: comment._id,
    text: comment.text,
    author: names.get(comment.authorId) ?? "",
    mine: comment.authorId === viewerId,
    createdAt: comment.createdAt.getTime(),
  };
}

// Authors' names by id, for showing posts and comments.
export async function namesOf(db, authorIds) {
  const ids = [...new Set(authorIds)];
  if (!ids.length) return new Map();
  const users = await db.collection("users").find({ _id: { $in: ids } }, { projection: { publicName: 1 } }).toArray();
  return new Map(users.map((user) => [user._id, authorName(user)]));
}

export async function votesOf(db, userId, postIds) {
  if (!userId || !postIds.length) return new Map();
  const votes = await db.collection("votes").find({ _id: { $in: postIds.map((id) => `${id}:${userId}`) } }).toArray();
  return new Map(votes.map((vote) => [vote.postId, vote.value]));
}

// --- Upkeep ------------------------------------------------------------------------------------

// Takes a post out of the feed with everything attached to it.
export async function deletePost(db, postId) {
  await Promise.all([
    db.collection("posts").deleteOne({ _id: postId }),
    db.collection("comments").deleteMany({ postId }),
    db.collection("votes").deleteMany({ postId }),
    db.collection("reports").deleteMany({ postId }),
    db.collection("translations").deleteMany({ postId }),
  ]);
}

// Re-counts a post's votes and comments from what is stored, and its place in "Popular".
export async function recount(db, postId) {
  const post = await db.collection("posts").findOne({ _id: postId }, { projection: { createdAt: 1 } });
  if (!post) return;
  const [likes, dislikes, comments] = await Promise.all([
    db.collection("votes").countDocuments({ postId, value: 1 }),
    db.collection("votes").countDocuments({ postId, value: -1 }),
    db.collection("comments").countDocuments({ postId, status: "visible", authorBanned: { $ne: true } }),
  ]);
  await db.collection("posts").updateOne({ _id: postId }, { $set: { likes, dislikes, comments, score: likes - dislikes, rank: rankOf(likes, dislikes, post.createdAt) } });
}

// Everything the account put into the feed, removed with the account (api/auth.js).
export async function removeFeedOf(db, userId) {
  const posts = await db.collection("posts").find({ authorId: userId }, { projection: { _id: 1 } }).toArray();
  for (const post of posts) await deletePost(db, post._id);
  const touched = new Set([
    ...(await db.collection("votes").find({ userId }, { projection: { postId: 1 } }).toArray()).map((vote) => vote.postId),
    ...(await db.collection("comments").find({ authorId: userId }, { projection: { postId: 1 } }).toArray()).map((comment) => comment.postId),
  ]);
  await Promise.all([
    db.collection("votes").deleteMany({ userId }),
    db.collection("comments").deleteMany({ authorId: userId }),
    db.collection("reports").deleteMany({ reporterId: userId }),
  ]);
  for (const postId of touched) await recount(db, postId);
}

// Photos of the account's posts: kept even when the recipe they came from is gone (api/_photos.js).
export async function postPhotosOf(db, userId) {
  const posts = await db.collection("posts").find({ authorId: userId, photo: { $exists: true } }, { projection: { photo: 1 } }).toArray();
  return posts.map((post) => post.photo);
}
