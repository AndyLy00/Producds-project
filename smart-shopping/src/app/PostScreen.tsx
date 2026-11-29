// A recipe from the feed: photo, ingredients, steps, votes and comments (src/app/useFeed.ts).
import { ArrowLeftIcon, BookmarkIcon, DotsHorizontalIcon, GlobeIcon, PaperPlaneIcon, PlusIcon, ReaderIcon } from "@radix-ui/react-icons";
import { KeyboardInput, MobileScroll } from "../mobile";
import { formatMinutes } from "../model";
import { locale, t } from "../i18n";
import { categoryName } from "./useFeed";
import { equipmentName } from "./equipment";
import { MissingNote } from "./FeedTab";
import { RecipePhoto, ThumbDownIcon, ThumbUpIcon } from "./ui";
import type { ShoppingApp } from "./useShoppingApp";

export function PostScreen({ app }: { app: ShoppingApp }) {
  const { feed, keyboard } = app;
  const { post, translation } = feed;
  // Came from "What can I cook?": what is left to buy for this recipe.
  const missing = post ? feed.missingOf(post.id) : undefined;
  // A recipe in another language can be shown translated; the original stays one tap away.
  const foreign = post !== null && post.lang !== app.lang;
  const date = (time: number) => new Date(time).toLocaleDateString(locale(), { day: "numeric", month: "long" });
  return (
    <MobileScroll className="app-screen">
      <main className="post-screen screen-content">
        <div className="list-heading-row">
          <button className="back-button" aria-label={t("Назад к ленте")} onClick={feed.closePost}><ArrowLeftIcon /></button>
          <div className="list-heading-copy"><p className="eyebrow">{post ? [categoryName(post.category), post.minutes ? formatMinutes(post.minutes) : ""].filter(Boolean).join(" · ").toLocaleUpperCase(locale()) : t("ЛЕНТА РЕЦЕПТОВ")}</p></div>
          {post && <button className="icon-button" aria-label={t("Ещё")} onClick={() => app.openSheet({ kind: "post-actions" })}><DotsHorizontalIcon /></button>}
        </div>

        {!post ? (
          feed.postError
            ? <div className="empty-state"><h3>{t("Рецепт не открылся")}</h3><p>{feed.postError}</p><button className="primary-button" onClick={feed.reloadPost}>{t("Повторить")}</button></div>
            : <div className="post-loading" aria-busy="true"><span className="feed-card-skeleton post-photo" /></div>
        ) : <>
          <RecipePhoto id={post.photo} className="post-photo" fallback={<span className="post-photo post-photo-empty"><ReaderIcon /></span>} />
          <h1 className="post-title">{translation?.name ?? post.name}</h1>
          <p className="post-author">{post.mine ? t("Ваш рецепт · {date}", { date: date(post.createdAt) }) : t("{name} · {date}", { name: post.author, date: date(post.createdAt) })}</p>
          {foreign && feed.translatable && (
            <button className="translate-button" disabled={feed.translating} onClick={() => void feed.translate()}>
              <GlobeIcon /> {feed.translating ? t("Переводим…") : translation ? t("Переведено ИИ · показать оригинал") : t("Перевести")}
            </button>
          )}
          {post.mine && post.status === "hidden" && <p className="form-error">{t("Рецепт скрыт после жалоб и ждёт проверки модератора. Другие его пока не видят.")}</p>}

          <div className="post-votes">
            <button className={`vote-button ${post.myVote === 1 ? "vote-on" : ""}`} aria-pressed={post.myVote === 1} aria-label={t("Нравится")} onClick={() => void feed.vote(post, 1)}><ThumbUpIcon /> {post.likes}</button>
            <button className={`vote-button vote-down ${post.myVote === -1 ? "vote-on" : ""}`} aria-pressed={post.myVote === -1} aria-label={t("Не нравится")} onClick={() => void feed.vote(post, -1)}><ThumbDownIcon /> {post.dislikes}</button>
          </div>

          {missing && (
            <div className="cook-missing">
              <MissingNote missing={missing} />
              {missing.length > 0 && <button type="button" className="chip-button" onClick={() => app.addToSomeList(post.name, post.ingredients.filter((ingredient) => missing.includes(ingredient.name)))}><PlusIcon /> {t("Добавить в список")}</button>}
            </div>
          )}

          <div className="post-actions">
            <button className="primary-button" onClick={() => feed.toList(post)}><PlusIcon /> {t("В список покупок")}</button>
            {!post.mine && <button className="secondary-button" onClick={() => void feed.saveToMine(post)}><BookmarkIcon /> {t("Сохранить себе")}</button>}
          </div>

          {post.equipment.length > 0 && (
            <section className="post-section">
              <h2>{t("Понадобится")}</h2>
              <div className="chip-wrap">{post.equipment.map((id) => <span key={id} className="chip chip-fixed"><span>{equipmentName(id)}</span></span>)}</div>
            </section>
          )}

          <section className="post-section">
            <h2>{t("Ингредиенты")} <span>{post.ingredients.length}</span></h2>
            <ul className="post-ingredients">
              {post.ingredients.map((ingredient, index) => <li key={index}><span>{translation?.ingredients[index] ?? ingredient.name}</span><small>{[ingredient.quantity, t(ingredient.unit)].filter(Boolean).join(" ")}</small></li>)}
            </ul>
          </section>

          {post.steps.length > 0 && (
            <section className="post-section">
              <h2>{t("Как готовить")}</h2>
              <ol className="post-steps">
                {post.steps.map((step, index) => <li key={step.id}><span className="post-step-number">{index + 1}</span><p>{translation?.steps[index] ?? step.text}{step.minutes ? <small> · {formatMinutes(step.minutes)}</small> : null}</p></li>)}
              </ol>
            </section>
          )}

          <section className="post-section">
            <h2>{t("Комментарии")} <span>{feed.comments.length}</span></h2>
            {feed.comments.length ? (
              <ul className="post-comments">
                {feed.comments.map((comment) => (
                  <li key={comment.id}>
                    <div className="post-comment-head"><b>{comment.mine ? t("Вы") : comment.author}</b><small>{date(comment.createdAt)}</small>
                      <button className="post-comment-menu" aria-label={t("Действия с комментарием")} onClick={() => app.openSheet({ kind: "comment-actions", commentId: comment.id })}><DotsHorizontalIcon /></button>
                    </div>
                    <p>{comment.text}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="post-empty">{t("Пока никто не написал. Поделитесь, как получилось!")}</p>}
            <form className="post-composer" onSubmit={(event) => { event.preventDefault(); void feed.sendComment(); }}>
              <KeyboardInput aria-label={t("Ваш комментарий")} placeholder={app.cloud.email ? t("Ваш комментарий") : t("Войдите, чтобы комментировать")} maxLength={500} value={feed.commentText} onChange={(event) => feed.setCommentText(event.target.value)} onBlur={() => keyboard.hide()} enterKeyHint="send" />
              <button type="submit" className="post-send" aria-label={t("Отправить")} disabled={feed.sending || !feed.commentText.trim()} onPointerDown={(event) => event.preventDefault()}><PaperPlaneIcon /></button>
            </form>
          </section>
        </>}
        <div className="bottom-spacer" />
      </main>
    </MobileScroll>
  );
}
