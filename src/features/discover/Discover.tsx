import { Button, Surface } from "../../shared/ui/ios/controls";
import { Loader } from "../../shared/ui/ios/effects";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { api, fmt, isMobile } from "../../shared/api/api";
import type { Post, TagGroup, TopicCard, TopicDetail, VideoCard } from "../../shared/api/types";
import { ACTION_TOAST_SLOT, useStore } from "../../shared/model/store";
import { MAX_BLOCKED_TAGS, MAX_PINNED_TAGS, MAX_TAG_LENGTH, useContentPreferences } from "../../shared/model/contentPreferences";
import { AUTO_LOAD_EMPTY_PAGE_LIMIT, useAutoLoadMore } from "../../shared/lib/useAutoLoadMore";
import { Masonry, MediaCard } from "../../shared/ui/cards";
import { FilteredContent } from "../../shared/ui/FilteredContent";
import { InplaceSearch } from "../search/InplaceSearch";
import { Empty, Img } from "../../shared/ui/ui";
import { IBack, IFireF, ILayers, IPin, IPinF, IRefresh, ISearch, ITag } from "../../shared/ui/icons";
import { tr } from "../../shared/i18n";
import { VideoSortMenu } from "../../shared/ui/VideoSortMenu";
import { TagStatusMenu, type WorkStatus } from "./TagStatusMenu";
import { sortVideosByMetric, type VideoSortDirection, type VideoSortMetric } from "../../shared/model/videoSort";
import { loadTagDirectory, peekTagDirectory } from "./useNonEmptyTags";
import { triggerHaptic } from "../../shared/lib/haptics";

const TopicIcon = ILayers;
const TagIcon = ITag;
const TAG_METRIC_PAGE_SIZE = 100;
const TAG_METRIC_MAX_PAGES = 30;

const DISCOVERY_STORAGE_PREFIX = "hghubx_discovery_cache_v1:";
const discoveryMemoryCache = new Map<string, unknown>();

