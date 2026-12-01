import { Button, Surface } from "../../shared/ui/ios/controls";
import { Loader } from "../../shared/ui/ios/effects";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, fmt } from "../../shared/api/api";
import type { Paged, UserProfile, VideoCard } from "../../shared/api/types";
import { useStore } from "../../shared/model/store";
import { useContentPreferences } from "../../shared/model/contentPreferences";
import { usePaginatedList } from "../../shared/lib/usePaginatedList";
import { Masonry } from "../../shared/ui/cards";
import { VideoSortMenu } from "../../shared/ui/VideoSortMenu";
import { sortVideosByMetric, type VideoSortDirection, type VideoSortMetric } from "../../shared/model/videoSort";
import { WorkStatusMenu, type WorkStatus } from "./WorkStatusMenu";
import { InplaceSearch } from "../search/InplaceSearch";
import { Avatar, Empty } from "../../shared/ui/ui";
import { IBack, IChevronDown, IGrid, IHeart, ISearch, IUser } from "../../shared/ui/icons";
import { tr } from "../../shared/i18n";

/** Keep pagination local to the scrolling page and reject responses from an old account/author. */
function useUserVideos(enabled: boolean, resetKey: string | number, request: (page: number) => Promise<Paged<VideoCard>>) {
  const { preferences, blockReason } = useContentPreferences();
  const filtering = !preferences.paused && (preferences.blockedTags.length > 0 || preferences.hideUntagged);
  return usePaginatedList<VideoCard>({
    enabled,
    filtering,
    isVisible: (item) => !blockReason(item.tags),
    resetKey,
    rootMargin: "200px",
    getId: (item) => item.id,
    request,
  });
}

type VideoState = ReturnType<typeof useUserVideos>;
function PaginationFeedback({ state }: { state: VideoState }) {
  if (!state.items.length) return null;
  return <>
    {state.err && <div role="status" className="mt-3 rounded-(--r-md) bg-s2 p-3 text-[13px]">
      <p className="font-semibold">{tr("加载更多失败")}</p><p className="mt-1 break-words text-mut">{state.err}</p>
      <Button onClick={() => void state.loadMore()} className="mt-2 px-4 text-primary">{tr("重试")}</Button>
    </div>}
    {state.loading ? <div className="flex justify-center py-3"><Loader label={tr("加载更多作品")} /></div>
      : !state.err && state.hasMore && state.autoLoadPaused ? <Button variant="secondary" onClick={() => void state.loadMore()} className="mt-3 w-full text-[13px]">{tr("加载更多")}</Button>
      : !state.err && !state.hasMore && <p className="py-3 text-center text-[12px] text-mut">{tr("— 已展示全部作品 —")}</p>}
    <div ref={state.sentinel} className="h-8" aria-hidden="true" />
  </>;
}
const countLabel = ({ items, total }: VideoState) => tr("已加载 {0}{1} 部", items.length, total === null ? "" : ` / ${total}`);
const USER_METRIC_PAGE_SIZE = 100;
const USER_METRIC_MAX_PAGES = 30;

export function FollowingPage({ onBack, wide }: { onBack: () => void; wide: boolean }) {
  const { accountScope, lineEpoch } = useStore();
  return <FollowingContent key={`${accountScope}:${lineEpoch}`} onBack={onBack} wide={wide} />;
}

