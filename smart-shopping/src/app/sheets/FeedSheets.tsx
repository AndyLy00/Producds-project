// Sheets of the recipe feed: publishing, the name in the feed, reports, actions on a post or a
// comment, and the authors the user hid (state: src/app/useFeed.ts).
import { CheckIcon, ChevronRightIcon, EyeNoneIcon, ExclamationTriangleIcon, Pencil1Icon, TrashIcon } from "@radix-ui/react-icons";
import { useEffect, type ReactNode } from "react";
import { KeyboardInput } from "../../mobile";
import { API_ORIGIN } from "../../api-origin";
import { alive } from "../../model";
import { t } from "../../i18n";
import { FEED_CATEGORIES, REPORT_REASONS, categoryName, reasonName } from "../useFeed";
import { Field, FormError, SheetClose, keepFocus, type SheetProps } from "../ui";
import type { ShoppingApp } from "../useShoppingApp";

// One action in a sheet, laid out like the list actions (src/app/sheets/ListSheets.tsx).
function ActionRow({ icon, label, onClick, danger = false, disabled = false }: { icon: ReactNode; label: string; onClick: () => void; danger?: boolean; disabled?: boolean }) {
  return <button type="button" className={`setting-row action-row ${danger ? "action-danger" : ""}`} disabled={disabled} onClick={onClick}><span className="setting-icon">{icon}</span><span><b>{label}</b></span><ChevronRightIcon /></button>;
}

// The name everyone sees, and agreement with the rules (asked once).
function ProfileFields({ app }: { app: ShoppingApp }) {
  const { feed } = app;
  const form = feed.publishForm;
  return <>
    <Field label={t("Имя в ленте")}><KeyboardInput maxLength={40} autoComplete="nickname" placeholder={t("Например, Анна из Кишинёва")} value={form.name} onChange={(event) => { const name = event.target.value; feed.setPublishForm((previous) => ({ ...previous, name })); }} onBlur={() => app.keyboard.hide()} /></Field>
    <p className="sheet-hint">{t("Его увидят все в ленте. Почту никто не увидит.")}</p>
    {!feed.me?.rulesAccepted && <RulesConsent app={app} />}
  </>;
}

function RulesConsent({ app }: { app: ShoppingApp }) {
  const { feed } = app;
  const agree = feed.publishForm.agree;
  return (
    <div className="rules-box">
      <p>{t("В ленте нельзя: спам и рекламу, оскорбления, опасные советы и непристойное. За нарушения рецепт или комментарий удалят, а автора могут заблокировать.")}</p>
      <a href={`${API_ORIGIN}/rules?lang=${app.lang}`} target="_blank" rel="noopener">{t("Правила ленты рецептов")}</a>
      <button type="button" role="checkbox" aria-checked={agree} className={`rules-check ${agree ? "rules-check-on" : ""}`} onClick={() => feed.setPublishForm((previous) => ({ ...previous, agree: !previous.agree }))}>
        <span className="rules-box-mark">{agree && <CheckIcon />}</span>{t("Я принимаю правила ленты")}
      </button>
    </div>
  );
}

export function PublishSheet({ app, sheet }: SheetProps<"publish">) {
  const { feed, busy } = app;
  const recipe = alive(app.data.recipes).find((entry) => entry.id === sheet.recipeId);
  if (!recipe) return null;
  const existing = feed.postOf(recipe.id);
  return (
    <form className="sheet-form" onPointerDown={keepFocus} onSubmit={(event) => { event.preventDefault(); feed.publish(recipe); }}>
      <SheetClose app={app} />
      <p className="sheet-text"><b>{recipe.name}</b> · {t("Продуктов: {count}", { count: recipe.ingredients.length })}{recipe.photo ? "" : ` · ${t("без фото")}`}</p>
      {!recipe.photo && <p className="sheet-hint">{t("С фото рецепт заметнее в ленте. Добавить его можно в самом рецепте.")}</p>}
      <section className="sheet-section">
        <p className="settings-label">{t("ЧТО ЭТО ЗА БЛЮДО")}</p>
        <div className="chip-wrap">
          {FEED_CATEGORIES.map((category) => <button key={category} type="button" className={`chip-button ${feed.publishForm.category === category ? "chip-on" : ""}`} onClick={() => feed.setPublishForm((previous) => ({ ...previous, category }))}>{categoryName(category)}</button>)}
        </div>
      </section>
      {feed.needsProfile() && <ProfileFields app={app} />}
      <FormError app={app} />
      <div className="sheet-actions">
        <button type="submit" className="primary-button" disabled={busy}>{busy ? t("Подождите…") : existing ? t("Обновить в ленте") : t("Опубликовать")}</button>
        {existing && <button type="button" className="destructive-button" disabled={busy} onClick={() => feed.unpublish(recipe.id)}><TrashIcon /> {t("Снять с публикации")}</button>}
      </div>
    </form>
  );
}

