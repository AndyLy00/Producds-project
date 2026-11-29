// The app inside the phone frame (src/App.tsx) and the Android app (src/native/main.tsx).
// State and actions live in app/useShoppingApp.ts; the screens and sheets in app/ render them.
import { Cross2Icon } from "@radix-ui/react-icons";
import { lazy, Suspense, type CSSProperties } from "react";
import { useKeyboardInsets } from "./mobile";
import { HomeScreen } from "./app/HomeScreen";
import { ListScreen } from "./app/ListScreen";
import { AppSheet } from "./app/sheets";
import { useShoppingApp } from "./app/useShoppingApp";
import { t } from "./i18n";

// Screens not needed to start: loaded the first time they open.
const CookingScreen = lazy(() => import("./app/CookingScreen").then((module) => ({ default: module.CookingScreen })));
const PostScreen = lazy(() => import("./app/PostScreen").then((module) => ({ default: module.PostScreen })));

export default function Prototype() {
  const app = useShoppingApp();
  const { bottomInset } = useKeyboardInsets();
  const { toast } = app;

  return (
    <div className={`shopping-app ${app.data.settings.darkMode ? "theme-dark" : ""} ${app.data.settings.darkMode && app.data.settings.oled ? "theme-oled" : ""}`} style={{ "--mobile-safe-area-height": `${bottomInset}px` } as CSSProperties}>
      <Suspense fallback={<div className="app-screen screen-loading" />}>
        {app.cooking && app.cookingRecipe
          ? <CookingScreen app={app} recipe={app.cookingRecipe} stepIndex={app.cooking.step} />
          : app.currentList ? <ListScreen app={app} list={app.currentList} />
          : app.feed.openId ? <PostScreen app={app} /> : <HomeScreen app={app} />}
      </Suspense>
      <AppSheet app={app} />
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button className="toast-undo" onClick={app.undo}>{t("Отменить")}</button>}
          <button onClick={() => app.setToast(null)} aria-label={t("Закрыть")}><Cross2Icon /></button>
        </div>
      )}
    </div>
  );
}
