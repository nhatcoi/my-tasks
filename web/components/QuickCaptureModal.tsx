import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Mic, MicOff, Plus, Send, Square } from 'lucide-react';
import type { CaptureSource, TaskPriority } from '../../shared/types';
import { api } from '../lib/api';
import { addDays, getPriorityMeta, getSourceMeta, getTodayIsoDate, isImeComposing } from '../lib/dates';
import { useI18n } from '../src/i18n';
import { ModalDialog } from './ModalDialog';

interface QuickCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
  defaultMode?: 'capture' | 'task';
}

type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export function QuickCaptureModal({
  open,
  onClose,
  onSaved,
  defaultMode = 'capture',
}: QuickCaptureModalProps) {
  const { locale, t } = useI18n();
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);

  const [mode, setMode] = useState<'capture' | 'task'>(defaultMode);
  const [source, setSource] = useState<CaptureSource>('verbal');
  const [sender, setSender] = useState('');
  const [content, setContent] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');

  // Direct task fields
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueAt, setDueAt] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Speech dictation & audio recording
  const [dictating, setDictating] = useState(false);
  const [recordingAudio, setRecordingAudio] = useState(false);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const contentId = useId();
  const senderId = useId();
  const urlId = useId();
  const titleId = useId();
  const priorityId = useId();
  const dueId = useId();
  const tagsId = useId();

  useEffect(() => {
    if (open) {
      setMode(defaultMode);
      setError('');
    } else {
      recognitionRef.current?.stop();
      setDictating(false);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      setRecordingAudio(false);
    }
  }, [open, defaultMode]);

  const toggleDictation = () => {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      setError(t('quick.speechUnsupported'));
      return;
    }

    if (dictating) {
      recognitionRef.current?.stop();
      setDictating(false);
      return;
    }

    setError('');
    const rec = new Ctor();
    rec.lang = locale === 'vi' ? 'vi-VN' : 'en-US';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (ev) => {
      let added = '';
      for (let i = 0; i < ev.results.length; i++) {
        added += ev.results[i][0].transcript + ' ';
      }
      if (added.trim()) {
        setContent((prev) => (prev ? `${prev.trim()} ${added.trim()}` : added.trim()));
      }
    };
    rec.onerror = (ev) => {
      setError(t('quick.micError', { error: ev.error }));
      setDictating(false);
    };
    rec.onend = () => setDictating(false);

    recognitionRef.current = rec;
    rec.start();
    setDictating(true);
  };

  const toggleAudioRecording = async () => {
    if (recordingAudio && recorderRef.current) {
      recorderRef.current.stop();
      setRecordingAudio(false);
      return;
    }

    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 100) return;
        setSubmitting(true);
        try {
          const res = await api.uploadAudioCapture(
            blob,
            sender || t('quick.voiceFallbackSender'),
            content
          );
          setContent('');
          setSender('');
          onSaved(
            res.capture.transcript
              ? t('quick.audioSavedTranscript', { id: res.capture.id })
              : t('quick.audioSaved', { id: res.capture.id })
          );
          onClose();
        } catch (err) {
          setError(err instanceof Error ? err.message : t('common.error'));
        } finally {
          setSubmitting(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecordingAudio(true);
    } catch {
      setError(t('quick.micDenied'));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      if (mode === 'capture') {
        if (!content.trim()) {
          setError(t('quick.noteRequired'));
          setSubmitting(false);
          return;
        }
        const res = await api.createCapture({
          source,
          content: content.trim(),
          sender: sender.trim() || undefined,
          sourceUrl: sourceUrl.trim() || undefined,
        });
        setContent('');
        setSender('');
        setSourceUrl('');
        onSaved(t('today.savedCaptureToast', { id: res.capture.id }));
        onClose();
      } else {
        if (!title.trim()) {
          setError(t('quick.titleRequired'));
          setSubmitting(false);
          return;
        }
        const tags = tagsRaw
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean);
        const res = await api.createTask({
          title: title.trim(),
          description: content.trim(),
          priority,
          dueAt: dueAt || null,
          tags,
          sourceSummary: sender.trim() ? `${sender.trim()}` : t('quick.selfCreated'),
        });
        setTitle('');
        setContent('');
        setDueAt('');
        setTagsRaw('');
        setSender('');
        onSaved(t('quick.createdTaskToast', { id: res.task.id, title: res.task.title }));
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSubmitting(false);
    }
  };

  const today = getTodayIsoDate();

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={mode === 'capture' ? t('quick.titleCapture') : t('quick.titleTask')}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form="quick-capture-form" className="btn btn--primary" disabled={submitting}>
            {mode === 'capture' ? (
              <>
                <Send size={15} aria-hidden="true" />
                {submitting ? t('common.saving') : t('quick.saveNote')}
              </>
            ) : (
              <>
                <Plus size={15} aria-hidden="true" />
                {submitting ? t('quick.creating') : t('quick.createTask')}
              </>
            )}
          </button>
        </>
      }
    >
      <div className="pill-group" style={{ marginBottom: '1rem' }} role="group" aria-label={t('quick.modeAria')}>
        <button
          type="button"
          className="pill-btn"
          aria-pressed={mode === 'capture'}
          onClick={() => setMode('capture')}
        >
          {t('quick.tabCapture')}
        </button>
        <button
          type="button"
          className="pill-btn"
          aria-pressed={mode === 'task'}
          onClick={() => setMode('task')}
        >
          {t('quick.tabTask')}
        </button>
      </div>

      {error && (
        <div role="alert" className="badge badge--overdue" style={{ display: 'block', padding: '0.55rem 0.75rem', borderRadius: '6px', marginBottom: '0.85rem', whiteSpace: 'normal' }}>
          {error}
        </div>
      )}

      <form id="quick-capture-form" className="form-stack" onSubmit={handleSubmit}>
        {mode === 'capture' ? (
          <>
            <div>
              <span style={{ display: 'block', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                {t('quick.sourceLabel')}
              </span>
              <div className="pill-group">
                {(['verbal', 'telegram', 'notion', 'manual'] as CaptureSource[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="pill-btn"
                    aria-pressed={source === key}
                    onClick={() => setSource(key)}
                  >
                    {sourceMeta[key].label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.3rem' }}>
                <label htmlFor={contentId} style={{ margin: 0 }}>
                  {t('quick.content')}
                </label>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button
                    type="button"
                    className={`btn btn--sm${dictating ? ' btn--danger' : ''}`}
                    onClick={toggleDictation}
                    aria-pressed={dictating}
                  >
                    {dictating ? <MicOff size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                    {dictating ? t('quick.dictateStop') : t('quick.dictateStart')}
                  </button>
                  <button
                    type="button"
                    className={`btn btn--sm${recordingAudio ? ' btn--danger' : ''}`}
                    onClick={toggleAudioRecording}
                    aria-pressed={recordingAudio}
                  >
                    {recordingAudio ? <Square size={12} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                    {recordingAudio ? t('quick.saveRecording') : t('quick.recordFile')}
                  </button>
                </div>
              </div>
              <textarea
                id={contentId}
                name="content"
                rows={4}
                required
                placeholder={t('quick.contentPlaceholder')}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isImeComposing(e)) {
                    e.preventDefault();
                    (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
                  }
                }}
              />
              <div className="field-hint">{t('quick.ctrlEnterHint')}</div>
            </div>

            <div className="form-row-2">
              <div>
                <label htmlFor={senderId}>{t('quick.sender')}</label>
                <input
                  id={senderId}
                  name="sender"
                  type="text"
                  placeholder={t('quick.senderPlaceholder')}
                  value={sender}
                  onChange={(e) => setSender(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor={urlId}>{t('quick.sourceUrlLabel')}</label>
                <input
                  id={urlId}
                  name="sourceUrl"
                  type="url"
                  placeholder="https://notion.so/..."
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div>
              <label htmlFor={titleId}>{t('quick.taskTitle')}</label>
              <input
                id={titleId}
                name="title"
                type="text"
                required
                placeholder={t('quick.taskTitlePlaceholder')}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="form-row-2">
              <div>
                <label htmlFor={dueId}>{t('quick.dueAt')}</label>
                <input
                  id={dueId}
                  name="dueAt"
                  type="datetime-local"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                />
                <div className="pill-group" style={{ marginTop: '0.35rem' }}>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => setDueAt(`${today}T18:00`)}
                  >
                    {t('detail.todayAt18')}
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => setDueAt(`${addDays(today, 1)}T18:00`)}
                  >
                    {t('detail.tomorrowAt18')}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor={priorityId}>{t('quick.priority')}</label>
                <select
                  id={priorityId}
                  name="priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TaskPriority)}
                >
                  {(['urgent', 'high', 'medium', 'low'] as TaskPriority[]).map((p) => (
                    <option key={p} value={p}>
                      {priorityMeta[p].label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor={contentId}>{t('quick.taskDesc')}</label>
              <textarea
                id={contentId}
                name="description"
                rows={3}
                placeholder={t('quick.descPlaceholder')}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </div>

            <div className="form-row-2">
              <div>
                <label htmlFor={tagsId}>{t('quick.tags')}</label>
                <input
                  id={tagsId}
                  name="tags"
                  type="text"
                  placeholder="backend, sprint-12"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor={senderId}>{t('quick.sender')}</label>
                <input
                  id={senderId}
                  name="sender"
                  type="text"
                  placeholder={t('today.senderPlaceholder')}
                  value={sender}
                  onChange={(e) => setSender(e.target.value)}
                />
              </div>
            </div>
          </>
        )}
      </form>
    </ModalDialog>
  );
}