function FollowingContent({ onBack, wide }: { onBack: () => void; wide: boolean }) {
  const { push, user, follows, setLoginOpen, setTab, accountScope, capabilities } = useStore();
  const [searching, setSearching] = useState(false);
  const [creators, setCreators] = useState<Record<number, UserProfile>>({});
  const creatorsRef = useRef(creators);
  creatorsRef.current = creators;
  // Identity belongs in the dependency list: switching accounts discards the previous feed.
  const request = useCallback((page: number) => api.following(page, 20), []);
  const state = useUserVideos(!!user, accountScope, request);
  const followSlice = follows.slice(0, 24);
  const followKey = followSlice.join(",");

  useEffect(() => {
    if (!user || !followSlice.length) return;
    let alive = true;
    const missing = followSlice.filter(uid => !creatorsRef.current[uid]);
    if (!missing.length) return;
    Promise.allSettled(missing.map(uid => api.user(uid))).then(results => {
      if (!alive) return;
      const loaded: Record<number, UserProfile> = {};
      results.forEach((r, idx) => {
        if (r.status === "fulfilled" && r.value) loaded[missing[idx]] = r.value;
      });
      if (Object.keys(loaded).length) setCreators(prev => ({ ...prev, ...loaded }));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, followKey]);

  return <div className="ios-page absolute inset-0 bg-bg flex flex-col">
    <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
      <div className="ios-subpage-bar">
        <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
        <span className="w-9 h-9 rounded-[12px] bg-pc text-on-pc flex items-center justify-center shrink-0"><IHeart size={18} /></span>
        <div className="min-w-0 flex-1">
          <h1 className="text-[17px] font-bold text-on leading-tight">{tr("关注")}</h1>
          {user && <p className="text-[12px] text-mut leading-tight mt-0.5" role="status">{follows.length > 0 ? tr("已关注 {0} 人 · ", follows.length) : ""}{countLabel(state)}</p>}
        </div>
        {capabilities.search && <Button onClick={() => setSearching(true)} aria-label={tr("搜索")} className="ios-nav-btn"><ISearch size={18} /></Button>}
      </div>
    </div>
    <div ref={state.scroller} className="flex-1 scroll-y pt-3.5 pb-8">
      {!user ? <Empty icon={<IUser size={26} />} title={tr("登录后查看关注流")} action={tr("去登录")} onAction={() => setLoginOpen(true)} /> : <>
        {followSlice.length > 0 && (
          <Surface role="region" aria-label={tr("已关注创作者")} className="mb-4 rounded-(--r-md) bg-s1 p-3.5 a-rise">
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-[13px] font-semibold text-on/90">{tr("已关注创作者")}</h2>
              <span className="text-[12px] text-mut">{tr("共 {0} 位", follows.length)}</span>
            </div>
            <div className="scroll-x flex gap-3 snap-x">
              {followSlice.map(uid => {
                const info = creators[uid];
                const label = info?.nickname || tr("用户 {0}", uid);
                return (
                  <Button key={uid} onClick={() => push({ kind: "user", id: uid, name: info?.nickname })}
                    className="w-[68px] shrink-0 flex flex-col items-center gap-1.5 snap-start pressable"
                    aria-label={tr("进入 {0} 主页", label)}>
                    <Avatar size={48} name={label} hue={(uid * 47) % 360} ring />
                    <span className="w-full text-[12px] text-on/85 text-center truncate">{label}</span>
                  </Button>
                );
              })}
            </div>
          </Surface>
        )}
        {state.loading && !state.items.length ? <div className="flex justify-center py-12"><Loader /></div>
          : state.err && !state.items.length ? <Empty icon={<IGrid size={26} />} title={tr("关注流加载失败")} sub={state.err} action={tr("重试")} onAction={() => void state.loadMore()} />
          : state.items.length ? <>
            {followSlice.length > 0 && <h2 className="mb-2.5 text-[14px] font-bold text-on">{tr("最新动态")}</h2>}
            <Masonry videos={state.items} scopeKey={`following:${accountScope}`} wide={wide} onOpen={(video, visible) => push({ kind: "feed", videoIds: visible.map(item => item.id), index: visible.findIndex(item => item.id === video.id), title: tr("关注") })} />
          </>
          : follows.length > 0 ? <Empty icon={<IGrid size={26} />} title={tr("关注的创作者暂未发布新内容")} sub={tr("可点击上方头像进入创作者主页查看，或去分类发现更多作品。")} action={tr("去分类看看")} onAction={() => setTab("category")} />
          : <Empty icon={<IGrid size={26} />} title={tr("还没有关注内容")} sub={tr("在分类中发现作品，关注喜欢的作者。")} action={tr("去分类看看")} onAction={() => setTab("category")} />}
        <PaginationFeedback state={state} />
      </>}
    </div>
    {searching && capabilities.search && <InplaceSearch kind="video" wide={wide} onClose={() => setSearching(false)} onOpenVideo={(v, list, kw) => push({ kind: "feed", videoIds: list.map(x => x.id), index: list.findIndex(x => x.id === v.id), title: kw ? tr("搜索 · {0}", kw) : tr("搜索") })} />}
  </div>;
}

export function UserPage({ id, name, onBack, wide }: { id: number; name?: string; onBack: () => void; wide: boolean }) {
  const { accountScope, lineEpoch } = useStore();
  return <UserContent key={`${accountScope}:${lineEpoch}:${id}`} id={id} name={name} onBack={onBack} wide={wide} />;
}

function UserContent({ id, name, onBack, wide }: { id: number; name?: string; onBack: () => void; wide: boolean }) {
  const { push, toast, follows, setFollowing, toggleFollowLocal, actionPending, accountScope, user, setLoginOpen, capabilities } = useStore();
  const [searching, setSearching] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [stats, setStats] = useState<Awaited<ReturnType<typeof api.userStats>> | null>(null);
  const [infoError, setInfoError] = useState("");
  const [infoLoading, setInfoLoading] = useState(true);
  const [infoReload, setInfoReload] = useState(0);
  const [followBusy, setFollowBusy] = useState(false);
  const [followError, setFollowError] = useState("");
  const followPending = useRef(false);
  const context = useRef({ id, accountScope });
  context.current = { id, accountScope };
  const mounted = useRef(false);
  const followVersion = useRef(0);
  const request = useCallback((page: number) => api.userVideos(id, page, 20), [id]);
  const state = useUserVideos(true, `${accountScope}:${id}`, request);
  const [metricSort, setMetricSort] = useState<VideoSortMetric>("default");
  const [metricDirection, setMetricDirection] = useState<VideoSortDirection>("desc");
  const [workStatus, setWorkStatus] = useState<WorkStatus>("all");
  const [metricItems, setMetricItems] = useState<VideoCard[] | null>(null);
  const [metricLoading, setMetricLoading] = useState(false);
  const [metricError, setMetricError] = useState("");
  const metricLoaded = useRef(false);
  const metricLoadingRef = useRef(false);
  const metricSequence = useRef(0);

  const loadAllWorks = useCallback(async () => {
    if (metricLoaded.current || metricLoadingRef.current) return;
    metricLoadingRef.current = true;
    const token = ++metricSequence.current;
    setMetricLoading(true);
    setMetricError("");
    let all: VideoCard[] = [];
    try {
      const first = await api.userVideos(id, 1, USER_METRIC_PAGE_SIZE);
      if (metricSequence.current !== token) return;
      const pages = Math.max(1, first?.pagination?.pages || 1);
      const requested = Math.min(pages, USER_METRIC_MAX_PAGES);
      all = first?.items ?? [];
      for (let start = 2; start <= requested; start += 4) {
        const batch: Promise<Awaited<ReturnType<typeof api.userVideos>>>[] = [];
        for (let page = start; page < Math.min(start + 4, requested + 1); page += 1) {
          batch.push(api.userVideos(id, page, USER_METRIC_PAGE_SIZE));
        }
        const results = await Promise.all(batch);
        if (metricSequence.current !== token) return;
        for (const result of results) all.push(...(result?.items ?? []));
      }
      if (metricSequence.current !== token) return;
      const seen = new Set<number>();
      const unique = all.filter(item => !seen.has(item.id) && !!seen.add(item.id));
      setMetricItems(unique);
      metricLoaded.current = true;
    } catch (error) {
      if (metricSequence.current === token) {
        setMetricError(error instanceof Error ? error.message : tr("作品加载失败"));
      }
    } finally {
      if (metricSequence.current === token) {
        metricLoadingRef.current = false;
        setMetricLoading(false);
      }
    }
  }, [id]);

  useEffect(() => () => { metricSequence.current++; }, []);

  useEffect(() => {
    mounted.current = true;
    followVersion.current++; followPending.current = false;
    setFollowBusy(false); setFollowError("");
    return () => { mounted.current = false; followVersion.current++; };
  }, [id, accountScope]);
  useEffect(() => { setProfile(null); setStats(null); }, [id]);
  useEffect(() => {
    let alive = true;
    setInfoLoading(true); setInfoError("");
    Promise.allSettled([api.user(id), api.userStats(id)]).then(([profileResult, statsResult]) => {
      if (!alive) return;
      if (profileResult.status === "fulfilled") setProfile(profileResult.value);
      if (statsResult.status === "fulfilled") setStats(statsResult.value);
      const failures = [profileResult, statsResult].filter(result => result.status === "rejected") as PromiseRejectedResult[];
      if (failures.length) setInfoError(failures.map(result => result.reason instanceof Error ? result.reason.message : tr("资料加载失败")).filter((value, index, all) => all.indexOf(value) === index).join("；"));
      setInfoLoading(false);
    });
    return () => { alive = false; };
  }, [id, infoReload]);

  const allWorksLoaded = metricItems !== null;
  const statusCounts = useMemo(() => metricItems ? {
    ongoing: metricItems.filter(video => !video.is_finished).length,
    finished: metricItems.filter(video => video.is_finished).length,
  } : null, [metricItems]);
  const baseWorks = allWorksLoaded ? metricItems : state.items;
  const statusWorks = useMemo(
    () => workStatus === "all" ? baseWorks : baseWorks.filter(video => workStatus === "finished" ? video.is_finished : !video.is_finished),
    [baseWorks, workStatus],
  );
  const works = useMemo(
    () => metricSort === "default" ? statusWorks : sortVideosByMetric(statusWorks, metricSort, metricDirection),
    [metricSort, metricDirection, statusWorks],
  );
  const needsAllWorks = metricSort !== "default" || workStatus !== "all";
  const worksLoading = needsAllWorks ? metricLoading : state.loading;
  const worksError = needsAllWorks ? metricError : state.err;
  const worksTotal = state.total ?? metricItems?.length ?? state.items.length;
  const changeMetricSort = (value: VideoSortMetric, direction: VideoSortDirection = "desc") => {
    if (value === metricSort && direction === metricDirection) return;
    if (state.scroller.current) state.scroller.current.scrollTop = 0;
    setMetricSort(value);
    setMetricDirection(direction);
    if (value !== "default" && !metricLoaded.current) void loadAllWorks();
  };
  const changeWorkStatus = (value: WorkStatus) => {
    if (value === workStatus) return;
    if (state.scroller.current) state.scroller.current.scrollTop = 0;
    setWorkStatus(value);
    if (value !== "all" && !metricLoaded.current) void loadAllWorks();
  };

  const isOwnProfile = user?.id === id;
  const following = follows.includes(id);
  const onFollow = async () => {
    if (isOwnProfile || followPending.current || actionPending(`follow:${id}`)) return;
    if (!user) {
      const on = toggleFollowLocal(id);
      toast(on ? tr("已关注 {0}", profile?.nickname || name || "") : tr("已取消关注"), on ? "ok" : "info", "playback-hint");
      return;
    }
    const version = ++followVersion.current;
    const on = !following;
    followPending.current = true; setFollowBusy(true); setFollowError("");
    const current = () => mounted.current && followVersion.current === version && context.current.id === id && context.current.accountScope === accountScope;
    try {
      await setFollowing(id, on);
      if (!current()) return;
      toast(on ? tr("已关注 {0}", profile?.nickname || name || "") : tr("已取消关注"), on ? "ok" : "info", "playback-hint");
    } catch (error) {
      if (current()) setFollowError(error instanceof Error ? error.message : tr("操作失败，请重试"));
    } finally {
      if (current()) { followPending.current = false; setFollowBusy(false); }
    }
  };
  const stat = (value: number | undefined) => value === undefined ? "—" : fmt(value);

  return <div className="ios-page absolute inset-0 bg-bg flex flex-col">
    <div className="ios-subpage-header shrink-0" style={{ paddingTop: "var(--sat, 0px)" }}>
      <div className="ios-subpage-bar">
        <Button aria-label={tr("返回")} onClick={onBack} className="ios-nav-btn"><IBack size={20} /></Button>
        <h1 className="flex-1 min-w-0 text-[17px] font-bold text-on leading-tight truncate">{profile?.nickname || name || tr("用户主页")}</h1>
        {capabilities.search && <Button onClick={() => setSearching(true)} aria-label={tr("搜索")} className="ios-nav-btn"><ISearch size={18} /></Button>}
      </div>
    </div>
    <div ref={state.scroller} className="flex-1 scroll-y pt-3.5 pb-8">
      <Surface className="rounded-(--r-lg) bg-s1 p-4 elev-1 a-rise">
        <div className="flex items-center gap-3.5">
          <Avatar size={56} name={profile?.nickname || name || "U"} hue={220} ring />
          <div className="flex-1 min-w-0">
            <p className="text-[16px] font-bold text-on break-words">{profile?.nickname || name || (infoLoading ? tr("正在读取资料…") : tr("用户资料暂不可用"))}</p>
            {profile?.username && <p className="text-[12px] text-mut mt-0.5 flex flex-wrap items-center gap-x-1.5"><span className="truncate max-w-full">@{profile.username}</span><span className="whitespace-nowrap">· ID {id}</span></p>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-mut tabular-nums" aria-busy={infoLoading}>
            <span className="whitespace-nowrap">{tr("作品")}{" "}<b className="text-on font-semibold">{stat(stats?.video_count)}</b></span>
            <span className="whitespace-nowrap">{tr("粉丝")}{" "}<b className="text-on font-semibold">{stat(stats?.followers)}</b></span>
            <span className="whitespace-nowrap">{tr("获赞")}{" "}<b className="text-on font-semibold">{stat(stats?.like_count)}</b></span>
          </div>
          {!isOwnProfile && <Button onClick={() => void onFollow()} disabled={followBusy || actionPending(`follow:${id}`)} aria-busy={followBusy || actionPending(`follow:${id}`)} aria-pressed={following}
            className={`min-h-11 px-3.5 rounded-full text-[13px] font-semibold shrink-0 ${following ? "bg-s3 text-mut" : "bg-primary text-on-primary"}`}>
            {followBusy || actionPending(`follow:${id}`) ? tr("处理中…") : following ? tr("已关注") : tr("+ 关注")}
          </Button>}
        </div>
        {followError && <p role="alert" className="mt-3 text-[13px] text-danger break-words">{tr("{0}。关注状态未更改，请重试。", followError)}</p>}
      </Surface>
      {infoError && <div role="status" className="mt-3 rounded-(--r-md) bg-s2 p-3 text-[13px]">
        <p className="font-semibold">{tr("资料信息未完整加载")}</p><p className="mt-1 text-mut break-words">{infoError}</p>
        <Button disabled={infoLoading} onClick={() => setInfoReload(value => value + 1)} className="mt-2 px-3 text-primary">{tr("重试资料")}</Button>
      </div>}
      {profile?.sign && <details className="group mt-3 text-[13px] text-mut"><summary className="cursor-pointer min-h-11 flex items-center gap-2 text-on">{tr("作者简介")}<IChevronDown size={16} className="group-open:rotate-180" /></summary><p className="leading-relaxed whitespace-pre-wrap break-words">{profile.sign}</p></details>}
      <div className="mt-4 mb-2.5 flex items-center gap-2">
        <WorkStatusMenu total={worksTotal} status={workStatus} counts={statusCounts} onChange={changeWorkStatus} />
        <VideoSortMenu className="ml-auto" value={metricSort} direction={metricDirection} onChange={changeMetricSort} />
      </div>
      {worksLoading && !works.length ? <div className="flex justify-center py-12"><Loader /></div>
        : worksError && !works.length ? <Empty icon={<IGrid size={26} />} title={tr("作品加载失败")} sub={worksError} action={tr("重试")} onAction={() => void (needsAllWorks ? loadAllWorks() : state.loadMore())} />
        : works.length ? <Masonry videos={works} scopeKey={`user-works:${id}:${metricSort}:${metricDirection}:${workStatus}`} wide={wide} onOpen={(v, visible) => push({ kind: "feed", videoIds: visible.map(x => x.id), index: visible.findIndex(x => x.id === v.id), title: profile?.nickname || name || tr("用户作品") })} />
        : <Empty icon={<IGrid size={26} />} title={tr("暂无作品")} />}
      {!allWorksLoaded && metricSort === "default" && workStatus === "all" ? <PaginationFeedback state={state} /> : worksError && works.length > 0 ? <Button onClick={() => void loadAllWorks()} className="mt-3 w-full rounded-(--r-ctl) bg-s3">{tr("重试")}</Button> : null}
    </div>
    {searching && capabilities.search && <InplaceSearch kind="video" wide={wide} onClose={() => setSearching(false)} onOpenVideo={(v, list, kw) => push({ kind: "feed", videoIds: list.map(x => x.id), index: list.findIndex(x => x.id === v.id), title: kw ? tr("搜索 · {0}", kw) : tr("搜索") })} />}
  </div>;
}
