'use client';

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  LoaderIcon,
  Pencil,
  Plus,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { ConfirmationModal } from '@/components/ConfirmationModel/confirmation-modal';

type SectionFormat = 'paragraph' | 'list' | 'string';

interface TemplateSection {
  title: string;
  instruction: string;
  format: SectionFormat;
  item_format?: string;
  example_item_format?: string;
}

interface Template {
  name: string;
  description: string;
  sections: TemplateSection[];
}

interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  isCustom?: boolean;
}

interface TemplatePreview {
  markdown: string;
  truncated: boolean;
}

/** What the editor is working on: a person's own template (with id) or a new one. */
interface Draft {
  id: string | null;
  template: Template;
}

const FORMAT_LABELS: Record<SectionFormat, string> = {
  paragraph: 'Paragraph',
  list: 'Bulleted list',
  string: 'Single line',
};

const BLANK_SECTION: TemplateSection = { title: '', instruction: '', format: 'paragraph' };

const fieldClass =
  'rounded-md border border-brand-border bg-white px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-brand-teal';
const inputClass = `w-full ${fieldClass}`;
const buttonClass =
  'inline-flex items-center gap-1.5 rounded-md border border-brand-border px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass =
  'inline-flex items-center gap-1.5 rounded-md bg-brand-ink px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';

const errorText = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

export function SummaryTemplateSettings() {
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [defaultId, setDefaultId] = useState<string>('standard_meeting');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [describing, setDescribing] = useState(false);
  const [description, setDescription] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<TemplateInfo | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, current] = await Promise.all([
        invoke<TemplateInfo[]>('api_list_templates'),
        invoke<string>('api_get_default_template'),
      ]);
      setTemplates(list);
      setDefaultId(current);
    } catch (error) {
      toast.error('Could not load summary templates', { description: errorText(error) });
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const openCopy = async (info: TemplateInfo) => {
    try {
      const template = await invoke<Template>('api_get_template', { templateId: info.id });
      setDraft({ id: null, template: { ...template, name: `${template.name} (copy)` } });
    } catch (error) {
      toast.error('Could not open that template', { description: errorText(error) });
    }
  };

  const openEdit = async (info: TemplateInfo) => {
    try {
      const template = await invoke<Template>('api_get_template', { templateId: info.id });
      setDraft({ id: info.id, template });
    } catch (error) {
      toast.error('Could not open that template', { description: errorText(error) });
    }
  };

  const remove = async (info: TemplateInfo) => {
    setPendingDelete(null);
    try {
      await invoke('api_delete_custom_template', { templateId: info.id });
      toast.success('Template deleted');
      refresh();
    } catch (error) {
      toast.error('Could not delete the template', { description: errorText(error) });
    }
  };

  const makeDefault = async (info: TemplateInfo) => {
    try {
      await invoke('api_set_default_template', { templateId: info.id });
      setDefaultId(info.id);
      toast.success(`New summaries will use "${info.name}"`);
    } catch (error) {
      toast.error('Could not change the default template', { description: errorText(error) });
    }
  };

  const draftWithAi = async () => {
    setDrafting(true);
    try {
      const template = await invoke<Template>('api_draft_template', { description });
      setDraft({ id: null, template });
      setDescribing(false);
      setDescription('');
      toast.success('Draft ready', { description: 'Check the sections, change anything you like, then save.' });
    } catch (error) {
      toast.error('The AI could not draft a template', { description: errorText(error) });
    } finally {
      setDrafting(false);
    }
  };

  if (draft) {
    return (
      <TemplateEditor
        draft={draft}
        onCancel={() => setDraft(null)}
        onSaved={async () => {
          setDraft(null);
          await refresh();
        }}
      />
    );
  }

  const builtIn = templates.filter((t) => !t.isCustom);
  const own = templates.filter((t) => t.isCustom);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <h3 className="text-lg font-semibold text-gray-900">Summary templates</h3>
          <p className="text-sm text-gray-600">
            A template sets the sections of a meeting summary and tells the AI what to write in each. Pick one per
            meeting from the Template menu, or choose a default for new summaries.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className={buttonClass} onClick={() => setDescribing((v) => !v)}>
            <Sparkles className="h-4 w-4" /> Describe it to the AI
          </button>
          <button
            type="button"
            className={primaryClass}
            onClick={() => setDraft({ id: null, template: { name: '', description: '', sections: [{ ...BLANK_SECTION }] } })}
          >
            <Plus className="h-4 w-4" /> New template
          </button>
        </div>
      </div>

      {describing && (
        <div className="space-y-3 rounded-lg border border-brand-border bg-brand-plate p-4">
          <label htmlFor="template-description" className="block text-sm font-medium text-gray-900">
            What kind of meeting is it, and what do you want in the summary?
          </label>
          <textarea
            id="template-description"
            className={`${inputClass} min-h-[90px]`}
            placeholder="e.g. Sales discovery calls. I want the customer's problems, budget, who decides, objections, and agreed next steps."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
          />
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDescribing(false)}>
              Cancel
            </button>
            <button type="button" className={primaryClass} disabled={drafting || !description.trim()} onClick={draftWithAi}>
              {drafting ? <LoaderIcon className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {drafting ? 'Drafting…' : 'Draft template'}
            </button>
          </div>
        </div>
      )}

      <TemplateGroup
        title="Your templates"
        empty="You haven't made any yet. Copy a built-in one, start a new one, or describe it to the AI."
        templates={own}
        defaultId={defaultId}
        onEdit={openEdit}
        onCopy={openCopy}
        onDelete={setPendingDelete}
        onMakeDefault={makeDefault}
      />
      <TemplateGroup
        title="Built-in templates"
        templates={builtIn}
        defaultId={defaultId}
        onCopy={openCopy}
        onMakeDefault={makeDefault}
      />
      <ConfirmationModal
        isOpen={pendingDelete !== null}
        text={`Delete the "${pendingDelete?.name ?? ''}" template? Summaries already written with it stay as they are.`}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => pendingDelete && remove(pendingDelete)}
      />
    </div>
  );
}