export function FeedProfileSheet({ app }: SheetProps<"feed-profile">) {
  const { feed, busy } = app;
  // The form starts from the saved name.
  useEffect(() => { feed.setPublishForm((previous) => ({ ...previous, name: feed.me?.name ?? previous.name, agree: false })); }, []);
  return (
    <form className="sheet-form" onPointerDown={keepFocus} onSubmit={(event) => { event.preventDefault(); feed.saveProfile(feed.publishForm.name, feed.publishForm.agree); }}>
      <SheetClose app={app} />
      <ProfileFields app={app} />
      <FormError app={app} />
      <div className="sheet-actions"><button type="submit" className="primary-button" disabled={busy}>{busy ? t("Подождите…") : t("Сохранить")}</button></div>
    </form>
  );
}

export function ReportSheet({ app, sheet }: SheetProps<"report">) {
  return (
    <div className="sheet-form">
      <SheetClose app={app} />
      <div className="action-list settings-stack">
        {REPORT_REASONS.map((reason) => <ActionRow key={reason} icon={<ExclamationTriangleIcon />} label={reasonName(reason)} disabled={app.busy} onClick={() => app.feed.report(sheet.target, sheet.id, reason)} />)}
      </div>
      <FormError app={app} />
    </div>
  );
}

export function PostActionsSheet({ app }: SheetProps<"post-actions">) {
  const { feed } = app;
  const post = feed.post;
  if (!post) return null;
  const own = post.mine ? alive(app.data.recipes).find((recipe) => recipe.id === post.recipeId) : undefined;
  return (
    <div className="sheet-form">
      <SheetClose app={app} />
      <div className="action-list settings-stack">
        {post.mine ? <>
          {own && <ActionRow icon={<Pencil1Icon />} label={t("Изменить мой рецепт")} onClick={() => app.openRecipe(own)} />}
          <ActionRow icon={<TrashIcon />} label={t("Снять с публикации")} danger disabled={app.busy} onClick={() => feed.unpublish(post.recipeId)} />
        </> : <>
          <ActionRow icon={<ExclamationTriangleIcon />} label={t("Пожаловаться на рецепт")} onClick={() => app.openSheet({ kind: "report", target: "post", id: post.id })} />
          <ActionRow icon={<EyeNoneIcon />} label={t("Скрыть автора «{name}»", { name: post.author })} disabled={app.busy} onClick={() => feed.hideAuthor("post", post.id)} />
        </>}
      </div>
      <FormError app={app} />
    </div>
  );
}

export function CommentActionsSheet({ app, sheet }: SheetProps<"comment-actions">) {
  const { feed } = app;
  const comment = feed.comments.find((entry) => entry.id === sheet.commentId);
  if (!comment) return null;
  return (
    <div className="sheet-form">
      <SheetClose app={app} />
      <p className="sheet-text comment-quote">{comment.text}</p>
      <div className="action-list settings-stack">
        {comment.mine
          ? <ActionRow icon={<TrashIcon />} label={t("Удалить комментарий")} danger disabled={app.busy} onClick={() => feed.deleteComment(comment.id)} />
          : <>
            <ActionRow icon={<ExclamationTriangleIcon />} label={t("Пожаловаться на комментарий")} onClick={() => app.openSheet({ kind: "report", target: "comment", id: comment.id })} />
            <ActionRow icon={<EyeNoneIcon />} label={t("Скрыть автора «{name}»", { name: comment.author })} disabled={app.busy} onClick={() => feed.hideAuthor("comment", comment.id)} />
          </>}
      </div>
      <FormError app={app} />
    </div>
  );
}

export function HiddenAuthorsSheet({ app }: SheetProps<"hidden-authors">) {
  const { feed } = app;
  useEffect(() => { void feed.loadHidden(); }, []);
  return (
    <div className="sheet-form">
      <SheetClose app={app} />
      {feed.hidden.length ? (
        <div className="action-list settings-stack">
          {feed.hidden.map((author) => (
            <div className="hidden-author" key={author.id}>
              <span>{author.name || t("Без имени")}</span>
              <button type="button" className="chip-button" disabled={app.busy} onClick={() => feed.unhideAuthor(author.id)}>{t("Вернуть")}</button>
            </div>
          ))}
        </div>
      ) : <p className="sheet-text">{t("Вы никого не скрывали. Скрыть автора можно в меню «⋯» его рецепта или комментария.")}</p>}
      <FormError app={app} />
    </div>
  );
}
