import { useEffect, useMemo, useRef, useState } from "react";
import {
  api, isMobile,
  type SourceStateSnapshot, type SubscriptionPreview, type SubscriptionSiteInput,
} from "../../shared/api/api";
import { formatSourceImportError } from "../../shared/api/errorFormat";
import { useStore } from "../../shared/model/store";
import { Button, Input, Surface, TextArea } from "../../shared/ui/ios/controls";
import { Modal, Sheet } from "../../shared/ui/ui";
import { IBack, ICheck, IClose, ILink, IPin, IRefresh, IScan } from "../../shared/ui/icons";
import { getLocale, tr } from "../../shared/i18n";
import { pasteText } from "../../shared/lib/clipboard";
import { buildDemoOfflinePackageJson, isDemoOfflineSource } from "../../shared/lib/demoSource";
import { STORAGE_KEYS } from "../../shared/storage/storage";
import SourceCheckbox from "./SourceCheckbox";
import { SourceGroupsPanel, SourceOrganizationFields } from "./SourceOrganizationPanel";
import { SourceSelect } from "./SourceSelect";
import {
  EMPTY_ORGANIZATION, filterOrganizedSources, organizationEntry, readSourceOrganization,
  SourceOrganizationInputError, updateOrganizationEntry, updateSourceOrganization, type SourceOrganizationUpdate,
} from "./sourceOrganization";
import SubscriptionPicker from "./SubscriptionPicker";
import TvQrSyncModal from "./TvQrSyncModal";
import { useSourceChecks } from "./useSourceChecks";

function notifySourceChanged() {
  window.dispatchEvent(new CustomEvent("hg:line-changed"));
  window.dispatchEvent(new CustomEvent("hg:source-changed"));
}

type OrganizationView = { kind: "groups" } | { kind: "source"; id: string; name: string };
const SOURCE_ACTION = "min-h-11 text-[13px] font-medium";