function readDiscoveryCache<T>(key: string): T | null {
  if (discoveryMemoryCache.has(key)) {
    return discoveryMemoryCache.get(key) as T;
  }
  try {
    const raw = localStorage.getItem(`${DISCOVERY_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    discoveryMemoryCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function writeDiscoveryCache<T>(key: string, data: T): void {
  discoveryMemoryCache.set(key, data);
  try {
    localStorage.setItem(`${DISCOVERY_STORAGE_PREFIX}${key}`, JSON.stringify(data));
  } catch { /* Storage may be unavailable or full. */ }
}

/** Retain cached/last good result on refresh (SWR), and never expose another source/line's data. */
function useDiscoveryData<T>(baseKey: string, request: () => Promise<T>) {
  const { lineEpoch, activeSource } = useStore();
  const key = `${activeSource?.id ?? "default"}:${lineEpoch}:${baseKey}`;
  const [state, setState] = useState<{ key: string; data: T | null; loading: boolean; error: string }>(() => {
    const cached = readDiscoveryCache<T>(key);
    return { key, data: cached, loading: cached === null, error: "" };
  });
  const sequence = useRef(0);
  const busy = useRef(false);
  const requestRef = useRef(request);
  requestRef.current = request;
  const load = useCallback(async (manual = false) => {
    if (busy.current) return;
    busy.current = true;
    const token = ++sequence.current;
    const cached = readDiscoveryCache<T>(key);
    setState(previous => {
      const existing = previous.key === key && previous.data !== null ? previous.data : cached;
      return { key, data: existing, loading: manual || existing === null, error: "" };
    });
    try {
      const data = await requestRef.current();
      if (token === sequence.current) {
        writeDiscoveryCache(key, data);
        setState({ key, data, loading: false, error: "" });
      }
    } catch (error) {
      if (token === sequence.current) {
        const message = error instanceof Error ? error.message : tr("加载失败，请重试");
        setState(previous => {
          const existing = previous.key === key && previous.data !== null ? previous.data : cached;
          return {
            key,
            data: existing,
            loading: false,
            error: manual || existing === null ? message : "",
          };
        });
      }
    } finally {
      if (token === sequence.current) busy.current = false;
    }
  }, [key]);
  useEffect(() => {
    busy.current = false;
    void load(false);
    return () => { sequence.current++; busy.current = false; };
  }, [load]);
  const cached = state.key === key ? state.data : readDiscoveryCache<T>(key);
  return {
    data: cached,
    loading: state.key !== key ? cached === null : state.loading,
    err: state.key === key ? state.error : "",
    load: () => load(true),
  };
}

function RefreshStatus({ loading, error, onRetry }: { loading: boolean; error: string; onRetry: () => void }) {
  if (!loading && !error) return null;
  return <div role="status" className="mb-3 flex flex-wrap items-center gap-2 text-[12px] text-mut">
    {loading ? <><Loader className="w-4 h-4" />{tr("正在刷新，保留当前内容…")}</>
      : <><span className="min-w-0 break-words">{tr("刷新失败，保留当前内容。{0}", error)}</span><Button onClick={onRetry} className="px-3 text-primary">{tr("重试")}</Button></>}
  </div>;
}

/* ================= 专题列表页 ================= */
export function TopicsPage({ onBack, wide }: { onBack: () => void; wide: boolean }) {
  const { push, capabilities } = useStore();
  const [searching, setSearching] = useState(false);
  const { data, loading, err, load } = useDiscoveryData("topics", api.topics);
  const items = data?.items ?? [];

  return (
    <div className="ios-page absolute inset-0 bg-bg flex flex-col">
      <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
        <div className="ios-subpage-bar">
          <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
          <span className="w-9 h-9 rounded-[12px] bg-pc text-on-pc flex items-center justify-center shrink-0"><TopicIcon size={18} /></span>
          <div className="flex-1 min-w-0">
            <h1 className="text-[17px] font-bold text-on leading-tight">{tr("专题")}</h1>
            <div className="text-[12px] text-mut leading-tight mt-0.5">{loading && !items.length ? tr("加载中…") : tr("{0} 个专辑", items.length)}</div>
          </div>
          {capabilities.search && <Button onClick={() => setSearching(true)} aria-label={tr("搜索")} className="ios-nav-btn"><ISearch size={18} /></Button>}
          <Button aria-label={tr("刷新")} disabled={loading} aria-busy={loading} onClick={() => void load()} className="ios-nav-btn">{loading ? <Loader className="w-4 h-4" /> : <IRefresh size={18} />}</Button>
        </div>
      </div>

      <div className="flex-1 scroll-y pt-3.5 pb-8" aria-busy={loading}>
        {items.length > 0 && <RefreshStatus loading={loading} error={err} onRetry={() => void load()} />}
        {loading && !items.length ? (
          <div className="flex justify-center py-12"><Loader className="w-8 h-8 spinner" /></div>
        ) : err && !items.length ? (
          <Empty icon={<TopicIcon size={26} />} title={tr("专题加载失败")} sub={err} action={tr("重试")} onAction={load} />
        ) : items.length ? (
          <div className={`grid gap-3.5 ${wide ? "grid-cols-3 xl:grid-cols-4" : "grid-cols-2"}`}>
            {items.map((t) => (
              <Button key={t.id} onClick={() => push({ kind: "topic", slug: t.slug, name: t.title })}
                title={t.title} className="ios-topic-card min-w-0 text-left pressable a-rise">
                <div className="relative w-full" style={{ paddingTop: "56.25%" }}>
                  <Img src={t.cover} />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                  <span className="absolute bottom-2 left-2.5 inline-flex items-center h-6 px-2.5 rounded-full bg-black/62 border border-white/15 backdrop-blur-sm text-[11.5px] font-semibold text-white/95 tabular-nums">{tr("{0} 部", t.video_count ?? 0)}</span>
                </div>
                <div className="px-3 py-2.5">
                  <div className="text-[14px] font-semibold text-on clamp-1 leading-snug">{t.title}</div>
                </div>
              </Button>
            ))}
          </div>
        ) : (
          <Empty icon={<TopicIcon size={26} />} title={tr("暂无专题")} />
        )}
        {wide && <div className="h-2" />}
      </div>
      {searching && capabilities.search && <InplaceSearch kind="video" wide={wide} onClose={() => setSearching(false)} onOpenVideo={(v, list, kw) => push({ kind: "feed", videoIds: list.map((x) => x.id), index: list.findIndex((x) => x.id === v.id), title: kw ? tr("搜索 · {0}", kw) : tr("搜索 · 专题") })} />}
    </div>
  );
}

/* ================= 专题详情页 ================= */
export function TopicPage({ slug, name, onBack, wide }: { slug: string; name: string; onBack: () => void; wide: boolean }) {
  const { push, lineEpoch, capabilities } = useStore();
  const { preferences, blockReason } = useContentPreferences();
  const filtering = !preferences.paused && (preferences.blockedTags.length > 0 || preferences.hideUntagged);
  const blockReasonRef = useRef(blockReason);
  blockReasonRef.current = blockReason;
  const filteringRef = useRef(filtering);
  filteringRef.current = filtering;
  const [searching, setSearching] = useState(false);
  const [introExpanded, setIntroExpanded] = useState(false);
  const [emptyStreak, setEmptyStreak] = useState(0);
  const introId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{
    topic: TopicDetail["topic"] | null;
    related: TopicCard[];
    videos: VideoCard[];
    page: number;
    pages: number;
    total: number;
    loading: boolean;
    loadingMore: boolean;
    error: string;
  }>({ topic: null, related: [], videos: [], page: 0, pages: 1, total: 0, loading: true, loadingMore: false, error: "" });
  const sequence = useRef(0);
  const busy = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const load = useCallback(async (page = 1, reset = false) => {
    if (busy.current) return;
    busy.current = true;
    const token = reset ? ++sequence.current : sequence.current;
    if (reset) setEmptyStreak(0);
    setState(previous => reset
      ? { ...previous, topic: null, related: [], videos: [], page: 0, pages: 1, total: 0, loading: true, loadingMore: false, error: "" }
      : { ...previous, loading: false, loadingMore: true, error: "" });
    try {
      const data = await api.topic(slug, page, 20);
      if (token !== sequence.current) return;
      const incoming = data?.videos?.items ?? [];
      if (filteringRef.current && incoming.length > 0) {
        const visibleCount = incoming.filter(video => !blockReasonRef.current(video.tags)).length;
        setEmptyStreak(prev => (visibleCount > 0 ? 0 : (reset ? 1 : prev + 1)));
      } else {
        setEmptyStreak(0);
      }
      setState(previous => {
        const seen = new Set(reset ? [] : previous.videos.map(video => video.id));
        const videos = [...(reset ? [] : previous.videos), ...incoming.filter(video => !seen.has(video.id))];
        return {
          topic: data?.topic ?? previous.topic,
          related: data?.related ?? previous.related,
          videos,
          page: data?.videos?.pagination?.page ?? page,
          pages: Math.max(1, data?.videos?.pagination?.pages ?? page),
          total: Math.max(videos.length, data?.videos?.pagination?.total ?? videos.length),
          loading: false,
          loadingMore: false,
          error: "",
        };
      });
    } catch (error) {
      if (token === sequence.current) {
        setState(previous => ({
          ...previous,
          loading: false,
          loadingMore: false,
          error: error instanceof Error ? error.message : tr("加载失败，请重试"),
        }));
      }
    } finally {
      if (token === sequence.current) busy.current = false;
    }
  }, [slug, lineEpoch]);

  const loadMore = () => {
    const current = stateRef.current;
    if (current.loading || current.loadingMore || current.page >= current.pages) return;
    void load(current.page + 1);
  };

  useEffect(() => {
    busy.current = false;
    setIntroExpanded(false);
    setSearching(false);
    void load(1, true);
    return () => { sequence.current++; busy.current = false; };
  }, [load]);

  const { topic, related, videos, page, pages, total, loading, loadingMore, error } = state;
  const hasMore = page < pages;
  useEffect(() => { setEmptyStreak(0); }, [filtering, preferences.blockedTags, preferences.hideUntagged]);
  const autoLoadPaused = filtering && emptyStreak >= AUTO_LOAD_EMPTY_PAGE_LIMIT;

  useAutoLoadMore({
    scrollRef,
    sentinelRef,
    enabled: !loading && !loadingMore && !error && hasMore && !autoLoadPaused,
    watchKey: `${page}:${pages}:${videos.length}`,
    onLoadMore: loadMore,
    rootMargin: "260px",
  });

  return (
    <div className="ios-page absolute inset-0 bg-bg flex flex-col">
      <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
        <div className="ios-subpage-bar">
          <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
          <div className="flex-1 min-w-0">
            <h1 className="text-[17px] font-bold text-on leading-tight truncate" title={topic?.title || name}>{topic?.title || name}</h1>
            <div className="text-[12px] text-mut leading-tight mt-0.5">{loading ? tr("加载中…") : tr("已加载 {0} / {1} 部", videos.length, total)}</div>
          </div>
          {capabilities.search && <Button onClick={() => setSearching(true)} aria-label={tr("搜索")} className="ios-nav-btn"><ISearch size={18} /></Button>}
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 scroll-y pt-3.5 pb-8" aria-busy={loading}>
        {topic?.intro && <section className="mb-4" aria-label={tr("专题简介")}>
          <p id={introId} className={`text-[13px] text-mut leading-relaxed break-words ${introExpanded ? "" : "clamp-3"}`}>{topic.intro}</p>
          <Button aria-expanded={introExpanded} aria-controls={introId} onClick={() => setIntroExpanded(value => !value)} className="mt-1 inline-flex items-center min-h-9 px-0 text-[12px] font-medium text-primary">{introExpanded ? tr("收起简介") : tr("展开简介")}</Button>
        </section>}
        {related.length > 0 && (
          <div className="mb-5">
            <h2 className="text-[13.5px] font-bold text-on/90 mb-2.5">{tr("相关专题")}</h2>
            <div className="scroll-x flex gap-3 snap-x">
              {related.map((r) => (
                <Button key={r.id} onClick={() => push({ kind: "topic", slug: r.slug, name: r.title })}
                  className="ios-topic-card w-[156px] shrink-0 text-left snap-start pressable">
                  <div className="relative w-full" style={{ paddingTop: "56.25%" }}>
                    <Img src={r.cover} />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent" />
                    <span className="absolute bottom-1.5 left-2 inline-flex items-center h-5 px-2 rounded-full bg-black/62 border border-white/15 text-[11px] font-semibold text-white/95 tabular-nums">{tr("{0} 部", r.video_count ?? 0)}</span>
                  </div>
                  <div className="px-2.5 py-2">
                    <div className="text-[12.5px] font-semibold text-on clamp-1 leading-snug">{r.title}</div>
                  </div>
                </Button>
              ))}
            </div>
          </div>
        )}

        {loading && !videos.length ? (
          <div className="flex justify-center py-12"><Loader className="w-8 h-8 spinner" /></div>
        ) : error && !videos.length ? (
          <Empty icon={<TopicIcon size={26} />} title={tr("加载失败")} sub={error} action={tr("重试")} onAction={() => void load(1, true)} />
        ) : videos.length ? (
          <Masonry videos={videos} scopeKey={slug} wide={wide} onOpen={(v, visible) => push({ kind: "feed", videoIds: visible.map((x) => x.id), index: visible.findIndex((x) => x.id === v.id), title: topic?.title || name })} />
        ) : (
          <Empty icon={<TopicIcon size={26} />} title={tr("暂无内容")} />
        )}
        {error && videos.length > 0 && <div role="alert" className="mt-3 flex flex-wrap items-center justify-center gap-2 text-[13px] text-danger">
          <span className="min-w-0 break-words">{tr("加载更多失败：{0}", error)}</span>
          <Button disabled={loadingMore} onClick={loadMore} className="px-3 text-primary">{tr("重试")}</Button>
        </div>}
        {loadingMore && <div className="flex justify-center py-3"><Loader label={tr("正在加载更多专题影片")} className="w-6 h-6" /></div>}
        {!loading && !loadingMore && !error && hasMore && autoLoadPaused && <Button variant="secondary" onClick={() => { setEmptyStreak(0); loadMore(); }} className="mt-3 w-full text-[13px]">{tr("加载更多（{0}/{1}）", videos.length, total)}</Button>}
        {!loading && !loadingMore && !hasMore && videos.length > 0 && <div className="py-3 text-center text-[12px] text-dim">{tr("已加载全部 {0} 部", total)}</div>}
        <div ref={sentinelRef} className="h-6" aria-hidden="true" />
        {wide && <div className="h-2" />}
      </div>
      {searching && capabilities.search && <InplaceSearch kind="video" wide={wide} onClose={() => setSearching(false)} onOpenVideo={(v, list, kw) => push({ kind: "feed", videoIds: list.map((x) => x.id), index: list.findIndex((x) => x.id === v.id), title: kw ? tr("搜索 · {0}", kw) : tr("搜索") })} />}
    </div>
  );
}

/* ================= 标签聚合页 ================= */
const TAG_PIN_HOLD_MS = 600;
const TAG_PIN_MOVE_PX = 10;

/** A tag chip that opens on tap and toggles its pinned state on a deliberate hold. */
function TagPinChip({ name, hotScore, pinned, board = false, onOpen, onTogglePin }: {
  name: string; hotScore?: number; pinned: boolean; board?: boolean;
  onOpen: () => void; onTogglePin: (name: string) => void;
}) {
  const [pressing, setPressing] = useState(false);
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  const suppressClick = useRef(false);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const cancelHold = useCallback(() => {
    clearTimer();
    origin.current = null;
    setPressing(false);
  }, [clearTimer]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const pointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    clearTimer();
    longPressed.current = false;
    suppressClick.current = false;
    origin.current = { x: event.clientX, y: event.clientY };
    setPressing(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      longPressed.current = true;
      suppressClick.current = true;
      origin.current = null;
      setPressing(false);
      triggerHaptic("medium");
      onTogglePin(name);
    }, TAG_PIN_HOLD_MS);
  };
  const pointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (longPressed.current || !origin.current) return;
    if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > TAG_PIN_MOVE_PX) cancelHold();
  };
  const pointerUp = () => {
    clearTimer();
    origin.current = null;
    setPressing(false);
  };
  const pointerCancel = () => {
    cancelHold();
    longPressed.current = false;
    suppressClick.current = false;
  };
  const click = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onOpen();
  };

  return <Button type="button" aria-label={pinned ? tr("长按取消置顶：{0}", name) : tr("长按置顶：{0}", name)}
    data-tag-name={name} data-pinned={pinned ? "true" : undefined} data-pin-surface={board ? "board" : "group"} data-pressing={pressing ? "true" : undefined}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerCancel}
    onPointerLeave={cancelHold} onClick={click} onContextMenu={event => {
      event.preventDefault();
      if (!isMobile) onTogglePin(name);
    }}
    className="ios-filter-pill tag-pin-pill max-w-full min-w-0 gap-1.5 text-left">
    <span className="min-w-0 whitespace-normal break-words text-on/95">{name}</span>
    {!!hotScore && <span aria-label={tr("热度 {0}", fmt(hotScore))} className="shrink-0 inline-flex items-center gap-0.5 text-[11.5px] font-medium text-dim tabular-nums"><IFireF size={11} className="text-primary/85" />{fmt(hotScore)}</span>}
  </Button>;
}

export function TagsPage({ onBack, wide }: { onBack: () => void; wide: boolean }) {
  const { push, toast, lineEpoch, activeSource, sourceStateStatus, capabilities } = useStore();
  const { preferences, isTagPinned, togglePinnedTag } = useContentPreferences();
  const pinnedTags = preferences.pinnedTags;
  const [searching, setSearching] = useState(false);
  const cacheKey = `${activeSource?.id ?? "default"}:${lineEpoch}`;
  const sourceReady = sourceStateStatus !== "loading";
  const [state, setState] = useState<{ key: string; groups: TagGroup[] | null; loading: boolean; error: string }>(() => {
    const cached = sourceReady ? peekTagDirectory(cacheKey) : null;
    return { key: cacheKey, groups: cached, loading: cached === null, error: "" };
  });
  const sequence = useRef(0);
  const busy = useRef(false);

  const load = useCallback(async (force = false) => {
    if (!sourceReady) return;
    if (busy.current && !force) return;
    busy.current = true;
    const token = ++sequence.current;
    const cached = force ? null : peekTagDirectory(cacheKey);
    if (!force && cached !== null) {
      setState({ key: cacheKey, groups: cached, loading: false, error: "" });
      busy.current = false;
      return;
    }
    setState(previous => {
      const existing = previous.key === cacheKey ? previous.groups : cached;
      return { key: cacheKey, groups: existing, loading: true, error: "" };
    });
    try {
      const categories = await loadTagDirectory(cacheKey, {
        force,
        postsEnabled: capabilities.posts,
        fallbackLabel: tr("热门标签"),
      });
      if (token === sequence.current) {
        setState({ key: cacheKey, groups: categories, loading: false, error: "" });
      }
    } catch (error) {
      if (token === sequence.current) {
        const message = error instanceof Error ? error.message : tr("标签加载失败，请重试");
        setState(previous => {
          const existing = previous.key === cacheKey ? previous.groups : null;
          return { key: cacheKey, groups: existing, loading: false, error: message };
        });
      }
    } finally {
      if (token === sequence.current) busy.current = false;
    }
  }, [cacheKey, capabilities.posts, sourceReady]);

  useEffect(() => {
    if (!sourceReady) return;
    busy.current = false;
    void load(false);
    return () => { sequence.current++; busy.current = false; };
  }, [load, sourceReady]);

  const groups = useMemo(() => (state.key === cacheKey && state.groups ? state.groups : []), [cacheKey, state.groups, state.key]);
  const loading = !sourceReady || state.loading;
  const err = state.key === cacheKey ? state.error : "";

  const refresh = useCallback(async () => {
    await load(true);
  }, [load]);

  const totalTags = groups.reduce((sum, g) => sum + (g.tags?.length || 0), 0);
  const togglePin = useCallback((name: string) => {
    const currentlyPinned = isTagPinned(name);
    if (!currentlyPinned && pinnedTags.length >= MAX_PINNED_TAGS) {
      toast(tr("最多置顶 {0} 个标签", MAX_PINNED_TAGS), "info", ACTION_TOAST_SLOT);
      return;
    }
    togglePinnedTag(name);
    toast(currentlyPinned ? tr("已取消置顶：{0}", name) : tr("已置顶标签：{0}", name), currentlyPinned ? "info" : "ok", ACTION_TOAST_SLOT);
  }, [isTagPinned, pinnedTags.length, toast, togglePinnedTag]);

  return (
    <div className="ios-page absolute inset-0 bg-bg flex flex-col">
      <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
        <div className="ios-subpage-bar">
          <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
          <span className="w-9 h-9 rounded-[12px] bg-pc text-on-pc flex items-center justify-center shrink-0"><TagIcon size={18} /></span>
          <div className="flex-1 min-w-0">
            <h1 className="text-[17px] font-bold text-on leading-tight">{tr("标签")}</h1>
            <div className="text-[12px] text-mut leading-tight mt-0.5">{loading && !groups.length ? tr("加载中…") : tr("{0} 个标签 · {1} 组", totalTags, groups.length)}</div>
          </div>
          {capabilities.search && <Button onClick={() => setSearching(true)} aria-label={tr("搜索")} className="ios-nav-btn"><ISearch size={18} /></Button>}
          <Button aria-label={tr("刷新")} disabled={loading} aria-busy={loading} onClick={() => void refresh()} className="ios-nav-btn">{loading ? <Loader className="w-4 h-4" /> : <IRefresh size={18} />}</Button>
        </div>
      </div>

      <div className="flex-1 scroll-y pt-3.5 pb-8" aria-busy={loading}>
        {groups.length > 0 && <RefreshStatus loading={loading} error={err} onRetry={() => void refresh()} />}
        {groups.length > 0 && <Surface data-pin-board className="mb-3.5 rounded-[22px] bg-s1 p-4 a-rise" aria-label={tr("置顶标签")}>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[14.5px] font-bold text-on"><IPin size={15} className="text-primary" />{tr("置顶标签")}</h2>
            <span className="text-[12px] text-dim tabular-nums" aria-live="polite">{tr("{0} 个", pinnedTags.length)}</span>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-mut">{pinnedTags.length ? tr("长按标签置顶，再长按取消") : tr("长按下方标签可置顶")}</p>
          {pinnedTags.length > 0 && <div className="mt-3 flex flex-wrap gap-2">
            {pinnedTags.map(name => <TagPinChip key={name} name={name} pinned board onOpen={() => push({ kind: "tag", tag: name, name })} onTogglePin={togglePin} />)}
          </div>}
        </Surface>}
        {loading && !groups.length ? (
          <div className="flex justify-center py-12"><Loader className="w-8 h-8 spinner" /></div>
        ) : err && !groups.length ? (
          <Empty icon={<TagIcon size={26} />} title={tr("标签加载失败")} sub={err} action={tr("重试")} onAction={() => void refresh()} />
        ) : groups.length ? (
          <div className={`grid gap-3.5 ${wide && groups.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>{groups.map((g) => (
            <Surface key={g.name} className="rounded-[22px] bg-s1 p-4 a-rise">
              <div className="flex items-baseline justify-between gap-2 mb-3">
                <h2 className="text-[14.5px] font-bold text-on">{g.name}</h2>
                <span className="text-[12px] text-dim tabular-nums">{tr("{0} 个", g.tags?.length || 0)}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {g.tags.map((t) => (
                  <TagPinChip key={`${g.name}:${t.id}`} name={t.name} hotScore={t.hot_score} pinned={isTagPinned(t.name)}
                    onOpen={() => push({ kind: "tag", tag: t.name, name: t.name })} onTogglePin={togglePin} />
                ))}
              </div>
            </Surface>
          ))}</div>
        ) : (
          <Empty icon={<TagIcon size={26} />} title={tr("暂无标签")} />
        )}
        {wide && <div className="h-2" />}
      </div>
      {searching && capabilities.search && <InplaceSearch kind="video" wide={wide} onClose={() => setSearching(false)} onOpenVideo={(v, list, kw) => push({ kind: "feed", videoIds: list.map((x) => x.id), index: list.findIndex((x) => x.id === v.id), title: kw ? tr("搜索 · {0}", kw) : tr("搜索 · 标签") })} />}
    </div>
  );
}

