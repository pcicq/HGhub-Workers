import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { registerOverlayBack } from "../../shared/lib/back";
import {
  exitDocumentFullscreen, getFullscreenElement, onFullscreenChange,
  preferTauriWindowFullscreen, requestElementFullscreen, setTauriWindowFullscreen,
} from "../../shared/lib/fullscreen";
import { useFsOrientation } from "../playback/useFsOrientation";
import type { VideoHandle } from "../playback";
import type { Detail } from "../../shared/api/types";
import type { Toast } from "../../shared/model/store";
import { resolveFullscreenEpisodeSwipe } from "./fullscreenEpisodeSwipe";
import { tr } from "../../shared/i18n";

export type PinchState = { d0: number; mx0: number; my0: number; s0: number; x0: number; y0: number };
export type FeedPanel = "episodes" | "comments" | "article" | "detail" | "more" | null;

type DesktopStep = { kind: "episode"; ep: number } | { kind: "video" } | { kind: "blocked"; message: string };

type Args = {
  playerRootRef: RefObject<HTMLDivElement | null>;
  boxRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<VideoHandle | null>;
  pinchRef: RefObject<PinchState | null>;
  videoIds: number[];
  effectiveVideoIds: number[];
  startIndex: number;
  mode: "home" | "context";
  kind: "video" | "post";
  active: boolean;
  isItemAllowed: (id: number | undefined) => boolean;
  isDesktop: boolean;
  fs: boolean;
  setFs: (v: boolean) => void;
  setClean: (v: boolean) => void;
  paused: boolean;
  wake: () => void;
  swipeEp: boolean;
  curIdHint?: number;
  epMap: Record<number, number>;
  setEpMap: Dispatch<SetStateAction<Record<number, number>>>;
  details: Partial<Record<number, Detail>>;
  canSelectEpisodes: boolean;
  setPanel: Dispatch<SetStateAction<FeedPanel>>;
  onNearEnd?: () => void;
  toast?: (msg: string, icon?: Toast["icon"], tag?: string) => void;
};