export default function SourceManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { toast } = useStore();
  const [state, setState] = useState<SourceStateSnapshot | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionId, setActionId] = useState("");
  const [error, setError] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [subscription, setSubscription] = useState<SubscriptionPreview | null>(null);
  const [sourceQuery, setSourceQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [organization, setOrganization] = useState(EMPTY_ORGANIZATION);
  const [organizationError, setOrganizationError] = useState("");
  const [organizationView, setOrganizationView] = useState<OrganizationView | null>(null);
  const organizationTrigger = useRef<HTMLButtonElement | null>(null);
  const organizationTitle = useRef<HTMLHeadingElement>(null);
  const sourceFilterRef = useRef<HTMLButtonElement>(null);
  const [managing, setManaging] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBatch, setConfirmBatch] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const checks = useSourceChecks(open);
  const sourceActionsBusy = !!actionId || busy || checks.busy;
  const installed = state?.sources ?? [];

  const load = async (showError = true) => {
    try {
      setState(await api.sourceState());
      if (showError) setError("");
    } catch (e) {
      if (showError) setError(e instanceof Error ? e.message : String(e || tr("加载失败")));
    }
  };

  useEffect(() => {
    if (open) void load();
    else {
      setScanOpen(false);
      setSubscription(null);
      setSourceQuery("");
      setSourceFilter("all");
      setOrganizationView(null);
      organizationTrigger.current = null;
      setManaging(false);
      setSelectedIds(new Set());
      setConfirmBatch(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onSourceChanged = () => { void load(false); };
    window.addEventListener("hg:source-changed", onSourceChanged);
    return () => window.removeEventListener("hg:source-changed", onSourceChanged);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const refresh = () => {
      try {
        setOrganization(readSourceOrganization());
        setOrganizationError("");
      } catch {
        setOrganizationError(tr("读取视频源整理设置失败，原数据已保留"));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.sourceOrganization || event.key === null) refresh();
    };
    refresh();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [open]);

  useEffect(() => {
    if (organizationView) organizationTitle.current?.focus({ preventScroll: true });
  }, [organizationView]);

  const commitOrganization = (update: SourceOrganizationUpdate) => {
    try {
      setOrganization(updateSourceOrganization(update));
      setOrganizationError("");
      return "";
    } catch (e) {
      return e instanceof SourceOrganizationInputError ? e.message : tr("保存视频源整理设置失败，原设置已保留");
    }
  };

  const showOrganizationView = (view: OrganizationView, trigger: HTMLButtonElement) => {
    organizationTrigger.current = trigger;
    setOrganizationView(view);
  };
  const leaveOrganization = () => {
    const trigger = organizationTrigger.current;
    organizationTrigger.current = null;
    setOrganizationView(null);
    requestAnimationFrame(() => {
      if (!trigger?.getClientRects().length) {
        organizationTitle.current?.focus({ preventScroll: true });
      } else trigger.focus({ preventScroll: true });
    });
  };

  const doImport = async () => {
    const raw = draft.trim();
    if (!raw || busy || sourceActionsBusy) return;
    setBusy(true);
    setError("");
    try {
      const res = await api.sourceResolveImport(raw, true);
      if (res.kind === "subscription") {
        setSubscription(res.preview);
        return;
      }
      setDraft("");
      await load();
      notifySourceChanged();
      toast(tr("已导入 {0} v{1}", res.summary.name, res.summary.version), "ok");
    } catch (e) {
      setError(formatSourceImportError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmSubscription = async (items: SubscriptionSiteInput[]) => {
    if (busy || !items.length) return;
    setBusy(true);
    setError("");
    try {
      const res = await api.sourceImportSubscription(items, true);
      const failedNote = res.failed.length > 0
        ? tr("{0} 个站点导入失败：{1}", res.failed.length, res.failed.map((f) => `${f.name}（${f.error}）`).join("；"))
        : "";
      if (!res.imported.length) {
        // 全部失败：保留选择器和草稿，便于调整勾选后重试。
        setError(failedNote || tr("失败"));
        return;
      }
      setSubscription(null);
      setDraft("");
      await load();
      notifySourceChanged();
      if (failedNote) setError(failedNote);
      toast(
        res.failed.length > 0
          ? tr("已导入 {0} 个视频源（{1} 个失败）", res.imported.length, res.failed.length)
          : tr("已导入 {0} 个视频源", res.imported.length),
        res.failed.length > 0 ? "info" : "ok",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e || tr("失败")));
    } finally {
      setBusy(false);
    }
  };

  const activeFilter = sourceFilter.startsWith("group-") && !organization.groups.some(group => group.id === sourceFilter)
    ? "all" : sourceFilter;
  const visibleSources = useMemo(
    () => filterOrganizedSources(state?.sources ?? [], organization, activeFilter, sourceQuery),
    [state?.sources, organization, activeFilter, sourceQuery],
  );

  const tryDemoOffline = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.sourceImport(buildDemoOfflinePackageJson(), true);
      await load();
      notifySourceChanged();
      toast(tr("已启用离线示例源"), "ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e || tr("失败")));
    } finally {
      setBusy(false);
    }
  };

  const pasteClipboard = async () => {
    try {
      const text = (await pasteText()).trim();
      if (text) setDraft(text);
      else toast(tr("剪贴板为空"), "info");
    } catch {
      toast(tr("读取剪贴板失败，请手动粘贴"), "info");
    }
  };

  const onFilePick = async (file: File | undefined) => {
    if (!file) return;
    try {
      setDraft((await file.text()).trim());
    } catch {
      setError(tr("读取文件失败"));
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const activate = async (id: string | null, name?: string) => {
    setActionId(id ?? "__off__");
    setError("");
    try {
      setState(await api.sourceActivate(id));
      notifySourceChanged();
      toast(id ? tr("已启用：{0}", name || id) : tr("已停用"), "ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionId("");
    }
  };

  const checkUpdate = async (id: string) => {
    setActionId(`upd:${id}`);
    try {
      const res = await api.sourceCheckUpdate(id);
      await load();
      if (res.updated) {
        notifySourceChanged();
        toast(tr("已更新至 v{0}", res.toVersion), "ok");
      } else {
        toast(tr("已是最新 v{0}", res.fromVersion), "ok");
      }
    } catch (e) {
      setError(formatSourceImportError(e).message);
    } finally {
      setActionId("");
    }
  };

  const rollback = async (id: string) => {
    setActionId(`rb:${id}`);
    try {
      const res = await api.sourceRollback(id);
      await load();
      notifySourceChanged();
      toast(tr("已回滚至 v{0}", res.version), "ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionId("");
    }
  };

  const remove = async (id: string) => {
    setActionId(`rm:${id}`);
    try {
      setState(await api.sourceRemove(id));
      setSelectedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      notifySourceChanged();
      toast(tr("已移除"), "ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionId("");
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitManaging = () => {
    setManaging(false);
    setSelectedIds(new Set());
    setConfirmBatch(false);
  };

  const selectedSources = (state?.sources ?? []).filter((s) => selectedIds.has(s.id));
  const selectedActive = selectedSources.some((s) => s.active);
  const selectedHidden = selectedSources.filter((s) => !visibleSources.includes(s)).length;

  const removeSelected = async () => {
    const ids = selectedSources.map((s) => s.id);
    if (!ids.length || sourceActionsBusy) return;
    setActionId("rm:batch");
    setError("");
    try {
      setState(await api.sourceRemoveMany(ids));
      setSelectedIds(new Set());
      setManaging(false);
      notifySourceChanged();
      toast(tr("已移除 {0} 个视频源", ids.length), "ok");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionId("");
      setConfirmBatch(false);
    }
  };

  const panelTitle = organizationView?.kind === "groups" ? tr("管理分组") : organizationView?.name ?? tr("视频源");
  const closePanel = organizationView ? leaveOrganization : onClose;
  const body = (
    <div className="flex flex-col min-h-0 max-h-[82dvh]">
      <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3.5 border-b border-s3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ios-setting-icon" aria-hidden="true"><ILink size={16} /></span>
          <h2 ref={organizationTitle} tabIndex={-1} className="text-[16px] font-bold text-on truncate">{panelTitle}</h2>
        </div>
        <Button onClick={closePanel} aria-label={organizationView ? tr("返回") : tr("关闭")} className="ios-icon-button">
          {organizationView ? <IBack size={18} /> : <IClose size={18} />}
        </Button>
      </div>

      {organizationView && (
        <div className="flex-1 min-h-0 scroll-y p-4">
          {organizationView.kind === "groups"
            ? <SourceGroupsPanel organization={organization} commit={commitOrganization} />
            : <SourceOrganizationFields key={organizationView.id} sourceId={organizationView.id}
              organization={organization} commit={commitOrganization} onDone={leaveOrganization} />}
        </div>
      )}
      <div hidden={!!organizationView} className="flex-1 min-h-0 scroll-y p-4 space-y-4">
        <Surface className="rounded-(--r-md) bg-s2 p-3.5 space-y-2.5">
          {subscription ? (
            <>
              {error && <p role="alert" className="text-[12px] text-danger break-words">{error}</p>}
              <SubscriptionPicker
                preview={subscription}
                busy={busy}
                onCancel={() => { setSubscription(null); setError(""); }}
                onConfirm={confirmSubscription}
              />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-on">{tr("导入视频源")}</span>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  {isMobile && <Button variant="secondary" disabled={sourceActionsBusy} onClick={() => setScanOpen(true)} className={`${SOURCE_ACTION} inline-flex items-center gap-1.5`}><IScan size={14} /> {tr("扫码")}</Button>}
                  <Button variant="secondary" onClick={pasteClipboard} className={SOURCE_ACTION}>{tr("粘贴")}</Button>
                  <Button variant="secondary" onClick={() => fileRef.current?.click()} className={SOURCE_ACTION}>{tr("文件")}</Button>
                  <input ref={fileRef} type="file" accept=".json,.hgsrc,.txt" className="hidden" onChange={(e) => void onFilePick(e.target.files?.[0])} />
                </div>
              </div>
              <TextArea
                aria-label={tr("导入视频源")}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="w-full h-20 p-2.5 rounded-(--r-sm) bg-s3 text-[12px] text-on font-mono resize-none"
              />
              {error && <p role="alert" className="text-[12px] text-danger break-words">{error}</p>}
              <Button variant="primary" disabled={busy || sourceActionsBusy || !draft.trim()} onClick={() => void doImport()} className="w-full min-h-11 px-5 text-[13px] font-semibold">
                {busy ? tr("导入中…") : tr("导入")}
              </Button>
            </>
          )}
        </Surface>

        <div className="space-y-2">
          <div className="px-1 flex items-center justify-between flex-wrap gap-2">
            <div className="text-[12px] font-semibold text-dim">
              {tr("已安装")}{installed.length > 0 ? ` (${installed.length})` : ""}
            </div>
            <div className="flex gap-2 flex-wrap">
              {installed.length > 0 && !managing && (checks.batch?.phase === "running" || checks.batch?.phase === "stopping"
                ? <Button variant="secondary" className={SOURCE_ACTION} disabled={checks.batch.phase === "stopping"} onClick={checks.stop}>
                    {tr("停止检测")}
                  </Button>
                : <Button variant="secondary" className={SOURCE_ACTION} disabled={sourceActionsBusy || !!subscription}
                    onClick={() => void checks.start(installed, installed, true)}>
                    {tr("一键检测")}
                  </Button>)}
              {installed.length >= 2 && (
                <Button variant="secondary" disabled={sourceActionsBusy} onClick={() => (managing ? exitManaging() : setManaging(true))}
                  className={SOURCE_ACTION}>
                  {managing ? tr("完成") : tr("批量管理")}
                </Button>
              )}
            </div>
          </div>
          {checks.batch && <p role="status" className="px-1 text-[13px] text-mut">
            {(checks.batch.phase === "stopped" || checks.batch.phase === "stopping") &&
              <span>{checks.batch.phase === "stopped" ? tr("检测已停止") : tr("正在停止检测…")}{" · "}</span>}
            {tr("已检测 {0}/{1} · 通过 {2} · 未通过 {3}", checks.batch.done, checks.batch.total,
              checks.batch.passed, checks.batch.done - checks.batch.passed)}
          </p>}
          {checks.storageError && <p role="alert" className="px-1 text-[13px] text-danger">
            {tr("最近检测结果仅在本次使用期间保留")}
          </p>}
          {((state?.sources.length ?? 0) > 0 || !!sourceQuery) && (
            <Input
              value={sourceQuery}
              onChange={(e) => setSourceQuery(e.target.value)}
              placeholder={tr("搜索已安装视频源")}
              className="w-full min-h-11 px-3 rounded-(--r-sm) bg-s2 text-[13px] text-on"
            />
          )}
          {((state?.sources.length ?? 0) > 0 || !managing) && (
            <div className="flex items-center flex-wrap gap-2">
              {!!state?.sources.length && <SourceSelect ref={sourceFilterRef} label={tr("筛选视频源")}
                value={activeFilter} onChange={setSourceFilter} className="flex-1" groups={[
                  { options: [
                    { value: "all", label: tr("全部") },
                    { value: "pinned", label: tr("已置顶") },
                    { value: "ungrouped", label: tr("未分组") },
                  ] },
                  ...(organization.groups.length ? [{ label: tr("自定义分组"),
                    options: organization.groups.map(group => ({ value: group.id, label: group.name })),
                  }] : []),
                ]} />}
              {!managing && <Button variant="secondary" className="min-h-12 text-[13px] font-medium" onClick={event => showOrganizationView({ kind: "groups" }, event.currentTarget)}>
                {tr("管理分组")}
              </Button>}
            </div>
          )}
          {organizationError && <p role="alert" className="text-[13px] text-danger">{organizationError}</p>}
          {managing && confirmBatch && selectedSources.length > 0 && (
            <div role="alertdialog" aria-label={tr("批量移除")} className="rounded-(--r-md) bg-danger/10 ring-1 ring-danger/40 p-3 space-y-2">
              <p className="text-[12.5px] font-medium text-on">{tr("确认移除选中的 {0} 个视频源？", selectedSources.length)}</p>
              {selectedActive && <p className="text-[11.5px] text-danger">{tr("其中包含正在使用的视频源。")}</p>}
              {selectedHidden > 0 && <p className="text-[11.5px] text-mut">{tr("其中 {0} 个不在当前筛选结果中。", selectedHidden)}</p>}
              <div className="flex items-center gap-3 pt-0.5">
                <Button
                  variant="secondary"
                  autoFocus
                  disabled={sourceActionsBusy}
                  onClick={() => setConfirmBatch(false)}
                  className={`flex-1 ${SOURCE_ACTION}`}
                >
                  {tr("取消")}
                </Button>
                <Button
                  variant="danger"
                  disabled={sourceActionsBusy}
                  aria-busy={actionId === "rm:batch"}
                  onClick={() => void removeSelected()}
                  className={`flex-1 px-5 ${SOURCE_ACTION}`}
                >
                  {actionId === "rm:batch" ? tr("正在移除…") : tr("确认移除")}
                </Button>
              </div>
            </div>
          )}
          {managing && !confirmBatch && (state?.sources.length ?? 0) > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                disabled={sourceActionsBusy}
                onClick={() => setSelectedIds((prev) => {
                  const next = new Set(prev);
                  visibleSources.forEach((s) => next.add(s.id));
                  return next;
                })}
                variant="secondary" className={SOURCE_ACTION}
              >
                {tr("全选")}
              </Button>
              <Button
                disabled={sourceActionsBusy}
                onClick={() => setSelectedIds(new Set(visibleSources.filter((s) => !s.active).map((s) => s.id)))}
                variant="secondary" className={SOURCE_ACTION}
              >
                {tr("仅未启用")}
              </Button>
              <Button
                disabled={sourceActionsBusy}
                onClick={() => setSelectedIds(new Set())}
                variant="secondary" className={SOURCE_ACTION}
              >
                {tr("清空")}
              </Button>
              <Button
                disabled={sourceActionsBusy || selectedSources.length === 0}
                onClick={() => setConfirmBatch(true)}
                className={`${SOURCE_ACTION} ml-auto px-3 bg-danger/15 text-danger`}
              >
                {tr("移除所选（{0}）", selectedSources.length)}
              </Button>
            </div>
          )}

          {!state?.sources.length ? (
            <Surface className="rounded-(--r-md) bg-s2 p-4 text-center space-y-2.5">
              <div className="text-[12px] text-mut">{tr("暂无视频源")}</div>
              <Button variant="secondary" disabled={busy} onClick={() => void tryDemoOffline()} className={`${SOURCE_ACTION} max-w-full`}>
                {tr("试用离线示例源")}
              </Button>
            </Surface>
          ) : !visibleSources.length ? (
            <Surface className="rounded-(--r-md) bg-s2 p-4 text-center text-[12px] text-mut">
              {tr("未找到匹配的视频源")}
            </Surface>
          ) : visibleSources.map((src) => {
            const result = checks.resultFor(src);
            const checked = selectedIds.has(src.id);
            const entry = organizationEntry(organization, src.id);
            const groupName = organization.groups.find(group => group.id === entry.groupId)?.name;
            if (managing) {
              return (
                <label
                  key={src.id}
                  className={`flex min-h-11 items-center gap-2.5 rounded-(--r-md) p-3 cursor-pointer select-none transition-colors ${
                    checked ? "bg-danger/10 ring-1 ring-danger/40" : src.active ? "bg-s3/80 ring-1 ring-primary/40" : "bg-s2"
                  }`}
                >
                  <SourceCheckbox
                    checked={checked}
                    disabled={sourceActionsBusy}
                    onChange={() => toggleSelect(src.id)}
                    tone="danger"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[13.5px] font-semibold text-on truncate">{src.name}</span>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-s4 text-mut font-mono">v{src.version}</span>
                      {src.active && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-primary/20 text-primary font-medium">
                          <ICheck size={11} /> {tr("使用中")}
                        </span>
                      )}
                    </div>
                  </div>
                </label>
              );
            }
            return (
              <Surface key={src.id} className={`rounded-(--r-md) p-3.5 space-y-2 ${src.active ? "bg-s3/80 ring-1 ring-primary/50" : "bg-s2"}`}>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[14px] font-semibold text-on truncate">{src.name}</span>
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-s4 text-mut font-mono">v{src.version}</span>
                  {isDemoOfflineSource(src) && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 font-medium">
                      {tr("示例")}
                    </span>
                  )}
                  {src.active && (
                    <span className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-primary/20 text-primary font-medium">
                      <ICheck size={11} /> {tr("使用中")}
                    </span>
                  )}
                  {groupName && <span className="max-w-full break-words text-[11px] px-1.5 py-0.5 rounded bg-s4 text-mut">{groupName}</span>}
                </div>

                {entry.note && <p className="whitespace-pre-wrap break-words text-[13px] text-mut">{entry.note}</p>}

                {checks.checkingIds.has(src.id) ? (
                  <div className="text-[13px] text-mut" role="status">{tr("检测中…")}</div>
                ) : result && (
                  <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[13px] px-2 py-1 rounded bg-s3" role="status">
                    <span className={result.result === "passed" ? "text-mint" : "text-danger"}>
                      {result.result === "passed" ? tr("测试通过 · {0}ms · {1} 条", result.ms, result.itemCount)
                        : result.result === "unreachable" ? tr("本次未连通") : tr("本次检测未通过")}
                    </span>
                    <time className="text-mut" dateTime={new Date(result.checkedAt).toISOString()}>
                      {new Date(result.checkedAt).toLocaleString(getLocale())}
                    </time>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-0.5">
                  {src.active ? (
                    <Button variant="secondary" disabled={sourceActionsBusy} onClick={() => void activate(null)} className={SOURCE_ACTION}>{tr("停用")}</Button>
                  ) : (
                    <Button variant="primary" disabled={sourceActionsBusy} onClick={() => void activate(src.id, src.name)} className={`${SOURCE_ACTION} px-5`}>{tr("启用")}</Button>
                  )}
                  <Button variant="secondary" disabled={sourceActionsBusy || !!subscription} onClick={() => void checks.start([src], installed, false)} className={SOURCE_ACTION}>{tr("测试")}</Button>
                  {src.updateUrls.length > 0 && (
                    <Button variant="secondary" disabled={sourceActionsBusy} onClick={() => void checkUpdate(src.id)} className={`${SOURCE_ACTION} inline-flex items-center gap-1`}>
                      <IRefresh size={11} /> {tr("更新")}
                    </Button>
                  )}
                  {src.previousVersion && (
                    <Button variant="secondary" disabled={sourceActionsBusy} onClick={() => void rollback(src.id)} className={SOURCE_ACTION}>
                      {tr("回滚")}
                    </Button>
                  )}
                  <Button disabled={sourceActionsBusy} onClick={() => void remove(src.id)} className={`${SOURCE_ACTION} ml-auto px-3 bg-danger/15 text-danger`}>{tr("移除")}</Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" className={`${SOURCE_ACTION} inline-flex items-center gap-1.5`}
                    onClick={() => {
                      const error = commitOrganization(state => updateOrganizationEntry(state, src.id, { pinned: !entry.pinned }));
                      if (error) toast(error, "info");
                      else if (entry.pinned && activeFilter === "pinned") sourceFilterRef.current?.focus();
                    }}>
                    <IPin size={14} /> {entry.pinned ? tr("取消置顶") : tr("置顶")}
                  </Button>
                  <Button variant="secondary" className={SOURCE_ACTION} onClick={event => showOrganizationView({ kind: "source", id: src.id, name: src.name }, event.currentTarget)}>
                    {tr("编辑备注和分组")}
                  </Button>
                </div>
              </Surface>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {isMobile
        ? <Sheet open={open && !scanOpen} onClose={closePanel} label={panelTitle} avoidNativeKeyboard={!!organizationView}>{body}</Sheet>
        : <Modal open={open && !scanOpen} onClose={closePanel} label={panelTitle} width={520}>{body}</Modal>}
      {isMobile && <TvQrSyncModal open={scanOpen} initialView="scan" onClose={() => setScanOpen(false)} onSuccess={() => { void load(); }} onSubscription={(p) => { setError(""); setSubscription(p); }} />}
    </>
  );
}