/* ================= 标签视频页 ================= */
export function TagPage({ tag, name, onBack, wide }: { tag: string; name: string; onBack: () => void; wide: boolean }) {
  const { push, lineEpoch, toast, capabilities } = useStore();
  const { preferences, storageError, isTagBlocked, blockTags, unblockTag, blockReason, isTagPinned, togglePinnedTag } = useContentPreferences();
  const filtering = !preferences.paused && (preferences.blockedTags.length > 0 || preferences.hideUntagged);
  const blockReasonRef = useRef(blockReason);
  blockReasonRef.current = blockReason;
  const filteringRef = useRef(filtering);
  filteringRef.current = filtering;
  const tagBlocked = isTagBlocked(name);
  const tagPinned = isTagPinned(name);
  const cannotAdd = !name.trim() || name.trim().length > MAX_TAG_LENGTH || preferences.blockedTags.length >= MAX_BLOCKED_TAGS;
  const [videos, setVideos] = useState<VideoCard[]>([]);
  const [metricSort, setMetricSort] = useState<VideoSortMetric>("default");
  const [metricDirection, setMetricDirection] = useState<VideoSortDirection>("desc");
  const [workStatus, setWorkStatus] = useState<WorkStatus>("all");
  const [metricVisible, setMetricVisible] = useState(20);
  const [allVideosLoaded, setAllVideosLoaded] = useState(false);
  const metricLoaded = useRef(false);
  const [posts, setPosts] = useState<Post[]>([]);
  const [videoPage, setVideoPage] = useState(0);
  const [postPage, setPostPage] = useState(0);
  const [videoPages, setVideoPages] = useState(1);
  const [postPages, setPostPages] = useState(1);
  const [videoTotal, setVideoTotal] = useState(0);
  const [postTotal, setPostTotal] = useState(0);
  const [videoLoading, setVideoLoading] = useState(true);
  const [postLoading, setPostLoading] = useState(true);
  const [videoErr, setVideoErr] = useState("");
  const [postErr, setPostErr] = useState("");
  const [videoEmptyStreak, setVideoEmptyStreak] = useState(0);
  const [postEmptyStreak, setPostEmptyStreak] = useState(0);
  const [loadedVideoTag, setLoadedVideoTag] = useState("");
  const [loadedPostTag, setLoadedPostTag] = useState("");
  const busy = useRef({ video: false, post: false });
  const allVideosLoading = useRef(false);
  const sequence = useRef({ video: 0, post: 0 });
  const videoSentinel = useRef<HTMLDivElement>(null);
  const postSentinel = useRef<HTMLDivElement>(null);
  const scrollContainer = useRef<HTMLDivElement>(null);
  const currentVideos = loadedVideoTag === tag;
  const currentPosts = loadedPostTag === tag;
  const statusCounts = useMemo(() => allVideosLoaded ? {
    ongoing: videos.filter(video => !video.is_finished).length,
    finished: videos.filter(video => video.is_finished).length,
  } : null, [allVideosLoaded, videos]);
  const statusVideos = useMemo(
    () => workStatus === "all" ? videos : videos.filter(video => workStatus === "finished" ? video.is_finished : !video.is_finished),
    [videos, workStatus],
  );
  const sortedVideos = useMemo(
    () => currentVideos ? sortVideosByMetric(statusVideos, metricSort, metricDirection) : [],
    [currentVideos, statusVideos, metricSort, metricDirection],
  );
  const localPaging = allVideosLoaded || metricSort !== "default" || workStatus !== "all";
  const visibleVideos = localPaging ? sortedVideos.slice(0, metricVisible) : sortedVideos;
  const visiblePosts = currentPosts ? posts : [];

  const loadAllVideos = async () => {
    if (allVideosLoading.current) return;
    allVideosLoading.current = true;
    busy.current.video = true;
    const token = ++sequence.current.video;
    setVideoLoading(true);
    setVideoErr("");
    setVideoEmptyStreak(0);
    setMetricVisible(20);
    let all: VideoCard[] = [];
    let totalPages = 1;
    let requestedPages = 1;
    const fetchTagVideos = async (pageNum: number, pageSize: number) => {
      try {
        return await api.tagVideos(tag, pageNum, pageSize);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error ?? "");
        if (/未实现|unimplemented|not implemented/i.test(msg)) {
          return api.search(name, pageNum, pageSize, "video");
        }
        throw error;
      }
    };
    try {
      const first = await fetchTagVideos(1, TAG_METRIC_PAGE_SIZE);
      if (sequence.current.video !== token) return;
      totalPages = Math.max(1, first?.pagination?.pages || 1);
      requestedPages = Math.min(totalPages, TAG_METRIC_MAX_PAGES);
      all = first?.items ?? [];
      for (let start = 2; start <= requestedPages; start += 4) {
        const batch: Promise<Awaited<ReturnType<typeof api.tagVideos>>>[] = [];
        for (let p = start; p < Math.min(start + 4, requestedPages + 1); p += 1) {
          batch.push(fetchTagVideos(p, TAG_METRIC_PAGE_SIZE));
        }
        const results = await Promise.all(batch);
        if (sequence.current.video !== token) return;
        for (const result of results) all.push(...(result?.items ?? []));
      }
      if (sequence.current.video !== token) return;
      const seen = new Set<number>();
      const unique = all.filter(item => !seen.has(item.id) && !!seen.add(item.id));
      setVideos(unique);
      setLoadedVideoTag(tag);
      setVideoPage(requestedPages);
      setVideoPages(totalPages);
      setVideoTotal(first?.pagination?.total || unique.length);
      metricLoaded.current = true;
      setAllVideosLoaded(true);
    } catch (error) {
      if (sequence.current.video !== token) return;
      if (all.length) {
        const seen = new Set<number>();
        setVideos(all.filter(item => !seen.has(item.id) && !!seen.add(item.id)));
        setLoadedVideoTag(tag);
        setVideoPage(requestedPages);
        setVideoPages(totalPages);
      }
      const message = error instanceof Error ? error.message : tr("加载失败，请重试");
      setVideoErr(message);
      setAllVideosLoaded(false);
    } finally {
      allVideosLoading.current = false;
      if (sequence.current.video === token) {
        busy.current.video = false;
        setVideoLoading(false);
      }
    }
  };

  const load = useCallback(async (kind: "video" | "post", next: number, reset = false) => {
    if (busy.current[kind] && !reset) return;
    busy.current[kind] = true;
    const token = ++sequence.current[kind];
    if (kind === "video") { setVideoLoading(true); setVideoErr(""); if (reset) setVideoEmptyStreak(0); }
    else { setPostLoading(true); setPostErr(""); if (reset) setPostEmptyStreak(0); }
    try {
      if (kind === "video") {
        let result;
        try {
          result = await api.tagVideos(tag, next, 20);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error ?? "");
          if (/未实现|unimplemented|not implemented/i.test(msg)) {
            result = await api.search(name, next, 20, "video");
          } else {
            throw error;
          }
        }
        if (sequence.current.video !== token) return;
        const incoming = result?.items ?? [];
        setVideos(previous => {
          const base = reset ? [] : previous;
          const seen = new Set(base.map(item => item.id));
          return [...base, ...incoming.filter(item => !seen.has(item.id))];
        });
        if (filteringRef.current && incoming.length > 0) {
          const visibleCount = incoming.filter(item => !blockReasonRef.current(item.tags)).length;
          setVideoEmptyStreak(prev => (visibleCount > 0 ? 0 : (reset ? 1 : prev + 1)));
        } else {
          setVideoEmptyStreak(0);
        }
        setLoadedVideoTag(tag); setVideoPage(next); setVideoPages(result?.pagination?.pages || next); setVideoTotal(result?.pagination?.total || 0);
      } else {
        const result = await api.postTag(name, next, 20);
        if (sequence.current.post !== token) return;
        const incoming = result?.items ?? [];
        setPosts(previous => {
          const base = reset ? [] : previous;
          const seen = new Set(base.map(item => item.id));
          return [...base, ...incoming.filter(item => !seen.has(item.id))];
        });
        if (filteringRef.current && incoming.length > 0) {
          const visibleCount = incoming.filter(item => !blockReasonRef.current(item.tags)).length;
          setPostEmptyStreak(prev => (visibleCount > 0 ? 0 : (reset ? 1 : prev + 1)));
        } else {
          setPostEmptyStreak(0);
        }
        setLoadedPostTag(tag); setPostPage(next); setPostPages(result?.pagination?.pages || next); setPostTotal(result?.pagination?.total || 0);
      }
    } catch (error) {
      if (sequence.current[kind] === token) {
        const message = error instanceof Error ? error.message : tr("加载失败，请重试");
        if (kind === "video") setVideoErr(message); else setPostErr(message);
      }
    } finally {
      if (sequence.current[kind] === token) {
        busy.current[kind] = false;
        if (kind === "video") setVideoLoading(false); else setPostLoading(false);
      }
    }
  }, [tag, name]);
  const togglePin = useCallback(() => {
    if (!tagPinned && preferences.pinnedTags.length >= MAX_PINNED_TAGS) {
      toast(tr("最多置顶 {0} 个标签", MAX_PINNED_TAGS), "info", ACTION_TOAST_SLOT);
      return;
    }
    togglePinnedTag(name);
    toast(tagPinned ? tr("已取消置顶：{0}", name) : tr("已置顶标签：{0}", name), tagPinned ? "info" : "ok", ACTION_TOAST_SLOT);
  }, [name, preferences.pinnedTags.length, tagPinned, toast, togglePinnedTag]);
  const changeMetricSort = (value: VideoSortMetric, direction: VideoSortDirection = "desc") => {
    if (value === metricSort && direction === metricDirection) return;
    if (scrollContainer.current) scrollContainer.current.scrollTop = 0;
    setMetricVisible(20);
    if (value === "default") {
      setMetricSort("default");
      setMetricDirection("desc");
      setMetricVisible(20);
      if (allVideosLoaded) return;
      metricLoaded.current = false;
      setVideos([]); setLoadedVideoTag(""); setVideoPage(0); setVideoPages(1); setVideoTotal(0);
      void load("video", 1, true);
      return;
    }
    const metricChanged = value !== metricSort;
    setMetricSort(value);
    setMetricDirection(direction);
    if (!metricChanged) return;
    if (allVideosLoaded) return;
    void loadAllVideos();
  };
  const changeWorkStatus = (value: WorkStatus) => {
    if (value === workStatus) return;
    if (scrollContainer.current) scrollContainer.current.scrollTop = 0;
    setMetricVisible(20);
    setWorkStatus(value);
    if (value !== "all" && !allVideosLoaded) void loadAllVideos();
  };
  useEffect(() => {
    sequence.current.video++; sequence.current.post++;
    busy.current.video = false; busy.current.post = false;
    allVideosLoading.current = false;
    setVideos([]); setPosts([]); setLoadedVideoTag(""); setLoadedPostTag("");
    setMetricSort("default"); setMetricDirection("desc"); setWorkStatus("all"); setMetricVisible(20); metricLoaded.current = false; setAllVideosLoaded(false);
    setVideoPage(0); setPostPage(0); setVideoPages(1); setPostPages(1); setVideoTotal(0); setPostTotal(0);
    setVideoLoading(true); setPostLoading(capabilities.posts); setVideoErr(""); setPostErr("");
    setVideoEmptyStreak(0); setPostEmptyStreak(0);
    if (scrollContainer.current) scrollContainer.current.scrollTop = 0;
    void load("video", 1, true);
    if (capabilities.posts) void load("post", 1, true);
    else setLoadedPostTag(tag);
    return () => { sequence.current.video++; sequence.current.post++; busy.current.video = false; busy.current.post = false; };
  }, [load, tag, lineEpoch, capabilities.posts]);
  useEffect(() => { setVideoEmptyStreak(0); setPostEmptyStreak(0); }, [filtering, preferences.blockedTags, preferences.hideUntagged]);
  const videoAutoLoadPaused = filtering && videoEmptyStreak >= AUTO_LOAD_EMPTY_PAGE_LIMIT;
  const postAutoLoadPaused = filtering && postEmptyStreak >= AUTO_LOAD_EMPTY_PAGE_LIMIT;
  useAutoLoadMore({
    scrollRef: scrollContainer,
    sentinelRef: videoSentinel,
    enabled: !videoErr && !videoLoading
      && (localPaging ? metricVisible < sortedVideos.length : videoPage < videoPages && !videoAutoLoadPaused),
    watchKey: `${videoPage}:${videoPages}:${videos.length}:${metricSort}:${metricDirection}:${workStatus}:${metricVisible}:${allVideosLoaded}`,
    onLoadMore: () => {
      if (localPaging) {
        setMetricVisible(count => Math.min(count + 20, sortedVideos.length));
      } else {
        void load("video", videoPage + 1);
      }
    },
    rootMargin: "300px",
  });
  useAutoLoadMore({
    scrollRef: scrollContainer,
    sentinelRef: postSentinel,
    enabled: capabilities.posts && !postErr && !postLoading && postPage < postPages && !postAutoLoadPaused,
    watchKey: `${postPage}:${postPages}:${posts.length}`,
    onLoadMore: () => { void load("post", postPage + 1); },
    rootMargin: "300px",
  });

  return (
    <div className="ios-page absolute inset-0 bg-bg flex flex-col">
      <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
        <div className="ios-subpage-bar">
          <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
          <span className="w-9 h-9 rounded-[12px] bg-pc text-on-pc flex items-center justify-center shrink-0"><TagIcon size={18} /></span>
          <div className="flex-1 min-w-0">
            <h1 className="text-[17px] font-bold text-on leading-tight truncate" title={name}>{name}</h1>
            <div role="status" className="text-[12px] text-mut leading-tight mt-0.5 tabular-nums">
              {capabilities.posts
                ? tr("视频 {0} · 帖子 {1}", currentVideos ? videoTotal : 0, currentPosts ? postTotal : 0)
                : tr("视频 {0}", currentVideos ? videoTotal : 0)}
            </div>
          </div>
          <Button onClick={togglePin} aria-pressed={tagPinned} aria-label={tagPinned ? tr("取消置顶此标签") : tr("置顶此标签")}
            title={tagPinned ? tr("取消置顶此标签") : tr("置顶此标签")} className="tag-page-pin">
            <IPinF size={18} className="tag-page-pin-icon" />
          </Button>
        </div>
      </div>
      <div ref={scrollContainer} className="flex-1 scroll-y pt-3.5 pb-8" aria-busy={videoLoading || (capabilities.posts && (postLoading || !currentPosts)) || !currentVideos}>
        <Surface className="mb-4 rounded-[20px] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="min-w-0 text-[13px] text-mut">{tagBlocked ? tr("此标签已加入屏蔽列表") : tr("标签筛选偏好")}</p>
            <div className="flex items-center gap-2 ml-auto">
              <Button className="inline-flex items-center min-h-10 px-2.5 text-[12.5px] font-medium text-mut hover:text-on"
                onClick={() => push({ kind: "settings", section: "内容偏好" })}>{tr("管理屏蔽标签")}</Button>
              <Button style={{ minBlockSize: 38 }} disabled={!tagBlocked && cannotAdd} aria-pressed={tagBlocked}
                onClick={() => tagBlocked ? unblockTag(name) : blockTags([name])}
                className={`inline-flex items-center justify-center rounded-(--r-ctl) px-3.5 text-[13px] font-semibold border ${tagBlocked ? "bg-pc text-on-pc border-transparent" : "bg-s1 text-on border-[var(--ios-edge)] shadow-xs"}`}>{tagBlocked ? tr("取消屏蔽此标签") : tr("屏蔽此标签")}</Button>
            </div>
          </div>
          {preferences.paused && <p role="status" className="mt-2 text-[12px] text-mut">{tr("屏蔽已暂停，新增标签会保存，恢复后生效。")}</p>}
          {!tagBlocked && cannotAdd && <p role="status" className="mt-2 text-[12px] text-mut">{name.trim().length > MAX_TAG_LENGTH ? tr("标签过长，请在内容偏好中管理。") : tr("已达到 {0} 个标签上限。", MAX_BLOCKED_TAGS)}</p>}
          {storageError && <p role="alert" className="mt-2 text-[13px] text-danger">{storageError}</p>}
        </Surface>
        {videoLoading && !visibleVideos.length && <div className="flex justify-center py-8"><Loader className="w-7 h-7 spinner" /></div>}
        {videoErr && !visibleVideos.length && <Empty icon={<TagIcon size={26} />} title={tr("视频加载失败")} sub={videoErr} action={tr("重试")} onAction={() => void (localPaging ? loadAllVideos() : load("video", 1, true))} />}
        {visibleVideos.length > 0 && <section className="mb-6">
          <div className="mb-3 flex items-center gap-2">
            <TagStatusMenu total={videoTotal} status={workStatus} counts={statusCounts} onChange={changeWorkStatus} />
            <VideoSortMenu className="ml-auto" value={metricSort} direction={metricDirection} onChange={changeMetricSort} />
          </div>
          <Masonry videos={visibleVideos} scopeKey={`tag-video:${tag}:${metricSort}:${metricDirection}:${workStatus}`} wide={wide} onOpen={(v, visible) => push({ kind: "feed", videoIds: visible.map(x => x.id), index: visible.findIndex(x => x.id === v.id), title: name })} />
        </section>}
        <div ref={videoSentinel} className="h-2" aria-hidden="true" />
        {videoErr && visibleVideos.length > 0 && <div role="status" className="flex flex-wrap items-center justify-center gap-2 py-2 text-[12px] text-mut"><span>{tr("视频加载失败：{0}", videoErr)}</span><Button onClick={() => void (localPaging ? loadAllVideos() : load("video", videoPage + 1))} className="px-3 text-primary">{tr("重试")}</Button></div>}
        {videoLoading && visibleVideos.length > 0 && <div className="flex justify-center py-3"><Loader className="w-6 h-6 spinner" /></div>}
        {metricSort === "default" && workStatus === "all" && !allVideosLoaded && !videoLoading && !videoErr && videoPage < videoPages && videoAutoLoadPaused && <Button variant="secondary" onClick={() => { setVideoEmptyStreak(0); void load("video", videoPage + 1); }} className="my-2 text-[13px]">{tr("加载更多视频")}</Button>}

        {capabilities.posts && <>
          {postLoading && !visiblePosts.length && <div className="flex justify-center py-8"><Loader className="w-7 h-7 spinner" /></div>}
          {postErr && !visiblePosts.length && <Empty icon={<TagIcon size={26} />} title={tr("帖子加载失败")} sub={postErr} action={tr("重试")} onAction={() => void load("post", 1, true)} />}
          {visiblePosts.length > 0 && <section className="mb-6">
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="text-[15px] font-bold text-on">{tr("帖子")}</h2>
              <span className="text-[12px] text-mut tabular-nums">{postTotal}</span>
            </div>
            <FilteredContent items={visiblePosts} scopeKey={`tag-post:${tag}`}>{shownPosts => <div className={`ios-media-grid ${wide ? "is-wide" : ""}`}>
              {shownPosts.map(post => <MediaCard key={post.id} title={post.title} cover={post.cover} subtitle={post.tags?.slice(0, 2).join(" · ")} onOpen={() => push({ kind: "post", id: post.id })} />)}
            </div>}</FilteredContent>
          </section>}
          <div ref={postSentinel} className="h-2" aria-hidden="true" />
          {postErr && visiblePosts.length > 0 && <div role="status" className="flex flex-wrap items-center justify-center gap-2 py-2 text-[12px] text-mut"><span>{tr("帖子加载失败：{0}", postErr)}</span><Button onClick={() => void load("post", postPage + 1)} className="px-3 text-primary">{tr("重试")}</Button></div>}
          {postLoading && visiblePosts.length > 0 && <div className="flex justify-center py-3"><Loader className="w-6 h-6 spinner" /></div>}
          {!postLoading && !postErr && postPage < postPages && postAutoLoadPaused && <Button variant="secondary" onClick={() => { setPostEmptyStreak(0); void load("post", postPage + 1); }} className="my-2 text-[13px]">{tr("加载更多帖子")}</Button>}
        </>}
        {!videoLoading && (!capabilities.posts || !postLoading) && !videoErr && (!capabilities.posts || !postErr) && !visibleVideos.length && !visiblePosts.length && <Empty icon={<TagIcon size={26} />} title={tr("该标签下暂无内容")} />}
      </div>
    </div>
  );
}
