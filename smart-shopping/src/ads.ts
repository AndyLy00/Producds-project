// Google AdMob banner of the Android app (@capacitor-community/admob).
//
// The banner is a native view drawn over the web view, just above the bottom navigation of the
// home screen; it is hidden whenever a list is open, in cooking mode and while a sheet is open,
// so it never covers what the user works with. There are no ads on the website.
//
// Ads are off unless the build has an ad unit id (ADMOB_BANNER_ID, see vite.android.config.ts).
// ADMOB_TESTING=1 shows Google's test ads instead of real ones: real ads must never be clicked
// by the developer.
//
// Before the first ad, Google's consent form (UMP) is shown to the people who need it (EEA, UK,
// Switzerland). Its "privacy options" can be reopened from Settings when required.
import { Capacitor } from "@capacitor/core";
import { useEffect, useState } from "react";

declare const __ADMOB_BANNER_ID__: string;
declare const __ADMOB_NATIVE_ID__: string;
declare const __ADMOB_TESTING__: boolean;

const bannerId = typeof __ADMOB_BANNER_ID__ === "string" ? __ADMOB_BANNER_ID__ : "";
const testing = typeof __ADMOB_TESTING__ === "boolean" ? __ADMOB_TESTING__ : false;
export const adsEnabled = Boolean(bannerId) && Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
// Native ads among the recipes of the feed (ADMOB_NATIVE_ID, a "Native advanced" ad unit). Where
// they are on, the feed tab shows them instead of the banner, so there is never more than one kind.
// A test build (ADMOB_TESTING=1) shows Google's test native ads even without an ad unit.
const nativeId = typeof __ADMOB_NATIVE_ID__ === "string" ? __ADMOB_NATIVE_ID__ : "";
export const feedAdsEnabled = adsEnabled && (Boolean(nativeId) || testing);

type AdMobModule = typeof import("@capacitor-community/admob");

let started: Promise<AdMobModule | null> | null = null;
let privacyOptionsRequired = false;
let bannerShown = false;
let bannerHeight = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

// Initialises the SDK and asks for consent once; resolves to null when ads may not be shown.
function start(): Promise<AdMobModule | null> {
  started ??= (async () => {
    const module = await import("@capacitor-community/admob");
    const { AdMob, AdmobConsentStatus, BannerAdPluginEvents } = module;
    await AdMob.initialize({ initializeForTesting: testing });
    let consent = await AdMob.requestConsentInfo();
    if (consent.isConsentFormAvailable && consent.status === AdmobConsentStatus.REQUIRED) consent = await AdMob.showConsentForm();
    privacyOptionsRequired = String(consent.privacyOptionsRequirementStatus) === "REQUIRED";
    await AdMob.addListener(BannerAdPluginEvents.SizeChanged, (size) => {
      bannerHeight = size.height;
      changed();
    });
    changed();
    return consent.canRequestAds ? module : null;
  })().catch((error) => {
    console.warn("Ads are not available", error);
    return null;
  });
  return started;
}

// Distance from the bottom of the screen to the top of the bottom navigation, so the banner sits
// right above it.
function navigationOffset() {
  const nav = document.querySelector(".bottom-nav");
  return nav ? Math.max(0, Math.round(window.innerHeight - nav.getBoundingClientRect().top)) : 0;
}

// Shows the banner while `wanted` and hides it otherwise. Returns the banner's height in CSS
// pixels, for the space the screen keeps free under its content.
export function useAdBanner(wanted: boolean) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const listener = () => setVersion((version) => version + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);

  useEffect(() => {
    if (!adsEnabled) return;
    let cancelled = false;
    void start().then(async (module) => {
      if (!module || cancelled) return;
      const { AdMob, BannerAdPosition, BannerAdSize } = module;
      if (!wanted) {
        if (bannerShown) await AdMob.hideBanner().catch(() => undefined);
        bannerHeight = 0;
        changed();
        return;
      }
      if (bannerShown) await AdMob.resumeBanner().catch(() => undefined);
      else {
        bannerShown = true;
        await AdMob.showBanner({ adId: bannerId, adSize: BannerAdSize.ADAPTIVE_BANNER, position: BannerAdPosition.BOTTOM_CENTER, margin: navigationOffset(), isTesting: testing }).catch(() => {
          bannerShown = false;
        });
      }
    });
    return () => { cancelled = true; };
  }, [wanted]);

  useEffect(() => () => {
    // Leaving the screen that shows the banner.
    if (adsEnabled && bannerShown) void import("@capacitor-community/admob").then(({ AdMob }) => AdMob.hideBanner()).catch(() => undefined);
    bannerHeight = 0;
  }, []);

  return adsEnabled && wanted ? bannerHeight : 0;
}

// Whether Settings must offer Google's privacy options for ads, and the action that opens them.
export function useAdPrivacyOptions() {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!adsEnabled) return;
    const listener = () => setVersion((version) => version + 1);
    listeners.add(listener);
    void start();
    return () => void listeners.delete(listener);
  }, []);
  return {
    required: adsEnabled && privacyOptionsRequired,
    open: () => void import("@capacitor-community/admob").then(({ AdMob }) => AdMob.showPrivacyOptionsForm()).catch(() => undefined),
  };
}

// --- Native ads in the recipe feed ------------------------------------------------------------
//
// The plugin draws each ad natively over a placeholder in the page (FeedAdSlot) and follows it
// while the feed scrolls, clipped to the scrolling area. It uses Google's small template, in the
// app's colors. The feed is paused (its ads hidden) whenever a sheet or another screen covers it.

type NativeFeed = import("@capacitor-community/admob").NativeAdFeed;

const LIGHT = { backgroundColor: "#FFFDF8", borderColor: "#E5DFCF", headlineColor: "#203F2B", bodyColor: "#858675", callToActionBackgroundColor: "#2F603C", callToActionTextColor: "#FFFDF8" };
const DARK = { backgroundColor: "#202F24", borderColor: "#35483A", headlineColor: "#F4F0E5", bodyColor: "#A8AD9E", callToActionBackgroundColor: "#9AC58F", callToActionTextColor: "#18241C" };
const feeds = new Map<string, Promise<NativeFeed | null>>();

function nativeFeed(dark: boolean) {
  const feedId = dark ? "recipes-dark" : "recipes";
  if (!feeds.has(feedId)) {
    feeds.set(feedId, start().then(async (module) => {
      if (!module) return null;
      return module.NativeAdFeed.create({
        feedId,
        ...(nativeId ? { adId: nativeId } : {}),
        isTesting: testing,
        template: module.NativeAdTemplate.Small,
        androidScrollSnapshot: true,
        style: { ...(dark ? DARK : LIGHT), borderWidth: 1, cornerRadius: 19, headlineFontSize: 15, bodyFontSize: 12, callToActionFontSize: 13 },
      });
    }).catch((error) => {
      console.warn("Native ads are not available", error);
      return null;
    }));
  }
  return feeds.get(feedId)!;
}

// The feed's native ads while `active`; null where there are none (the site, no ad unit, no consent).
export function useFeedAds(active: boolean, dark: boolean) {
  const [feed, setFeed] = useState<NativeFeed | null>(null);
  useEffect(() => {
    if (!feedAdsEnabled) return;
    let cancelled = false;
    void nativeFeed(dark).then((created) => { if (!cancelled) setFeed(created); });
    return () => { cancelled = true; };
  }, [dark]);
  useEffect(() => {
    if (!feed) return;
    if (active) feed.resume();
    else void feed.pause().catch(() => undefined);
    return () => void feed.pause().catch(() => undefined);
  }, [feed, active]);
  return feed;
}
