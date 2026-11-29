// The recipe feed tab: search, collections, and the cards of published recipes
// (state: src/app/useFeed.ts; server: api/feed.js).
import { ChatBubbleIcon, HeartFilledIcon, MagnifyingGlassIcon, ReaderIcon } from "@radix-ui/react-icons";
import { KeyboardInput } from "../mobile";
import { formatMinutes } from "../model";
import { languages, t } from "../i18n";
import { FEED_CATEGORIES, categoryName, type FeedFilter, type PostCard } from "./useFeed";
import { EmptyState, RecipePhoto, ThumbDownIcon, ThumbUpIcon } from "./ui";
import type { ShoppingApp } from "./useShoppingApp";

const FILTERS: FeedFilter[] = ["all", "quick", ...FEED_CATEGORIES];

// "Анна · 25 мин · 6 продуктов"
export function postMeta(post: PostCard) {
  return [post.author, post.minutes ? formatMinutes(post.minutes) : "", t("Продуктов: {count}", { count: post.ingredientCount })].filter(Boolean).join(" · ");
}

export function PostStats({ post }: { post: PostCard }) {
  return (
    <span className="feed-stats">
      <span className={post.myVote === 1 ? "feed-stat-on" : ""}><ThumbUpIcon /> {post.likes}</span>
      <span className={post.myVote === -1 ? "feed-stat-on" : ""}><ThumbDownIcon /> {post.dislikes}</span>
      <span><ChatBubbleIcon /> {post.comments}</span>
    </span>
  );
}

function FeedCard({ app, post }: { app: ShoppingApp; post: PostCard }) {
  return (
    <button className="feed-card" onClick={() => app.feed.openPost(post.id)}>
      <span className="feed-card-photo">
        <RecipePhoto id={post.photo} className="feed-card-image" fallback={<span className="feed-card-placeholder"><ReaderIcon /></span>} />
        <span className="feed-card-category">{categoryName(post.category)}</span>
      </span>
      <span className="feed-card-body">
        <strong>{post.name}</strong>
        <small>{postMeta(post)}</small>
        <PostStats post={post} />
      </span>
    </button>
  );
}

export function FeedTab({ app }: { app: ShoppingApp }) {
  const { feed, keyboard } = app;
  const searching = feed.query.trim() !== "" || feed.filter !== "all";
  return <>
    <section className="welcome-block compact-welcome feed-welcome">
      <p className="eyebrow">{t("ЛЕНТА РЕЦЕПТОВ")}</p>
      <h1>{t("Что приготовить?")}</h1>
      <p className="welcome-subtitle">{t("Рецепты, которыми делятся другие. Понравился — сохраните себе или добавьте продукты в список.")}</p>
    </section>

    <div className="feed-switch" role="tablist" aria-label={t("Что показать")}>
      <button role="tab" aria-selected={!feed.liked} className={!feed.liked ? "feed-switch-on" : ""} onClick={() => feed.showLiked(false)}>{t("Все рецепты")}</button>
      <button role="tab" aria-selected={feed.liked} className={feed.liked ? "feed-switch-on" : ""} onClick={() => feed.showLiked(true)}><HeartFilledIcon /> {t("Понравились")}</button>
    </div>

    <div className="search-field feed-search"><MagnifyingGlassIcon /><KeyboardInput aria-label={t("Поиск рецептов")} placeholder={t("Блюдо или продукты: курица, рис…")} value={feed.query} onChange={(event) => feed.setQuery(event.target.value)} onBlur={() => keyboard.hide()} enterKeyHint="search" /></div>

    <div className="feed-chips" aria-label={t("Подборки")}>
      {FILTERS.map((filter) => <button key={filter} type="button" className={`chip-button ${feed.filter === filter ? "chip-on" : ""}`} onClick={() => feed.setFilter(filter)}>{categoryName(filter)}</button>)}
    </div>

    {!feed.liked && (
      <div className="feed-options">
        <div className="feed-sort" role="radiogroup" aria-label={t("Порядок")}>
          <button role="radio" aria-checked={feed.sort === "popular"} className={feed.sort === "popular" ? "feed-sort-on" : ""} onClick={() => feed.setSort("popular")}>{t("Популярные")}</button>
          <button role="radio" aria-checked={feed.sort === "new"} className={feed.sort === "new" ? "feed-sort-on" : ""} onClick={() => feed.setSort("new")}>{t("Новые")}</button>
        </div>
        <button type="button" className={`chip-button ${feed.allLanguages ? "chip-on" : ""}`} onClick={() => feed.setAllLanguages(!feed.allLanguages)}>{feed.allLanguages ? t("Все языки") : t("Язык: {name}", { name: languages.find((entry) => entry.id === app.lang)?.name ?? app.lang })}</button>
      </div>
    )}

    {feed.error && !feed.posts.length ? (
      <div className="empty-state"><h3>{t("Не удалось загрузить ленту")}</h3><p>{feed.error}</p><button className="primary-button" onClick={feed.refresh}>{t("Повторить")}</button></div>
    ) : feed.posts.length ? (
      <div className="feed-list">
        {feed.posts.map((post) => <FeedCard key={post.id} app={app} post={post} />)}
        {feed.more && <button className="secondary-button feed-more" disabled={feed.loading} onClick={feed.loadMore}>{feed.loading ? t("Загружаем…") : t("Показать ещё")}</button>}
      </div>
    ) : feed.loading ? (
      <div className="feed-list" aria-busy="true">{[0, 1].map((index) => <span key={index} className="feed-card feed-card-skeleton" />)}</div>
    ) : feed.liked ? (
      <EmptyState title={t("Здесь будут рецепты, которые вам понравились")} text={t("Нажмите 👍 у рецепта в ленте, чтобы он появился здесь.")} />
    ) : searching ? (
      <EmptyState title={t("Ничего не нашлось")} text={t("Попробуйте другое слово или уберите подборку.")} />
    ) : (
      <EmptyState title={t("В ленте пока пусто")} text={t("Будьте первым: откройте свой рецепт в «Рецептах» и нажмите «Опубликовать в ленте».")} />
    )}
  </>;
}