export function useFeedViewport({
  playerRootRef, boxRef, videoRef, pinchRef, videoIds, effectiveVideoIds, startIndex, mode, kind, active, isItemAllowed,
  isDesktop, fs, setFs, setClean, paused, wake, swipeEp, epMap, setEpMap, details, canSelectEpisodes, setPanel, onNearEnd, toast,
}: Args) {
  const [position, setPosition] = useState(() => ({ id: videoIds[startIndex], index: startIndex }));
  const index = useMemo(() => {
    if (!effectiveVideoIds.length) return -1;
    const anchored = effectiveVideoIds.indexOf(position.id);
    if (anchored >= 0) return anchored;
    // Only find a replacement after removal, not on every playback/UI update.
    const source = videoIds.indexOf(position.id);
    if (source >= 0) {
      const visible = new Set(effectiveVideoIds);
      for (let i = source + 1; i < videoIds.length; i++) {
        if (visible.has(videoIds[i])) return effectiveVideoIds.indexOf(videoIds[i]);
      }
      for (let i = source - 1; i >= 0; i--) {
        if (visible.has(videoIds[i])) return effectiveVideoIds.indexOf(videoIds[i]);
      }
    }
    return Math.max(0, Math.min(position.index, effectiveVideoIds.length - 1));
  }, [effectiveVideoIds, videoIds, position.id, position.index]);

  const idsRef = useRef(effectiveVideoIds);
  idsRef.current = effectiveVideoIds;
  const setIndex = useCallback((next: number) => {
    const id = idsRef.current[next];
    if (id !== undefined) setPosition({ id, index: next });
  }, []);

  const [renderIndex, setRenderIndex] = useState(startIndex);
  const [nativeFs, setNativeFs] = useState(() => !!getFullscreenElement());
  const [fallbackFs, setFallbackFs] = useState(false);
  const fallbackFsRef = useRef(false);
  const fsTokenRef = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const mountedRef = useRef(true);
  const fullscreen = nativeFs || (isDesktop && active && fallbackFs);
  /* 系统是否真的转成了横屏（iOS 原生旋转后为 true） */
  const [vpLandscape, setVpLandscape] = useState(
    () => typeof window !== "undefined" && window.innerWidth > window.innerHeight,
  );
  const viewportRef = useRef({
    w: typeof window !== "undefined" ? window.innerWidth : 0,
    h: typeof window !== "undefined" ? window.innerHeight : 0,
    isLand: typeof window !== "undefined" && window.innerWidth > window.innerHeight,
  });
  const forcedOrientationRef = useRef(false);
  /* 进出全屏过渡期多次续播，防止 iOS 把播放打断 */
  const keepAliveTimers = useRef<number[]>([]);
  /* 竖屏下看横屏视频：contain = 完整显示，cover = 放大铺满 */
  const [portraitFit, setPortraitFit] = useState<"contain" | "cover">("contain");

  const curId = effectiveVideoIds[index];
  const allowed = isItemAllowed(curId);
  const episodes = curId !== undefined ? details[curId]?.episodes : undefined;
  const totalEpisodes = episodes?.length ?? 0;
  const currentEpisode = curId !== undefined ? epMap[curId] || 1 : 1;
  const desktopEpisodeIndex = useMemo(
    () => isDesktop ? episodes?.findIndex((ep) => ep.ep_num === currentEpisode) ?? -1 : -1,
    [isDesktop, episodes, currentEpisode],
  );

  /* 移动画面上的纵划由手势 hook 在抬手时判定，优先切集还是切剧取决于设置。
     这里仍处理列表平滑定位、桌面滚动和画面以外的列表滚动。 */
  const idxRef = useRef(index);
  idxRef.current = index;
  const anchoredScroll = useRef<number | null>(null);
  const fsRef = useRef(fs);
  fsRef.current = fs;
  const lastBoxHeightRef = useRef(0);
  const suppressScrollUntilRef = useRef(0);
  /* 桌面原生/回退全屏由 fullscreen 跟踪，不经过 store.fs；滚动判定与重锚都要认它，
     否则全屏改变容器高度后 onScroll 会按旧像素偏移算出别的条目（#180-3）。 */
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const swipeTimer = useRef(0);
  const suppressScroll = useCallback((ms = 450) => {
    window.clearTimeout(swipeTimer.current);
    suppressScrollUntilRef.current = Math.max(suppressScrollUntilRef.current, performance.now() + ms);
  }, []);
  useLayoutEffect(() => {
    const id = effectiveVideoIds[index];
    if (id !== undefined && (position.id !== id || position.index !== index)) {
      setPosition({ id, index });
      setRenderIndex(index);
    }
    // The scroll container is recreated after the tag gate/one-time prompt.
    // Anchor by content ID before paint, including a nonzero starting position.
    if (boxRef.current) {
      const h = boxRef.current.clientHeight || 1;
      if (boxRef.current.clientHeight > 0) lastBoxHeightRef.current = boxRef.current.clientHeight;
      const top = (fs || fullscreen) ? 0 : index * h;
      if (Math.abs(boxRef.current.scrollTop - top) > 1) {
        anchoredScroll.current = top;
        boxRef.current.scrollTop = top;
      }
    }
  }, [boxRef, effectiveVideoIds, index, position.id, position.index, allowed, active, fs, fullscreen]);

  /* 容器高度变化（横竖屏旋转、进出全屏、地址栏/分屏缩放）时立刻按当前 index 重锚 scrollTop，
     防止浏览器在布局重排期间派发的 scroll 事件拿旧 scrollTop / 新 clientHeight 错切视频（#337）。 */
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    if (el.clientHeight > 0) lastBoxHeightRef.current = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const box = boxRef.current;
      if (!box || box.clientHeight <= 0) return;
      const h = box.clientHeight;
      if (lastBoxHeightRef.current > 0 && Math.abs(h - lastBoxHeightRef.current) <= 1) return;
      lastBoxHeightRef.current = h;
      suppressScroll(350);
      const top = (fsRef.current || fullscreenRef.current) ? 0 : idxRef.current * h;
      if (Math.abs(box.scrollTop - top) > 1) {
        anchoredScroll.current = top;
        box.scrollTop = top;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxRef, suppressScroll, allowed, active]);

  const resolveSwipe = useCallback((target: number) => {
    const prev = idxRef.current;
    if (target === prev) return;
    idxRef.current = target;
    setIndex(target);
  }, [setIndex]);

  /* 滚动定位 */
  const onScroll = useCallback(() => {
    if (!activeRef.current || fsRef.current || fullscreenRef.current || pinchRef.current) return;
    const el = boxRef.current;
    if (!el || el.clientHeight <= 0) return;
    const h = el.clientHeight;
    if (performance.now() < suppressScrollUntilRef.current) {
      const top = idxRef.current * h;
      if (Math.abs(el.scrollTop - top) > 1) {
        anchoredScroll.current = top;
        el.scrollTop = top;
      }
      return;
    }
    if (lastBoxHeightRef.current > 0 && Math.abs(h - lastBoxHeightRef.current) > 1) {
      lastBoxHeightRef.current = h;
      suppressScroll(350);
      const top = idxRef.current * h;
      anchoredScroll.current = top;
      el.scrollTop = top;
      return;
    }
    lastBoxHeightRef.current = h;
    if (anchoredScroll.current !== null) {
      const top = anchoredScroll.current;
      anchoredScroll.current = null;
      if (Math.abs(el.scrollTop - top) <= 1) return;
    }
    const i = Math.max(0, Math.min(effectiveVideoIds.length - 1, Math.round(el.scrollTop / h)));
    const id = idsRef.current[i];
    if (id === undefined) return;
    if (renderIndex !== i) setRenderIndex(i);
    if (onNearEnd && mode === "home" && i >= effectiveVideoIds.length - 3) onNearEnd();
    window.clearTimeout(swipeTimer.current);
    swipeTimer.current = window.setTimeout(() => {
      // A layout transition can change the geometry before resize/scroll is delivered.
      // A queued scroll may only commit against the same active, stable list.
      if (!activeRef.current || fsRef.current || fullscreenRef.current || pinchRef.current
        || performance.now() < suppressScrollUntilRef.current || boxRef.current !== el
        || Math.abs(el.clientHeight - h) > 1
        || Math.max(0, Math.min(idsRef.current.length - 1, Math.round(el.scrollTop / el.clientHeight))) !== i
        || idsRef.current[i] !== id) return;
      resolveSwipe(i);
    }, 150);
  }, [boxRef, pinchRef, effectiveVideoIds.length, onNearEnd, resolveSwipe, suppressScroll, mode, renderIndex]);

  const go = useCallback((delta: number) => {
    if (!effectiveVideoIds.length) return;
    const next = Math.max(0, Math.min(effectiveVideoIds.length - 1, index + delta));
    if (fs || fullscreenRef.current) {
      resolveSwipe(next);
      return;
    }
    const el = boxRef.current;
    if (!el) return;
    el.scrollTo({ top: next * el.clientHeight, behavior: "smooth" });
  }, [boxRef, fs, index, effectiveVideoIds.length, resolveSwipe]);

  const resolveDesktopStep = useCallback((dir: number, inFullscreen: boolean): DesktopStep => {
    // Fullscreen on desktop has always kept a multi-episode video in its series.
    const episodeMode = swipeEp || (inFullscreen && (!episodes || totalEpisodes > 1));
    if (kind !== "video" || curId === undefined || !canSelectEpisodes || !episodeMode) return { kind: "video" };
    if (!episodes) return { kind: "blocked", message: tr("选集暂不可用") };
    if (!totalEpisodes) return { kind: "video" };
    if (desktopEpisodeIndex < 0) return { kind: "blocked", message: tr("请先选集") };
    const next = episodes[desktopEpisodeIndex + dir];
    if (next) return { kind: "episode", ep: next.ep_num };
    if (inFullscreen) {
      return { kind: "blocked", message: dir < 0 ? tr("当前已是第一集") : tr("当前已是最后一集") };
    }
    return { kind: "video" };
  }, [swipeEp, kind, curId, canSelectEpisodes, episodes, totalEpisodes, desktopEpisodeIndex]);

  const stepDir = useCallback((dir: number) => {
    if (isDesktop) {
      const step = resolveDesktopStep(dir, fs || fullscreenRef.current);
      if (step.kind === "video") go(dir);
      else if (step.kind === "blocked") toast?.(step.message, "info", "playback-hint");
      else if (curId !== undefined) {
        setEpMap((m) => ({ ...m, [curId]: step.ep }));
        setPanel(null);
        toast?.(tr("第 {0}集{1}", step.ep, ` / ${totalEpisodes}`), "info", "playback-hint");
      }
      return;
    }
    if ((fs || fullscreenRef.current) && kind === "video" && curId !== undefined && (swipeEp || totalEpisodes > 1)) {
      const ep = epMap[curId] || 1;
      const result = resolveFullscreenEpisodeSwipe(ep, totalEpisodes, dir === 1 ? -1 : 1);
      if (result && "message" in result) {
        toast?.(result.message, "info", "playback-hint");
        return;
      }
      if (result) {
        setEpMap((m) => ({ ...m, [curId]: result.target }));
        setPanel(null);
        toast?.(tr("第 {0}集{1}", result.target, totalEpisodes ? ` / ${totalEpisodes}` : ""), "info", "playback-hint");
        return;
      }
    }
    if (swipeEp && kind === "video" && curId !== undefined) {
      const ep = epMap[curId] || 1;
      const want = dir === 1 ? (totalEpisodes > 1 && ep < totalEpisodes ? ep + 1 : 0) : (ep > 1 ? ep - 1 : 0);
      if (want) {
        setEpMap((m) => ({ ...m, [curId]: want }));
        setPanel(null);
        toast?.(tr("第 {0}集{1}", want, totalEpisodes ? ` / ${totalEpisodes}` : ""), "info", "playback-hint");
        return;
      }
    }
    go(dir);
  }, [isDesktop, resolveDesktopStep, fs, swipeEp, kind, epMap, curId, totalEpisodes, setEpMap, setPanel, go, toast]);

  /* 桌面端开启「上下划切集」或处于全屏时，拦截播放区滚轮/触控板纵向滚动并转为 stepDir：
     桌面端 touch-action:none 不影响 wheel 事件，若不拦截会直接驱动 boxRef 原生纵向切剧。 */
  const stepDirRef = useRef(stepDir);
  stepDirRef.current = stepDir;
  const wheelStateRef = useRef({ acc: 0, lastAt: 0, lockedUntil: 0, lockDir: 0 });
  useEffect(() => {
    if (!isDesktop || !active) return undefined;
    const el = boxRef.current;
    if (!el) return undefined;
    const intercept = fullscreen || (swipeEp && kind === "video");
    if (!intercept) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * (el.clientHeight || 600) : e.deltaY;
      const dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaMode === 2 ? e.deltaX * (el.clientWidth || 800) : e.deltaX;
      if (Math.abs(dy) <= Math.abs(dx)) return;
      e.preventDefault();
      window.clearTimeout(swipeTimer.current);
      const now = Date.now();
      const s = wheelStateRef.current;
      const dir = dy > 0 ? 1 : -1;
      if (now - s.lastAt > 180 || (s.lockDir !== 0 && dir !== s.lockDir)) {
        s.acc = 0;
        s.lockedUntil = 0;
        s.lockDir = 0;
      }
      s.lastAt = now;
      if (now < s.lockedUntil) return;
      s.acc += dy;
      if (Math.abs(s.acc) < 36) return;
      s.acc = 0;
      s.lockedUntil = now + 260;
      s.lockDir = dir;
      stepDirRef.current(dir);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [boxRef, isDesktop, active, allowed, fullscreen, swipeEp, kind]);

  const hasAdjacentVideo = (dir: number) => index + dir >= 0 && index + dir < effectiveVideoIds.length;
  const canStep = (dir: number) => {
    const step = resolveDesktopStep(dir, fs || fullscreen);
    return step.kind === "episode" || (step.kind === "video" && hasAdjacentVideo(dir));
  };
  const nextStep = isDesktop ? resolveDesktopStep(1, fs || fullscreen) : null;
  const desktopNext = {
    disabled: !nextStep || nextStep.kind === "blocked" || (nextStep.kind === "video" && !hasAdjacentVideo(1)),
    title: nextStep?.kind === "blocked" ? nextStep.message
      : nextStep?.kind === "episode" ? tr("下一集 ↓") : tr("下一部 ↓"),
  };

  /* 进出全屏：iOS 会在这时把播放打断，过渡期多补几次 play()（用户主动暂停时不恢复） */
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const keepAlive = useCallback(() => {
    for (const t of keepAliveTimers.current) window.clearTimeout(t);
    keepAliveTimers.current = [];
    if (pausedRef.current) return;
    for (const delay of [50, 150, 300, 500, 800, 1200]) {
      keepAliveTimers.current.push(window.setTimeout(() => {
        const v = videoRef.current?.el();
        if (!pausedRef.current && v && v.paused) videoRef.current?.play();
      }, delay) as unknown as number);
    }
  }, [videoRef]);

  const closeFallbackFs = useCallback(() => {
    fsTokenRef.current++;
    if (!fallbackFsRef.current) return;
    fallbackFsRef.current = false;
    setFallbackFs(false);
    if (typeof document !== "undefined") delete document.documentElement.dataset.desktopFs;
    setTauriWindowFullscreen(false);
  }, []);

  useEffect(() => onFullscreenChange(() => {
    const on = !!getFullscreenElement();
    suppressScroll();
    setNativeFs(on);
    if (on && fallbackFsRef.current) closeFallbackFs();
  }), [closeFallbackFs, suppressScroll]);

  useLayoutEffect(() => {
    if (!active || !isDesktop) closeFallbackFs();
  }, [active, isDesktop, closeFallbackFs]);

  useLayoutEffect(() => {
    if (!isDesktop || !active || !fallbackFs) return undefined;
    document.documentElement.dataset.desktopFs = "true";
    const removeBack = registerOverlayBack(() => {
      closeFallbackFs();
      keepAlive();
      return true;
    });
    return () => {
      removeBack();
      delete document.documentElement.dataset.desktopFs;
    };
  }, [isDesktop, active, fallbackFs, closeFallbackFs, keepAlive]);

  const toggleFull = useCallback(() => {
    const el = playerRootRef.current ?? boxRef.current?.parentElement;
    if (!el) return;
    suppressScroll(500);
    if (getFullscreenElement() || fallbackFsRef.current) {
      fsTokenRef.current++;
      closeFallbackFs();
      if (getFullscreenElement()) void exitDocumentFullscreen().catch(() => {});
      keepAlive();
      return;
    }
    /* 固定已经生效的当前条目，不让待定滚动影响窗口全屏切换。 */
    const box = boxRef.current;
    if (box) {
      const top = idxRef.current * (box.clientHeight || 1);
      anchoredScroll.current = top;
      box.scrollTop = top;
    }
    wake();
    keepAlive();
    const token = ++fsTokenRef.current;
    if (isDesktop && preferTauriWindowFullscreen()) {
      fallbackFsRef.current = true;
      setFallbackFs(true);
      setTauriWindowFullscreen(true);
      return;
    }
    void (async () => {
      try {
        await requestElementFullscreen(el);
        if (!mountedRef.current || fsTokenRef.current !== token || !activeRef.current) return;
        if (getFullscreenElement() === el) return;
      } catch {
        /* WebView without Element Fullscreen API falls back to window fullscreen. */
      }
      if (!mountedRef.current || fsTokenRef.current !== token || !activeRef.current || !isDesktop) return;
      fallbackFsRef.current = true;
      setFallbackFs(true);
      setTauriWindowFullscreen(true);
    })();
  }, [playerRootRef, boxRef, closeFallbackFs, keepAlive, wake, isDesktop, suppressScroll]);

  const requestLandscapeOrientation = useCallback(() => {
    if (isDesktop || viewportRef.current.isLand) return;
    forcedOrientationRef.current = true;
    try { void invoke("set_orientation", { landscape: true }).catch(() => {}); } catch { /* ignore */ }
    try {
      (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.("landscape")?.catch(() => {});
    } catch { /* ignore */ }
  }, [isDesktop]);

  const enterFs = useCallback((landscape: boolean) => {
    /* 全屏按钮属于当前已激活条目。即使高度未变，系统回弹或待定吸附的
       scrollTop 也不代表已切剧；取消待定滚动，保留当前条目（#350、#337）。 */
    fsRef.current = true;
    suppressScroll(500);
    setClean(false);
    setFs(true);
    wake();
    keepAlive();
    if (!isDesktop && landscape) requestLandscapeOrientation();
  }, [isDesktop, keepAlive, suppressScroll, setClean, setFs, wake, requestLandscapeOrientation]);

  const exitFs = useCallback(() => {
    fsRef.current = false;
    suppressScroll(500);
    setClean(false);
    setFs(false);
    keepAlive();
    wake();
  }, [setClean, setFs, keepAlive, suppressScroll, wake]);

  useFsOrientation(fs, isDesktop, keepAlive, active, forcedOrientationRef);

  /* 仅在播放页处于活跃态且使用过程中发生真实旋转时同步全屏：
     - 竖屏旋转至横屏 → 自动进入全屏；横屏旋转回竖屏 → 自动退出全屏；
     - 横屏平板冷启动、从其他页面切回首页或点开视频时不主动全屏；
     - 过滤输入法弹出导致的纯高度变化（width 未变或聚焦输入框），避免误触全屏；
     - 旋转回调发生时容器高度往往已变化（或手动全屏已将 scrollTop 归零），绝不用 scrollTop/clientHeight
       反算 index，只清掉待定防抖并锁住滚动抑制窗口（#337）。 */
  useEffect(() => {
    if (isDesktop) return undefined;
    const onViewportChange = (ev?: Event) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (w <= 0 || h <= 0) return;
      const isLand = w > h;
      const prev = viewportRef.current;
      const widthChanged = Math.abs(w - prev.w) > 1;
      const heightChanged = Math.abs(h - prev.h) > 1;
      const orientationFlipped = prev.isLand !== isLand;
      const el = document.activeElement as HTMLElement | null;
      const editing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      const isOrientationEvent = ev?.type === "orientationchange";
      viewportRef.current = { w, h, isLand };
      if (orientationFlipped || heightChanged) suppressScroll(500);
      setVpLandscape(isLand);
      if (!orientationFlipped || !active) return;
      if (isLand && !isOrientationEvent && (!widthChanged || editing)) return;
      if (isLand) {
        fsRef.current = true;
        setClean(false);
        setFs(true);
      } else {
        fsRef.current = false;
        setFs(false);
      }
      keepAlive();
      wake();
    };
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("orientationchange", onViewportChange);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("orientationchange", onViewportChange);
    };
  }, [isDesktop, active, suppressScroll, setClean, setFs, keepAlive, wake]);

  /* 页面重新变为活跃时仅同步视口方向基线，不自动切换全屏，
     确保横屏进入或从其他页面切回首页时保持常规界面，同时为后续旋转提供准确基线。 */
  const prevActiveForLand = useRef(false);
  useEffect(() => {
    const wasActive = prevActiveForLand.current;
    prevActiveForLand.current = active;
    if (isDesktop || !active || wasActive) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;
    const isLand = w > h;
    viewportRef.current = { w, h, isLand };
    setVpLandscape(isLand);
  }, [isDesktop, active]);

  /* 全屏切换或视口旋转后校准滚动容器 scrollTop：
     - 进入全屏时非当前项已隐藏，当前项位于顶部 scrollTop = 0；
     - 退出全屏回到竖屏列表时，立即把 scrollTop 对齐到 index * clientHeight，
       防止错位到其它视频封面（「横屏播放变成别的剧集」的根因）。 */
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !active) return undefined;
    if (fs || fullscreen) {
      anchoredScroll.current = 0;
      el.scrollTop = 0;
      return undefined;
    }
    suppressScroll(400);
    const syncScroll = () => {
      const box = boxRef.current;
      if (!box || !active || fsRef.current || fullscreenRef.current || box.clientHeight <= 0) return;
      lastBoxHeightRef.current = box.clientHeight;
      const top = idxRef.current * box.clientHeight;
      anchoredScroll.current = top;
      box.scrollTop = top;
    };
    syncScroll();
    const raf = requestAnimationFrame(syncScroll);
    const t1 = window.setTimeout(syncScroll, 120);
    const t2 = window.setTimeout(syncScroll, 350);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [boxRef, active, fs, fullscreen, vpLandscape, index, suppressScroll]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      closeFallbackFs();
      window.clearTimeout(swipeTimer.current);
      for (const t of keepAliveTimers.current) window.clearTimeout(t);
      keepAliveTimers.current = [];
    };
  }, [closeFallbackFs]);

  return {
    idsRef,
    index,
    renderIndex,
    fullscreen,
    vpLandscape,
    portraitFit,
    setPortraitFit,
    onScroll,
    go,
    stepDir,
    canStep,
    desktopNext,
    toggleFull,
    enterFs,
    exitFs,
    requestLandscapeOrientation,
  };
}
