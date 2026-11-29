// The recipe feed tab: search, collections, and the cards of published recipes
// (state: src/app/useFeed.ts; server: api/feed.js).
import { ChatBubbleIcon, CheckIcon, ChevronRightIcon, Cross2Icon, HeartFilledIcon, MagicWandIcon, MagnifyingGlassIcon, ReaderIcon } from "@radix-ui/react-icons";
import { Fragment, useEffect, useRef } from "react";
import { KeyboardInput } from "../mobile";
import { useFeedAds } from "../ads";
import { formatMinutes } from "../model";
import { languages, t } from "../i18n";
import { FEED_CATEGORIES, categoryName, type FeedFilter, type PostCard } from "./useFeed";
import { EmptyState, RecipePhoto, ThumbDownIcon, ThumbUpIcon } from "./ui";
import type { ShoppingApp } from "./useShoppingApp";

const FILTERS: FeedFilter[] = ["all", "quick", ...FEED_CATEGORIES];
// An ad after the 6th recipe, then after every 8 more: few enough not to get in the way.
const adAfter = (index: number) => index >= 5 && (index - 5) % 8 === 0;

type NativeFeed = NonNullable<ReturnType<typeof useFeedAds>>;

// The place a native ad is drawn over (src/ads.ts). Its size is fixed so the list never jumps.
function FeedAdSlot({ ads, slotKey }: { ads: NativeFeed; slotKey: string }) {
  const slot = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = slot.current;
    if (!element) return;
    ads.attach(slotKey, element);
    return () => ads.detach(element);
  }, [ads, slotKey]);
  return <div className="feed-ad"><small>{t("Реклама")}</small><div className="feed-ad-slot" ref={slot} /></div>;
}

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

// "What can I cook?": everything is at hand, or what is left to buy.
export function MissingNote({ missing }: { missing: string[] }) {
  return missing.length
    ? <small className="cook-note cook-note-buy">{t("Докупить: {list}", { list: missing.join(", ") })}</small>
    : <small className="cook-note"><CheckIcon /> {t("Всё есть")}</small>;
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
        {post.missing && <MissingNote missing={post.missing} />}
        <PostStats post={post} />
      </span>
    </button>
  );
}

export function FeedTab({ app }: { app: ShoppingApp }) {
  const { feed, keyboard } = app;
  // Native ads on the Android app only, and only while nothing covers the feed.
  const ads = useFeedAds(app.sheet === null, app.data.settings.darkMode);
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

    {!feed.liked && (feed.cooking ? (
      <div className="cook-banner">
        <MagicWandIcon />
        <span><b>{t("Подходит к вашим продуктам")}</b><small>{feed.pantry.products.slice(0, 4).join(", ")}{feed.pantry.products.length > 4 ? ` +${feed.pantry.products.length - 4}` : ""}</small></span>
        <button type="button" className="text-action" onClick={() => app.openSheet({ kind: "cook" })}>{t("Изменить")}</button>
        <button type="button" className="cook-banner-close" aria-label={t("Показать всю ленту")} onClick={feed.stopCooking}><Cross2Icon /></button>
      </div>
    ) : (
      <button className="cook-button" onClick={() => app.openSheet({ kind: "cook" })}>
        <span className="cook-button-icon"><MagicWandIcon /></span>
        <span><b>{t("Что приготовить из того, что есть?")}</b><small>{t("Отметьте продукты и технику — подберём рецепты")}</small></span>
        <ChevronRightIcon />
      </button>
    ))}

    <div className="search-field feed-search"><MagnifyingGlassIcon /><KeyboardInput aria-label={t("Поиск рецептов")} placeholder={t("Блюдо или продукты: курица, рис…")} value={feed.query} onChange={(event) => feed.setQuery(event.target.value)} onBlur={() => keyboard.hide()} enterKeyHint="search" /></div>

    <div className="feed-chips" aria-label={t("Подборки")}>
      {FILTERS.map((filter) => <button key={filter} type="button" className={`chip-button ${feed.filter === filter ? "chip-on" : ""}`} onClick={() => feed.setFilter(filter)}>{categoryName(filter)}</button>)}
    </div>

    {!feed.liked && !feed.cooking && (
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
        {feed.posts.map((post, index) => (
          <Fragment key={post.id}>
            <FeedCard app={app} post={post} />
            {ads && adAfter(index) && <FeedAdSlot ads={ads} slotKey={`ad-${index}`} />}
          </Fragment>
        ))}
        {feed.more && <button className="secondary-button feed-more" disabled={feed.loading} onClick={feed.loadMore}>{feed.loading ? t("Загружаем…") : t("Показать ещё")}</button>}
      </div>
    ) : feed.loading ? (
      <div className="feed-list" aria-busy="true">{[0, 1].map((index) => <span key={index} className="feed-card feed-card-skeleton" />)}</div>
    ) : feed.cooking ? (
      <EmptyState title={t("Пока ничего не подходит")} text={t("Добавьте ещё продуктов или уберите отмеченную технику — подойдут рецепты, где не хватает одного-двух продуктов.")} />
    ) : feed.liked ? (
      <EmptyState title={t("Здесь будут рецепты, которые вам понравились")} text={t("Нажмите 👍 у рецепта в ленте, чтобы он появился здесь.")} />
    ) : searching ? (
      <EmptyState title={t("Ничего не нашлось")} text={t("Попробуйте другое слово или уберите подборку.")} />
    ) : (
      <EmptyState title={t("В ленте пока пусто")} text={t("Будьте первым: откройте свой рецепт в «Рецептах» и нажмите «Опубликовать в ленте».")} />
    )}
  </>;
}
