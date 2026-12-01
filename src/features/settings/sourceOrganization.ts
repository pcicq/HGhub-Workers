import { tr } from "../../shared/i18n";
import { STORAGE_KEYS } from "../../shared/storage/storage";
import type { InstalledSourceSummary } from "../../shared/api/api";

export const SOURCE_NOTE_LIMIT = 240;
export const SOURCE_GROUP_NAME_LIMIT = 32;

export type SourceGroup = { id: string; name: string };
export type SourceOrganizationEntry = { pinned: boolean; note: string; groupId: string | null };
export type SourceOrganization = {
  groups: readonly SourceGroup[];
  entries: ReadonlyMap<string, SourceOrganizationEntry>;
};
export type SourceOrganizationUpdate = (current: SourceOrganization) => SourceOrganization;

export const EMPTY_ORGANIZATION: SourceOrganization = { groups: [], entries: new Map() };
const EMPTY_ENTRY: SourceOrganizationEntry = { pinned: false, note: "", groupId: null };
export const organizationEntry = (state: SourceOrganization, sourceId: string) => state.entries.get(sourceId) ?? EMPTY_ENTRY;

export class SourceOrganizationInputError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function readSourceOrganization(): SourceOrganization {
  const raw = localStorage.getItem(STORAGE_KEYS.sourceOrganization);
  if (raw === null) return EMPTY_ORGANIZATION;
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.groups) || !isRecord(value.entries)) throw new Error("invalid source organization");
  const groups: SourceGroup[] = [];
  const ids = new Set<string>();
  for (const group of value.groups as unknown[]) {
    if (!isRecord(group) || typeof group.id !== "string" || !/^group-[0-9a-f]{16}$/.test(group.id)
      || ids.has(group.id) || typeof group.name !== "string" || !group.name.trim() || group.name.length > SOURCE_GROUP_NAME_LIMIT) {
      throw new Error("invalid source group");
    }
    ids.add(group.id);
    groups.push({ id: group.id, name: group.name });
  }
  const entries = new Map<string, SourceOrganizationEntry>();
  for (const [id, entry] of Object.entries(value.entries)) {
    if (!id || !isRecord(entry) || typeof entry.pinned !== "boolean" || typeof entry.note !== "string"
      || entry.note.length > SOURCE_NOTE_LIMIT || !(entry.groupId === null || (typeof entry.groupId === "string" && ids.has(entry.groupId)))) {
      throw new Error("invalid source organization entry");
    }
    entries.set(id, { pinned: entry.pinned, note: entry.note, groupId: entry.groupId });
  }
  return { groups, entries };
}

export function updateSourceOrganization(update: SourceOrganizationUpdate): SourceOrganization {
  // Re-read current storage so independent edits preserve other sources and groups.
  const next = update(readSourceOrganization());
  localStorage.setItem(STORAGE_KEYS.sourceOrganization, JSON.stringify({
    version: 1, groups: next.groups, entries: Object.fromEntries(next.entries),
  }));
  return next;
}

export function updateOrganizationEntry(state: SourceOrganization, id: string, update: Partial<SourceOrganizationEntry>): SourceOrganization {
  const entry = { ...organizationEntry(state, id), ...update };
  if (entry.groupId !== null && !state.groups.some(g => g.id === entry.groupId)) {
    throw new SourceOrganizationInputError(tr("所选分组已不存在"));
  }
  entry.note = entry.note.trim().slice(0, SOURCE_NOTE_LIMIT);
  const entries = new Map(state.entries);
  if (entry.pinned || entry.note || entry.groupId !== null) entries.set(id, entry);
  else entries.delete(id);
  return { ...state, entries };
}

const groupKey = (name: string) => name.normalize("NFKC").toLowerCase();

export function saveSourceGroup(state: SourceOrganization, id: string | null, rawName: string): SourceOrganization {
  const name = rawName.trim().replace(/\s+/g, " ").slice(0, SOURCE_GROUP_NAME_LIMIT);
  if (!name || state.groups.some(g => g.id !== id && groupKey(g.name) === groupKey(name))) {
    throw new SourceOrganizationInputError(tr("分组名称不能为空或重复"));
  }
  if (id !== null) {
    if (!state.groups.some(g => g.id === id)) throw new SourceOrganizationInputError(tr("所选分组已不存在"));
    return { ...state, groups: state.groups.map(g => g.id === id ? { id, name } : g) };
  }
  const idSuffix = Array.from(crypto.getRandomValues(new Uint32Array(2)), word => word.toString(16).padStart(8, "0")).join("");
  return { ...state, groups: [...state.groups, { id: `group-${idSuffix}`, name }] };
}

export function deleteSourceGroup(state: SourceOrganization, id: string): SourceOrganization {
  const entries = new Map(state.entries);
  for (const [sourceId, entry] of entries) {
    if (entry.groupId !== id) continue;
    if (entry.note || entry.pinned) entries.set(sourceId, { ...entry, groupId: null });
    else entries.delete(sourceId);
  }
  return { groups: state.groups.filter(g => g.id !== id), entries };
}

export function filterOrganizedSources(sources: readonly InstalledSourceSummary[], state: SourceOrganization, filter: string, query: string) {
  const kw = query.trim().toLowerCase();
  const groups = new Map(state.groups.map(g => [g.id, g.name]));
  const matches = sources.filter(source => {
    const entry = organizationEntry(state, source.id);
    if (filter === "pinned" ? !entry.pinned
      : filter === "ungrouped" ? entry.groupId !== null
        : filter !== "all" && entry.groupId !== filter) return false;
    return !kw || [source.name, source.id, entry.note, groups.get(entry.groupId ?? "") ?? "", ...source.origins]
      .some(value => value.toLowerCase().includes(kw));
  });
  // Stable partition: preserve the repository order (active source first, then name) within each group.
  return [...matches.filter(source => organizationEntry(state, source.id).pinned),
    ...matches.filter(source => !organizationEntry(state, source.id).pinned)];
}
