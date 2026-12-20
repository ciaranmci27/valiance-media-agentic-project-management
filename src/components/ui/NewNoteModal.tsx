'use client';

import { useState } from 'react';
import { useDiscardGuard } from './useDiscardGuard';
import Modal from '@/components/ui/Modal';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';

interface NewNoteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (fileName: string, content: string, mimeType: string) => Promise<void>;
  editMode?: {
    initialFileName: string;
    initialContent: string;
    fileId: string;
  };
}

export function NewNoteModal(props: NewNoteModalProps) {
  return props.isOpen ? <NoteEditor key={props.editMode?.fileId ?? 'new'} {...props} /> : null;
}

function NoteEditor({ onClose, onSave, editMode }: NewNoteModalProps) {
  const initialName = editMode?.initialFileName.replace(/\.(md|txt)$/, '') ?? 'untitled';
  const initialExtension = editMode?.initialFileName.endsWith('.txt') ? '.txt' : '.md';
  const initialContent = editMode?.initialContent ?? '';
  const [fileName, setFileName] = useState(initialName);
  const [extension, setExtension] = useState<'.md' | '.txt'>(initialExtension);
  const [content, setContent] = useState(initialContent);
  const [saving, setSaving] = useState(false);
  const dirty = fileName !== initialName || extension !== initialExtension || content !== initialContent;
  const { requestClose, dialog } = useDiscardGuard(dirty, onClose);

  const handleSave = async () => {
    if (saving) return;
    const trimmedName = fileName.trim() || 'untitled';
    setSaving(true);
    try {
      const mimeType = extension === '.md' ? 'text/markdown' : 'text/plain';
      await onSave(trimmedName + extension, content, mimeType);
      onClose();
    } catch {
      // error handled by parent
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Modal isOpen preventDismiss={saving} onClose={requestClose} title={editMode ? 'Edit note' : 'New note'} size="lg" primaryAction={{ label: 'Save note', onClick: () => void handleSave(), busy: saving }}>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {/* File name + extension */}
        <div className="flex items-center gap-2">
          <TextInput
            value={fileName}
            onChange={setFileName}
            aria-label="File name"
            placeholder="File name"
            className="flex-1"
          />
          <div className="flex rounded-lg border border-white/[0.08] overflow-hidden flex-shrink-0">
            <button
              type="button"
              aria-pressed={extension === '.md'}
              onClick={() => setExtension('.md')}
              className={`px-3 py-2 text-xs font-medium transition-colors ${
                extension === '.md'
                  ? 'bg-brand-600 text-white'
                  : 'bg-surface-raised text-zinc-300 hover:bg-white/[0.03]'
              }`}
            >
              .md
            </button>
            <button
              type="button"
              aria-pressed={extension === '.txt'}
              onClick={() => setExtension('.txt')}
              className={`px-3 py-2 text-xs font-medium transition-colors border-l border-white/[0.08] ${
                extension === '.txt'
                  ? 'bg-brand-600 text-white'
                  : 'bg-surface-raised text-zinc-300 hover:bg-white/[0.03]'
              }`}
            >
              .txt
            </button>
          </div>
        </div>

        {/* Editor */}
        <Textarea
          value={content}
          onChange={setContent}
          aria-label="Note text"
          placeholder="Start writing"
          rows={12}
          resizable
          inputClassName="font-mono"
        />

      </fieldset>
    </Modal>
    {dialog}
    </>
  );
}