function TemplateGroup({
  title,
  empty,
  templates,
  defaultId,
  onEdit,
  onCopy,
  onDelete,
  onMakeDefault,
}: {
  title: string;
  empty?: string;
  templates: TemplateInfo[];
  defaultId: string;
  onEdit?: (t: TemplateInfo) => void;
  onCopy: (t: TemplateInfo) => void;
  onDelete?: (t: TemplateInfo) => void;
  onMakeDefault: (t: TemplateInfo) => void;
}) {
  return (
    <section className="space-y-2">
      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">{title}</h4>
      {templates.length === 0 ? (
        <p className="rounded-lg border border-dashed border-brand-border p-4 text-sm text-gray-500">{empty}</p>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {templates.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 rounded-lg border border-brand-border bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-gray-900">{t.name}</div>
                  <div className="text-sm text-gray-600">{t.description}</div>
                </div>
                {t.id === defaultId && (
                  <span className="inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-brand-teal/20 px-2 py-0.5 text-xs font-medium text-brand-teal-ink">
                    <Star className="h-3 w-3" /> Default
                  </span>
                )}
              </div>
              <div className="mt-auto flex flex-wrap gap-1.5">
                {onEdit && (
                  <button type="button" className={buttonClass} onClick={() => onEdit(t)}>
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                )}
                <button type="button" className={buttonClass} onClick={() => onCopy(t)}>
                  <Copy className="h-3.5 w-3.5" /> Copy
                </button>
                {t.id !== defaultId && (
                  <button type="button" className={buttonClass} onClick={() => onMakeDefault(t)}>
                    <Star className="h-3.5 w-3.5" /> Make default
                  </button>
                )}
                {onDelete && (
                  <button
                    type="button"
                    className={`${buttonClass} hover:border-brand-orange hover:text-brand-orange-ink`}
                    onClick={() => onDelete(t)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TemplateEditor({ draft, onCancel, onSaved }: { draft: Draft; onCancel: () => void; onSaved: () => void }) {
  const { meetings } = useSidebar();
  const [template, setTemplate] = useState<Template>(draft.template);
  const [saving, setSaving] = useState(false);
  const [previewMeetingId, setPreviewMeetingId] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<TemplatePreview | null>(null);

  const updateSection = (index: number, change: Partial<TemplateSection>) =>
    setTemplate((t) => ({ ...t, sections: t.sections.map((s, i) => (i === index ? { ...s, ...change } : s)) }));

  const moveSection = (index: number, by: -1 | 1) =>
    setTemplate((t) => {
      const target = index + by;
      if (target < 0 || target >= t.sections.length) return t;
      const sections = [...t.sections];
      [sections[index], sections[target]] = [sections[target], sections[index]];
      return { ...t, sections };
    });

  const removeSection = (index: number) =>
    setTemplate((t) => ({ ...t, sections: t.sections.filter((_, i) => i !== index) }));

  const save = async () => {
    setSaving(true);
    try {
      await invoke('api_save_custom_template', { templateId: draft.id, template });
      toast.success(draft.id ? 'Template saved' : 'Template created', {
        description: 'Choose it from the Template menu on any meeting.',
      });
      onSaved();
    } catch (error) {
      toast.error('Could not save the template', { description: errorText(error) });
    } finally {
      setSaving(false);
    }
  };

  const tryIt = async () => {
    setPreviewing(true);
    setPreview(null);
    try {
      setPreview(await invoke<TemplatePreview>('api_preview_template', { meetingId: previewMeetingId, template }));
    } catch (error) {
      toast.error('Could not try the template', { description: errorText(error) });
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <button type="button" onClick={onCancel} className="inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900">
          <ArrowLeft className="h-4 w-4" /> All templates
        </button>
        <div className="flex gap-2">
          <button type="button" className={buttonClass} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={primaryClass} onClick={save} disabled={saving}>
            {saving && <LoaderIcon className="h-4 w-4 animate-spin" />}
            {draft.id ? 'Save changes' : 'Save template'}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-sm font-medium text-gray-900">Name</span>
          <input
            className={inputClass}
            value={template.name}
            maxLength={80}
            placeholder="e.g. Client kickoff"
            onChange={(e) => setTemplate((t) => ({ ...t, name: e.target.value }))}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium text-gray-900">Description</span>
          <input
            className={inputClass}
            value={template.description}
            maxLength={300}
            placeholder="When to use this template"
            onChange={(e) => setTemplate((t) => ({ ...t, description: e.target.value }))}
          />
        </label>
      </div>

      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-gray-900">Sections</h4>
          <p className="text-xs text-gray-500">
            The summary always starts with a title. Each section below follows it, in this order.
          </p>
        </div>
        {template.sections.map((section, index) => (
          <div key={index} className="space-y-2 rounded-lg border border-brand-border bg-white p-3">
            <div className="flex items-center gap-2">
              <span className="w-6 text-center text-xs font-semibold text-gray-400">{index + 1}</span>
              <input
                className={`${fieldClass} min-w-0 flex-1`}
                value={section.title}
                maxLength={80}
                placeholder="Section title, e.g. Next steps"
                aria-label={`Section ${index + 1} title`}
                onChange={(e) => updateSection(index, { title: e.target.value })}
              />
              <select
                className={`${fieldClass} w-36 flex-shrink-0`}
                value={section.format}
                aria-label={`Section ${index + 1} layout`}
                onChange={(e) => updateSection(index, { format: e.target.value as SectionFormat })}
              >
                {(Object.keys(FORMAT_LABELS) as SectionFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABELS[f]}
                  </option>
                ))}
              </select>
              <div className="flex">
                <button
                  type="button"
                  className="rounded p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                  onClick={() => moveSection(index, -1)}
                  disabled={index === 0}
                  aria-label="Move section up"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  className="rounded p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30"
                  onClick={() => moveSection(index, 1)}
                  disabled={index === template.sections.length - 1}
                  aria-label="Move section down"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  className="rounded p-1.5 text-gray-500 hover:bg-gray-100 hover:text-brand-orange-ink disabled:opacity-30"
                  onClick={() => removeSection(index)}
                  disabled={template.sections.length === 1}
                  aria-label="Remove section"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <textarea
              className={`${inputClass} min-h-[60px]`}
              value={section.instruction}
              maxLength={1500}
              placeholder="What should the AI write here? e.g. List each agreed next step with its owner and due date."
              aria-label={`Section ${index + 1} instructions`}
              onChange={(e) => updateSection(index, { instruction: e.target.value })}
            />
          </div>
        ))}
        <button
          type="button"
          className={buttonClass}
          onClick={() => setTemplate((t) => ({ ...t, sections: [...t.sections, { ...BLANK_SECTION }] }))}
          disabled={template.sections.length >= 20}
        >
          <Plus className="h-4 w-4" /> Add section
        </button>
      </div>

      <div className="space-y-3 rounded-lg border border-brand-border bg-brand-plate p-4">
        <div>
          <h4 className="text-sm font-semibold text-gray-900">Try it on a meeting</h4>
          <p className="text-xs text-gray-500">
            Writes a sample summary with this template. Nothing is saved, and the meeting&apos;s own summary isn&apos;t changed.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            className={`${fieldClass} min-w-[240px] flex-1`}
            value={previewMeetingId}
            aria-label="Meeting to try the template on"
            onChange={(e) => setPreviewMeetingId(e.target.value)}
          >
            <option value="">Choose a meeting…</option>
            {meetings.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
                {m.createdAt ? ` — ${new Date(m.createdAt).toLocaleDateString()}` : ''}
              </option>
            ))}
          </select>
          <button type="button" className={primaryClass} onClick={tryIt} disabled={!previewMeetingId || previewing}>
            {previewing ? <LoaderIcon className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {previewing ? 'Writing…' : 'Try it'}
          </button>
        </div>
        {preview && (
          <div className="rounded-md border border-brand-border bg-white p-4">
            {preview.truncated && (
              <p className="mb-2 text-xs text-gray-500">
                This meeting is long, so the sample uses its first part. Real summaries use the whole meeting.
              </p>
            )}
            <div className="prose prose-sm max-w-none">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{preview.markdown}</ReactMarkdown>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
