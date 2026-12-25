import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ClipboardPaste,
  CloudDownload,
  Disc3,
  Link2,
  ListMusic,
  Loader2,
  PlayCircle,
  Save,
  Server,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import type { JobStatus, ResolveUrlResponse, TrackInfo } from '../types';

export type EngineSource = 'on_device' | 'server';

interface PlaylistSidebarProps {
  engineSource: EngineSource;
  serverUrl: string;
  resolvedPlaylist: ResolveUrlResponse | null;
  jobsByTrackKey: Record<string, JobStatus>;
  allJobs: JobStatus[];
  activeJobId: string | null;
  isResolving: boolean;
  resolveError: string | null;
  onChangeEngineSource: (src: EngineSource) => void;
  onChangeServerUrl: (url: string) => void;
  onResolveUrl: (url: string) => void;
  onProcessTrack: (track: TrackInfo) => void;
  onSelectJob: (job: JobStatus) => void;
  onSaveJob: (job: JobStatus) => void;
  onCacheOffline?: (job: JobStatus) => void;
  onDeleteJob: (job: JobStatus) => void;
  onUploadFile: (file: File) => void;
}

function formatMs(ms?: number | null): string {
  if (!ms || ms <= 0) return '';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function trackLookupKey(track: TrackInfo): string {
  return `${track.source_type}:${track.id}:${track.title}`;
}

export const PlaylistSidebar: React.FC<PlaylistSidebarProps> = React.memo(({
  engineSource,
  serverUrl,
  resolvedPlaylist,
  jobsByTrackKey,
  allJobs,
  activeJobId,
  isResolving,
  resolveError,
  onChangeEngineSource,
  onChangeServerUrl,
  onResolveUrl,
  onProcessTrack,
  onSelectJob,
  onSaveJob,
  onCacheOffline,
  onDeleteJob,
  onUploadFile,
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [serverDraft, setServerDraft] = useState(serverUrl);
  const [urlSavedFlash, setUrlSavedFlash] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    setServerDraft(serverUrl);
  }, [serverUrl]);

  const handleSaveServerUrl = () => {
    const clean = serverDraft.trim().replace(/\/+$/, '');
    onChangeServerUrl(clean);
    setUrlSavedFlash(true);
    window.setTimeout(() => setUrlSavedFlash(false), 1800);
  };
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    onResolveUrl(urlInput.trim());
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  return (
    <aside className="flex flex-col gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 shadow-xl lg:h-[calc(100vh-2rem)] lg:sticky lg:top-4">
      {/* Brand */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-cyan-500 text-zinc-950 shadow-md shadow-emerald-500/20">
            <Disc3 size={20} />
          </div>
          <div>
            <h1 className="text-base font-extrabold tracking-tight text-white">
              MusiMix
            </h1>
            <p className="text-[11px] text-zinc-400">
              Flamenco & Stem Mixer · Tabs
            </p>
          </div>
        </div>
      </div>

      {/* Processing Engine Switch (On-Device Offline vs Server) */}
      <div className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-2">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-900 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onChangeEngineSource('on_device')}
            className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition ${
              engineSource === 'on_device'
                ? 'bg-emerald-500 text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Smartphone size={12} />
            On-Device
          </button>
          <button
            type="button"
            onClick={() => onChangeEngineSource('server')}
            className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-semibold transition ${
              engineSource === 'server'
                ? 'bg-cyan-500 text-zinc-950'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Server size={12} />
            PC / Cloud
          </button>
        </div>

        <div className="flex gap-1.5">
          <input
            type="url"
            value={serverDraft}
            onChange={(e) => setServerDraft(e.target.value)}
            onBlur={handleSaveServerUrl}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSaveServerUrl();
              }
            }}
            placeholder="Render Fetcher URL (https://...onrender.com)"
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleSaveServerUrl}
            className={`flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
              urlSavedFlash || (serverUrl && serverDraft.trim().replace(/\/+$/, '') === serverUrl)
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'bg-cyan-500 text-zinc-950 hover:bg-cyan-400'
            }`}
            title="Save Fetcher / Server URL on device"
          >
            {urlSavedFlash ? <Check size={12} /> : <Save size={12} />}
            {urlSavedFlash ? 'Saved' : 'Save'}
          </button>
        </div>
        {serverUrl && (
          <p className="truncate px-1 text-[10px] text-emerald-400/90">
            Saved URL: {serverUrl}
          </p>
        )}
        <p className="text-[10.5px] leading-snug text-zinc-400 px-1">
          {engineSource === 'on_device'
            ? 'AI stems, tabs & vocals run 100% offline on your phone. Saved Fetcher URL is remembered across restarts.'
            : 'Processing runs remotely on your server.'}
        </p>
      </div>

      {/* Social Media / Link Input */}
      <form onSubmit={handleSubmit} className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="block text-xs font-semibold text-zinc-300">
            Social Media Link
          </label>
          <button
            type="button"
            disabled={isResolving}
            onClick={async () => {
              try {
                const txt = (await navigator.clipboard.readText()).trim();
                if (txt) {
                  setUrlInput(txt);
                  onResolveUrl(txt);
                }
              } catch {
                // clipboard permission unavailable in plain web browser
              }
            }}
            className="flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-0.5 text-[10px] font-semibold text-zinc-300 hover:bg-zinc-700 disabled:opacity-50"
            title="Paste URL from clipboard & load"
          >
            <ClipboardPaste size={11} />
            Paste & Load
          </button>
        </div>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Link2
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
            />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="YouTube, Spotify, Instagram, TikTok..."
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 py-2 pl-8 pr-3 text-xs text-white placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={isResolving || !urlInput.trim()}
            className="shrink-0 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
          >
            {isResolving ? <Loader2 size={14} className="animate-spin" /> : 'Load'}
          </button>
        </div>
        {resolveError && (
          <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
            {resolveError}
          </p>
        )}
      </form>

      {/* Local Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-xs transition ${
          isDragging
            ? 'border-emerald-400 bg-emerald-500/10 text-emerald-200'
            : 'border-zinc-700 bg-zinc-950/60 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
        }`}
      >
        <Upload size={14} />
        <span>Drop MP3 / WAV / FLAC or click to upload</span>
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onUploadFile(file);
            e.target.value = '';
          }}
        />
      </div>

      {/* Tracklist / Recent Library */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-1">
        {resolvedPlaylist && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-200 truncate">
                <ListMusic size={14} className="text-emerald-400 shrink-0" />
                <span className="truncate">{resolvedPlaylist.title}</span>
              </div>
              <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                {resolvedPlaylist.tracks.length} tracks
              </span>
            </div>

            <div className="space-y-1.5">
              {resolvedPlaylist.tracks.map((track) => {
                const job = jobsByTrackKey[trackLookupKey(track)];
                const isSelected = job && job.job_id === activeJobId;
                const isProcessing =
                  job &&
                  ['queued', 'downloading', 'separating', 'analyzing'].includes(
                    job.status
                  );
                const isReady = job?.status === 'ready';
                const isErr = job?.status === 'error';

                return (
                  <button
                    key={`${track.id}-${track.title}`}
                    type="button"
                    onClick={() => {
                      if (job && (isReady || isProcessing)) {
                        onSelectJob(job);
                      } else {
                        onProcessTrack(track);
                      }
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl border p-2 text-left transition ${
                      isSelected
                        ? 'border-emerald-500/60 bg-emerald-500/10'
                        : 'border-zinc-800/80 bg-zinc-950/60 hover:border-zinc-700 hover:bg-zinc-900'
                    }`}
                  >
                    {track.cover_url ? (
                      <img
                        src={track.cover_url}
                        alt=""
                        className="h-9 w-9 shrink-0 rounded-lg object-cover"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-zinc-500">
                        <PlayCircle size={16} />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-zinc-100">
                        {track.title}
                      </div>
                      <div className="truncate text-[11px] text-zinc-400">
                        {track.artist}
                        {track.duration_ms ? ` · ${formatMs(track.duration_ms)}` : ''}
                      </div>
                    </div>

                    <div className="shrink-0">
                      {isProcessing && (
                        <span className="flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                          <Loader2 size={10} className="animate-spin" />
                          {job.progress}%
                        </span>
                      )}
                      {isReady && (
                        <CheckCircle2 size={15} className="text-emerald-400" />
                      )}
                      {isErr && (
                        <AlertCircle size={15} className="text-rose-400" />
                      )}
                      {!job && (
                        <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-[10px] font-semibold text-zinc-300">
                          Split
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Previously processed tracks */}
        {allJobs.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
              Processed Library ({allJobs.length})
            </div>
            <div className="space-y-1.5">
              {allJobs.map((job) => {
                const isSelected = job.job_id === activeJobId;
                const isProcessing = ['queued', 'downloading', 'separating', 'analyzing'].includes(
                  job.status
                );
                const isConfirming = confirmDeleteId === job.job_id;
                return (
                  <div
                    key={job.job_id}
                    className={`flex w-full items-center gap-1.5 rounded-xl border p-2 transition ${
                      isSelected
                        ? 'border-emerald-500/60 bg-emerald-500/10'
                        : 'border-zinc-800/70 bg-zinc-950/50 hover:border-zinc-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectJob(job)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <div className="shrink-0">
                        {job.status === 'ready' ? (
                          <CheckCircle2 size={14} className="text-emerald-400" />
                        ) : job.status === 'error' ? (
                          <AlertCircle size={14} className="text-rose-400" />
                        ) : (
                          <Loader2 size={14} className="animate-spin text-amber-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-zinc-200">
                            {job.track.title}
                          </span>
                          {job.saved && (
                            <span className="shrink-0 rounded bg-emerald-500/15 px-1 py-0.2 text-[9px] font-bold uppercase text-emerald-300">
                              Saved
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[10px] text-zinc-400">
                          {job.track.artist}
                          {job.bpm ? ` · ${job.bpm.toFixed(0)} BPM` : ''}
                        </div>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {job.status === 'ready' && !job.job_id.startsWith('offline-') && onCacheOffline && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCacheOffline(job);
                          }}
                          title="Download stems to phone for offline use"
                          className="rounded-md p-1 text-zinc-500 transition hover:bg-cyan-500/15 hover:text-cyan-300"
                        >
                          <CloudDownload size={14} />
                        </button>
                      )}
                      {job.status === 'ready' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSaveJob(job);
                          }}
                          title={job.saved ? 'Update saved mix in library' : 'Save song & mix to library'}
                          className={`rounded-md p-1 transition ${
                            job.saved
                              ? 'text-emerald-400 hover:bg-emerald-500/15'
                              : 'text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200'
                          }`}
                        >
                          {job.saved ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
                        </button>
                      )}

                      {!isProcessing && (
                        isConfirming ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(null);
                              onDeleteJob(job);
                            }}
                            onMouseLeave={() => setConfirmDeleteId(null)}
                            className="rounded-md bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-rose-400"
                            title="Click again to permanently delete from disk"
                          >
                            Delete?
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(job.job_id);
                            }}
                            title="Permanently delete from library"
                            className="rounded-md p-1 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 size={14} />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
});
