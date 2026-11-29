// State and actions of the recipe feed (server side: api/feed.js). Kept apart from
// useShoppingApp.ts: the feed lives on the server, the rest of the app on the device.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Product, Recipe, RecipeStep } from "../model";
import type { EquipmentId } from "../../shared/equipment.js";
import { newPhotoId, remotePhotoUrl, savePhoto } from "../photos";
import { t } from "../i18n";
import type { Sheet } from "./types";

export const FEED_CATEGORIES = ["breakfast", "soup", "main", "salad", "baking", "dessert", "drink", "other"] as const;
export type FeedCategory = (typeof FEED_CATEGORIES)[number];
export const REPORT_REASONS = ["spam", "abuse", "danger", "adult", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export type FeedSort = "popular" | "new";
export type FeedFilter = "all" | "quick" | FeedCategory;

export type PostCard = {
  id: string; name: string; photo?: string; lang: string; category: FeedCategory; minutes: number; ingredientCount: number;
  author: string; mine: boolean; likes: number; dislikes: number; comments: number; myVote: number; createdAt: number;
  equipment: EquipmentId[];
  // "What can I cook?": the ingredients the user would still have to buy.
  missing?: string[];
};
// What the user has, for "What can I cook?"; kept on the device between visits.
export type Pantry = { products: string[]; equipment: EquipmentId[] };
const PANTRY_KEY = "smart-shopping.pantry.v1";

function readPantry(): Pantry {
  try {
    const saved = JSON.parse(localStorage.getItem(PANTRY_KEY) ?? "null") as Pantry | null;
    if (saved && Array.isArray(saved.products) && Array.isArray(saved.equipment)) return saved;
  } catch {
    // A fresh pantry below.
  }
  return { products: [], equipment: [] };
}

function writePantry(pantry: Pantry) {
  try {
    localStorage.setItem(PANTRY_KEY, JSON.stringify(pantry));
  } catch {
    // Without storage the pantry is only remembered until the app closes.
  }
}
export type PostDetails = PostCard & { recipeId: string; ingredients: Product[]; steps: RecipeStep[]; status: "visible" | "hidden" | "removed"; updatedAt: number };
export type FeedComment = { id: string; text: string; author: string; mine: boolean; createdAt: number };
export type FeedMe = { name: string; rulesAccepted: boolean; banned: boolean };
export type HiddenAuthor = { id: string; name: string };
// A recipe from the feed in the app's language (api/_translate.js).
export type Translation = { name: string; ingredients: string[]; steps: string[] };
// The user's own posts, with how people rated them.
type MyPost = { id: string; recipeId: string; status: string; category: FeedCategory; likes: number; dislikes: number; comments: number };

export function categoryName(category: FeedFilter) {
  switch (category) {
    case "all": return t("Все");
    case "quick": return t("Быстрые");
    case "breakfast": return t("Завтраки");
    case "soup": return t("Супы");
    case "main": return t("Основные");
    case "salad": return t("Салаты");
    case "baking": return t("Выпечка");
    case "dessert": return t("Десерты");
    case "drink": return t("Напитки");
    default: return t("Другое");
  }
}

export function reasonName(reason: ReportReason) {
  switch (reason) {
    case "spam": return t("Спам или реклама");
    case "abuse": return t("Оскорбления или травля");
    case "danger": return t("Опасный или вредный совет");
    case "adult": return t("Непристойное содержание");
    default: return t("Другое");
  }
}

// What the feed needs from the rest of the app. Passed in every render; read through a ref.
type Deps = {
  signedIn: boolean;
  lang: string;
  active: boolean;
  // A screen with the user's own recipes is open: their ratings are fetched again.
  showsOwn: boolean;
  feedCall: <T>(body: Record<string, unknown>) => Promise<T>;
  flush: () => Promise<unknown>;
  notify: (text: string) => void;
  openSheet: (sheet: Sheet) => void;
  closeSheet: () => void;
  run: (action: () => Promise<unknown>, done?: () => void) => Promise<void>;
  askToSignIn: (message: string) => void;
  saveRecipe: (recipe: Recipe) => void;
  addToSomeList: (title: string, products: Product[]) => void;
  createId: () => string;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : t("Что-то пошло не так. Попробуйте ещё раз."));
const isStatus = (error: unknown, status: number) => typeof error === "object" && error !== null && (error as { status?: number }).status === status;

export function useFeed(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const { signedIn, lang, active, showsOwn } = deps;

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [sort, setSort] = useState<FeedSort>("popular");
  const [allLanguages, setAllLanguages] = useState(false);
  // Only the recipes the user liked (needs an account).
  const [liked, setLiked] = useState(false);
  // "What can I cook?": the pantry being edited, and whether the feed is showing what fits it.
  const [pantry, setPantryState] = useState<Pantry>(readPantry);
  const [cooking, setCooking] = useState(false);
  // The latest pantry at once, for "Find recipes" pressed right after typing a product.
  const pantryRef = useRef(pantry);
  const setPantry = (update: (previous: Pantry) => Pantry) => {
    const next = update(pantryRef.current);
    pantryRef.current = next;
    writePantry(next);
    setPantryState(next);
  };
  const [posts, setPosts] = useState<PostCard[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pageRef = useRef(0);
  // Only the answer to the latest request is shown.
  const requestRef = useRef(0);

  const [openId, setOpenId] = useState<string | null>(null);
  const [post, setPost] = useState<PostDetails | null>(null);
  const [comments, setComments] = useState<FeedComment[]>([]);
  const [postError, setPostError] = useState("");
  const [commentText, setCommentText] = useState("");
  const [sending, setSending] = useState(false);
  // The server can translate (it has a Gemini key); the translation of the open post, if asked.
  const [translatable, setTranslatable] = useState(false);
  const [translation, setTranslation] = useState<{ postId: string; lang: string; text: Translation } | null>(null);
  const [translating, setTranslating] = useState(false);

  const [me, setMe] = useState<FeedMe | null>(null);
  const [myPosts, setMyPosts] = useState<MyPost[]>([]);
  const [hidden, setHidden] = useState<HiddenAuthor[]>([]);
  const [publishForm, setPublishForm] = useState<{ category: FeedCategory | ""; name: string; agree: boolean }>({ category: "", name: "", agree: false });

  const call = useCallback(<T,>(body: Record<string, unknown>) => depsRef.current.feedCall<T>(body), []);

  const load = useCallback(async (page: number) => {
    const request = ++requestRef.current;
    setLoading(true);
    setError("");
    try {
      const result = await call<{ posts: PostCard[]; more: boolean }>({ action: "list", query: query.trim(), category: filter === "all" ? undefined : filter, sort, lang: allLanguages ? "all" : depsRef.current.lang, page, ...(liked ? { liked: true } : {}), ...(cooking ? { have: pantryRef.current } : {}) });
      if (request !== requestRef.current) return;
      pageRef.current = page;
      setPosts((previous) => (page === 0 ? result.posts : [...previous, ...result.posts.filter((entry) => !previous.some((shown) => shown.id === entry.id))]));
      setMore(result.more);
    } catch (failure) {
      if (request === requestRef.current) setError(errorMessage(failure));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [call, query, filter, sort, allLanguages, liked, cooking]);

  // The feed loads when its tab is open; typing in the search waits for a short pause.
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => void load(0), query ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [active, load, lang, signedIn]);

  // Signing out leaves the liked recipes.
  useEffect(() => { if (!signedIn) setLiked(false); }, [signedIn]);
  function showLiked(on: boolean) {
    if (on && !depsRef.current.signedIn) return depsRef.current.askToSignIn(t("Войдите, чтобы видеть понравившиеся рецепты."));
    setPosts([]);
    setCooking(false);
    setLiked(on);
  }

  // Shows the recipes that fit the pantry; the feed's other filters still apply.
  function cookFromPantry() {
    if (!pantryRef.current.products.length) return depsRef.current.notify(t("Добавьте хотя бы один продукт."));
    depsRef.current.closeSheet();
    setLiked(false);
    setPosts([]);
    // Asked again even when already on, after the pantry changed.
    setCooking(false);
    window.setTimeout(() => setCooking(true));
  }

  function stopCooking() {
    setPosts([]);
    setCooking(false);
  }

  // The ingredients still to buy for a post, as the feed found them.
  const missingOf = (id: string) => posts.find((entry) => entry.id === id)?.missing;

  const loadMore = () => { if (!loading && more) void load(pageRef.current + 1); };
  const refresh = () => void load(0);

  // Who the user is in the feed, and which of their recipes are published.
  const refreshMine = useCallback(async () => {
    if (!depsRef.current.signedIn) {
      setMe(null);
      setMyPosts([]);
      return;
    }
    try {
      const [profile, mine] = await Promise.all([call<FeedMe>({ action: "me" }), call<{ posts: MyPost[] }>({ action: "mine" })]);
      setMe(profile);
      setMyPosts(mine.posts);
    } catch {
      // Shown again on the next try; the feed itself still works.
    }
  }, [call]);
  useEffect(() => { void refreshMine(); }, [signedIn, showsOwn, refreshMine]);

  // --- One post ----------------------------------------------------------------------------------

  const loadPost = useCallback(async (id: string) => {
    setPostError("");
    try {
      const result = await call<{ post: PostDetails; comments: FeedComment[]; translatable?: boolean }>({ action: "get", id });
      setPost(result.post);
      setComments(result.comments);
      setTranslatable(result.translatable === true);
    } catch (failure) {
      setPostError(errorMessage(failure));
    }
  }, [call]);

  function openPost(id: string) {
    commentWaiting.current = false;
    setOpenId(id);
    setPost(null);
    setComments([]);
    setCommentText("");
    void loadPost(id);
  }

  function closePost() {
    commentWaiting.current = false;
    setTranslation(null);
    setOpenId(null);
    setPost(null);
    setComments([]);
  }

  // The open post in the app's language; asking again shows the original.
  async function translate() {
    const { lang: to, notify } = depsRef.current;
    if (!post) return;
    if (translation?.postId === post.id && translation.lang === to) return setTranslation(null);
    setTranslating(true);
    try {
      const result = await call<{ translation: Translation }>({ action: "translate", id: post.id, lang: to });
      setTranslation({ postId: post.id, lang: to, text: result.translation });
    } catch (failure) {
      notify(errorMessage(failure));
    } finally {
      setTranslating(false);
    }
  }

  // Applies new totals to the open post and to its card in the feed.
  function patchPost(id: string, patch: Partial<PostCard>) {
    setPosts((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    setPost((previous) => (previous && previous.id === id ? { ...previous, ...patch } : previous));
  }

  // Pressing the same thumb again takes the vote back.
  async function vote(target: PostCard, value: 1 | -1) {
    const { signedIn: canVote, askToSignIn, notify } = depsRef.current;
    if (!canVote) return askToSignIn(t("Войдите, чтобы оценивать рецепты."));
    if (target.mine) return notify(t("Это ваш рецепт"));
    const next = target.myVote === value ? 0 : value;
    // Shown at once; the server's totals replace the guess.
    const guess = {
      myVote: next,
      likes: target.likes - (target.myVote === 1 ? 1 : 0) + (next === 1 ? 1 : 0),
      dislikes: target.dislikes - (target.myVote === -1 ? 1 : 0) + (next === -1 ? 1 : 0),
    };
    patchPost(target.id, guess);
    try {
      patchPost(target.id, await call<{ likes: number; dislikes: number; myVote: number }>({ action: "vote", id: target.id, value: next }));
    } catch (failure) {
      patchPost(target.id, { myVote: target.myVote, likes: target.likes, dislikes: target.dislikes });
      notify(errorMessage(failure));
    }
  }

  // Taking part (commenting, publishing) first needs a name in the feed and the rules accepted.
  function needsProfile() {
    return !me?.name || !me.rulesAccepted;
  }

  // A comment written before choosing a name goes out once the name is saved.
  const commentWaiting = useRef(false);
  useEffect(() => {
    if (!commentWaiting.current || needsProfile()) return;
    commentWaiting.current = false;
    void sendComment();
  }, [me]);

  async function sendComment() {
    const { signedIn: canComment, askToSignIn, notify, openSheet } = depsRef.current;
    if (!post || !commentText.trim()) return;
    if (!canComment) return askToSignIn(t("Войдите, чтобы комментировать."));
    if (needsProfile()) {
      commentWaiting.current = true;
      return openSheet({ kind: "feed-profile" });
    }
    setSending(true);
    try {
      const { comment } = await call<{ comment: FeedComment }>({ action: "comment", id: post.id, text: commentText });
      setComments((previous) => [...previous, comment]);
      setCommentText("");
      patchPost(post.id, { comments: post.comments + 1 });
    } catch (failure) {
      if (isStatus(failure, 428)) {
        commentWaiting.current = true;
        openSheet({ kind: "feed-profile" });
      } else notify(errorMessage(failure));
    } finally {
      setSending(false);
    }
  }

  function deleteComment(id: string) {
    const { run, closeSheet, notify } = depsRef.current;
    void run(() => call({ action: "delete-comment", id }), () => {
      closeSheet();
      setComments((previous) => previous.filter((comment) => comment.id !== id));
      if (post) patchPost(post.id, { comments: Math.max(0, post.comments - 1) });
      notify(t("Комментарий удалён"));
    });
  }

  function report(kind: "post" | "comment", id: string, reason: ReportReason) {
    const { run, closeSheet, notify, signedIn: canReport, askToSignIn } = depsRef.current;
    if (!canReport) return askToSignIn(t("Войдите, чтобы пожаловаться."));
    void run(() => call({ action: "report", kind, id, reason }), () => {
      closeSheet();
      notify(t("Спасибо! Модераторы посмотрят"));
    });
  }

  function hideAuthor(kind: "post" | "comment", id: string) {
    const { run, closeSheet, notify, signedIn: canHide, askToSignIn } = depsRef.current;
    if (!canHide) return askToSignIn(t("Войдите, чтобы скрывать авторов."));
    void run(() => call({ action: "hide-author", kind, id }), () => {
      closeSheet();
      if (kind === "post") closePost();
      else if (openId) void loadPost(openId);
      refresh();
      notify(t("Автор скрыт. Вернуть его можно в настройках"));
    });
  }

  async function loadHidden() {
    try {
      setHidden((await call<{ authors: HiddenAuthor[] }>({ action: "hidden-authors" })).authors);
    } catch (failure) {
      depsRef.current.notify(errorMessage(failure));
    }
  }

  function unhideAuthor(id: string) {
    void depsRef.current.run(() => call({ action: "unhide-author", authorId: id }), () => {
      setHidden((previous) => previous.filter((author) => author.id !== id));
      refresh();
    });
  }

  // --- The user's own recipes -------------------------------------------------------------------

  const postOf = (recipeId: string) => myPosts.find((entry) => entry.recipeId === recipeId) ?? null;
  // How many thumbs up all the user's recipes got.
  const myLikes = myPosts.reduce((sum, entry) => sum + entry.likes, 0);

  function startPublish(recipe: Recipe) {
    const { signedIn: canPublish, askToSignIn, openSheet } = depsRef.current;
    if (!canPublish) return askToSignIn(t("Войдите, чтобы публиковать рецепты."));
    setPublishForm({ category: postOf(recipe.id)?.category ?? "", name: me?.name ?? "", agree: false });
    openSheet({ kind: "publish", recipeId: recipe.id });
  }

  // Name and rules first (when needed), then the recipe. Photos reach the server with the sync.
  function publish(recipe: Recipe) {
    const { run, closeSheet, notify, flush } = depsRef.current;
    const existing = postOf(recipe.id);
    void run(async () => {
      if (needsProfile()) {
        if (!publishForm.agree && !me?.rulesAccepted) throw new Error(t("Чтобы публиковать, примите правила ленты."));
        setMe(await call<FeedMe>({ action: "profile", name: publishForm.name, acceptRules: true }));
      }
      if (!publishForm.category) throw new Error(t("Выберите, что это за блюдо."));
      await flush();
      const { post: published } = await call<{ post: PostDetails }>({
        action: "publish", recipeId: recipe.id, category: publishForm.category, lang: depsRef.current.lang,
        recipe: { name: recipe.name, ingredients: recipe.ingredients, steps: recipe.steps ?? [], equipment: recipe.equipment ?? [], ...(recipe.photo ? { photo: recipe.photo } : {}) },
      });
      setMyPosts((previous) => [...previous.filter((entry) => entry.recipeId !== recipe.id), { id: published.id, recipeId: recipe.id, status: published.status, category: published.category, likes: published.likes, dislikes: published.dislikes, comments: published.comments }]);
      refresh();
    }, () => {
      closeSheet();
      notify(existing ? t("Рецепт в ленте обновлён") : t("Рецепт опубликован в ленте"));
    });
  }

  function unpublish(recipeId: string) {
    const { run, closeSheet, notify } = depsRef.current;
    const existing = postOf(recipeId);
    if (!existing) return;
    void run(() => call({ action: "unpublish", id: existing.id }), () => {
      setMyPosts((previous) => previous.filter((entry) => entry.recipeId !== recipeId));
      if (openId === existing.id) closePost();
      refresh();
      closeSheet();
      notify(t("Рецепт снят с публикации"));
    });
  }

  function saveProfile(name: string, agree: boolean) {
    const { run, closeSheet, notify } = depsRef.current;
    void run(async () => {
      if (!agree && !me?.rulesAccepted) throw new Error(t("Чтобы публиковать, примите правила ленты."));
      setMe(await call<FeedMe>({ action: "profile", name, acceptRules: true }));
    }, () => {
      closeSheet();
      notify(t("Имя в ленте сохранено"));
    });
  }

  // A copy of the post among the user's own recipes; its photo is copied too, so it stays even
  // if the author takes the post down.
  async function saveToMine(target: PostDetails) {
    const { saveRecipe, createId, notify } = depsRef.current;
    const equipment = target.equipment.length ? { equipment: target.equipment } : {};
    let photo: string | undefined;
    if (target.photo) {
      try {
        const response = await fetch(remotePhotoUrl(target.photo));
        if (response.ok) {
          photo = newPhotoId();
          await savePhoto(photo, await response.blob());
        }
      } catch {
        photo = undefined;
      }
    }
    const steps = target.steps.map((step) => ({ ...step, id: createId() }));
    saveRecipe({ id: createId(), name: target.name, note: steps.map((step) => step.text).join("\n"), ingredients: target.ingredients, steps, ...equipment, ...(photo ? { photo } : {}), updatedAt: Date.now() });
    notify(t("Рецепт сохранён в «Мои рецепты»"));
  }

  function toList(target: PostDetails) {
    depsRef.current.addToSomeList(target.name, target.ingredients);
  }

  return {
    query, setQuery, filter, setFilter, sort, setSort, allLanguages, setAllLanguages, liked, showLiked,
    pantry, setPantry, cooking, cookFromPantry, stopCooking, missingOf,
    posts, more, loading, error, loadMore, refresh,
    openId, post, comments, postError, commentText, setCommentText, sending, openPost, closePost,
    translatable, translating, translate, translation: post && translation?.postId === post.id && translation.lang === lang ? translation.text : null, reloadPost: () => openId && void loadPost(openId),
    me, needsProfile, hidden, loadHidden, unhideAuthor, publishForm, setPublishForm, postOf, myLikes, refreshMine,
    vote, sendComment, deleteComment, report, hideAuthor, startPublish, publish, unpublish, saveProfile, saveToMine, toList,
  };
}

export type Feed = ReturnType<typeof useFeed>;
