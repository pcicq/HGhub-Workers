import { useId, useState } from "react";
import { tr } from "../../shared/i18n";
import { Button, Input, Surface, TextArea } from "../../shared/ui/ios/controls";
import { SourceSelect, type SourceChoice } from "./SourceSelect";
import {
  deleteSourceGroup, organizationEntry, saveSourceGroup, SOURCE_GROUP_NAME_LIMIT,
  SOURCE_NOTE_LIMIT, updateOrganizationEntry, type SourceOrganization, type SourceOrganizationUpdate,
} from "./sourceOrganization";

type Commit = (update: SourceOrganizationUpdate) => string;
const FIELD = "w-full min-h-11 min-w-0 rounded-(--r-sm) bg-s3 px-3 text-[14px] text-on";
const BUTTON = "min-h-11 text-[13px] font-medium";

export function SourceOrganizationFields({ sourceId, organization, commit, onDone }: {
  sourceId: string; organization: SourceOrganization; commit: Commit; onDone: () => void;
}) {
  const noteId = useId(), groupFieldId = useId();
  const [initial] = useState(() => organizationEntry(organization, sourceId));
  const [note, setNote] = useState(initial.note);
  const [group, setGroup] = useState(initial.groupId ?? "");
  const groupId = group || null;
  const groupOptions: SourceChoice[] = [{ value: "", label: tr("未分组") }];
  if (group && !organization.groups.some(item => item.id === group)) {
    groupOptions.push({ value: group, label: tr("所选分组已不存在"), disabled: true });
  }
  groupOptions.push(...organization.groups.map(item => ({ value: item.id, label: item.name })));
  const [error, setError] = useState("");
  return (
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      const updates = {
        ...(note !== initial.note ? { note } : {}),
        ...(groupId !== initial.groupId ? { groupId } : {}),
      };
      const result = note !== initial.note || groupId !== initial.groupId
        ? commit(state => updateOrganizationEntry(state, sourceId, updates)) : "";
      if (result) setError(result);
      else onDone();
    }}>
      <label htmlFor={noteId} className="block space-y-1.5">
        <span className="text-[14px] font-medium text-on">{tr("个人备注")}</span>
        <TextArea id={noteId} value={note} maxLength={SOURCE_NOTE_LIMIT} rows={3}
          className={`${FIELD} py-2`} onChange={event => setNote(event.target.value)} />
      </label>
      <div className="space-y-1.5">
        <label htmlFor={groupFieldId} className="block text-[14px] font-medium text-on">{tr("分组")}</label>
        <SourceSelect id={groupFieldId} label={tr("分组")} value={group} groups={[{ options: groupOptions }]} onChange={setGroup} />
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="secondary" className={BUTTON} onClick={onDone}>{tr("取消")}</Button>
        <Button type="submit" variant="primary" className={`${BUTTON} px-5`}>{tr("保存")}</Button>
      </div>
    </form>
  );
}

export function SourceGroupsPanel({ organization, commit }: { organization: SourceOrganization; commit: Commit }) {
  const nameId = useId();
  const [edit, setEdit] = useState<{ id: string | null; name: string } | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const deleting = organization.groups.find(group => group.id === deleteId);
  return (
    <div className="space-y-3">
      {edit ? (
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          const result = commit(state => saveSourceGroup(state, edit.id, edit.name));
          setError(result);
          if (!result) setEdit(null);
        }}>
          <label className="block space-y-1.5" htmlFor={nameId}>
            <span className="text-[14px] font-medium text-on">{tr("分组名称")}</span>
            <Input id={nameId} value={edit.name} autoFocus maxLength={SOURCE_GROUP_NAME_LIMIT}
              className={FIELD} onChange={event => { setEdit({ ...edit, name: event.target.value }); setError(""); }} />
          </label>
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" className={BUTTON} onClick={() => { setEdit(null); setError(""); }}>{tr("取消")}</Button>
            <Button type="submit" variant="primary" className={`${BUTTON} px-5`} disabled={!edit.name.trim()}>{tr("保存")}</Button>
          </div>
        </form>
      ) : deleting ? (
        <Surface className="rounded-(--r-md) bg-s2 p-3 space-y-2">
          <p className="text-[14px] text-on break-words">{tr("删除分组「{0}」？组内视频源将移到未分组。", deleting.name)}</p>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" className={BUTTON} autoFocus onClick={() => { setDeleteId(null); setError(""); }}>{tr("取消")}</Button>
            <Button variant="danger" className={`${BUTTON} px-5`} onClick={() => {
              const result = commit(state => deleteSourceGroup(state, deleting.id));
              setError(result);
              if (!result) setDeleteId(null);
            }}>{tr("删除")}</Button>
          </div>
        </Surface>
      ) : (
        <>
          <Button variant="secondary" className={BUTTON} onClick={() => { setEdit({ id: null, name: "" }); setError(""); }}>{tr("新建分组")}</Button>
          {organization.groups.map(group => (
            <Surface key={group.id} className="rounded-(--r-md) bg-s2 flex items-center flex-wrap gap-2 p-2.5">
              <span className="flex-1 min-w-0 break-words px-1 text-[14px] text-on">{group.name}</span>
              <div className="flex gap-1.5">
                <Button variant="secondary" className={BUTTON} aria-label={tr("重命名分组：{0}", group.name)}
                  onClick={() => { setEdit(group); setError(""); }}>{tr("重命名")}</Button>
                <Button variant="secondary" className={BUTTON} aria-label={tr("删除分组：{0}", group.name)}
                  onClick={() => { setDeleteId(group.id); setError(""); }}>{tr("删除")}</Button>
              </div>
            </Surface>
          ))}
        </>
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
