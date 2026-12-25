import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  AlertTriangle,
  BookmarkCheck,
  Flame,
  Loader2,
  Menu,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  analyzeVocals,
  deleteJob,
  exportCustomMix,
  generateGuitarTab,
  getApiBaseUrl,
  getJobStatus,
  listJobs,
  processTrack,
  resolveApiUrl,
  resolveSpotifyUrl,
  saveJob,
  setApiBaseUrl,
  switchJobMode,
  syncBeatGrid,
  updateJobRhythm,
  uploadAudioFile,
} from './api';
import { MixerEngine } from './audio/MixerEngine';
import { ChannelStrip } from './components/ChannelStrip';
import { GuitarTabPanel } from './components/GuitarTabPanel';
import { MetronomeVisualizer } from './components/MetronomeVisualizer';
import {
  PlaylistSidebar,
  type EngineSource,
  trackLookupKey,
} from './components/PlaylistSidebar';
import { TransportBar } from './components/TransportBar';
import { VocalAnalysisPanel } from './components/VocalAnalysisPanel';
import { isNativeAndroid, MusiMixNative } from './offline/nativeBridge';
import {
  deleteOfflineJob,
  getOfflineTab,
  getOfflineVocals,
  listOfflineJobs,
} from './offline/offlineLibrary';
import {
  analyzeVocalsOfflineForJob,
  downloadServerJobToOffline,
  exportOfflineMixWav,
  generateTabsOfflineForJob,
  processFileOfflineOnDevice,
  processRemoteTrackOfflineOnDevice,
  recalibrateRhythmOfflineForJob,
  updateOfflineJobMetadata,
} from './offline/onDevicePipeline';
import type {
  ChannelState,
  GuitarTabResponse,
  JobStatus,
  MixerMode,
  ResolveUrlResponse,
  RhythmType,
  StemInfo,
  TrackInfo,
  VocalAnalysisResponse,
} from './types';

const DEFAULT_CHANNEL: ChannelState = {
  volume: 1.0,
  pan: 0.0,
  muted: false,
  solo: false,
  pitchSemitones: 0,
};

function stemsForMode(job: JobStatus, mode: MixerMode): StemInfo[] {
  if (mode === 'flamenco' && job.flamenco_stems && job.flamenco_stems.length > 0) {
    return job.flamenco_stems;
  }
  return job.stems;
}

export function App() {
  const [engineSource, setEngineSource] = useState<EngineSource>(() =>
    isNativeAndroid() ? 'on_device' : 'server'
  );
  const [serverUrl, setServerUrl] = useState<string>(() => getApiBaseUrl());
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(false);

  const [resolvedPlaylist, setResolvedPlaylist] =
    useState<ResolveUrlResponse | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [jobsMap, setJobsMap] = useState<Record<string, JobStatus>>({});
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [mixerMode, setMixerMode] = useState<MixerMode>('generic');

  const [channels, setChannels] = useState<Record<string, ChannelState>>({});
  const [levels, setLevels] = useState<Record<string, number>>({});
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioLoadProgress, setAudioLoadProgress] = useState({ loaded: 0, total: 0 });
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const [targetBpm, setTargetBpm] = useState(120);
  const [isDetectingRhythm, setIsDetectingRhythm] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [compasPattern, setCompasPattern] = useState<'traditional' | 'bulerias'>('traditional');
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(0);
  const [isExporting, setIsExporting] = useState(false);

  const [tabData, setTabData] = useState<GuitarTabResponse | null>(null);
  const [isGeneratingTab, setIsGeneratingTab] = useState(false);
  const [tabError, setTabError] = useState<string | null>(null);

  const [vocalData, setVocalData] = useState<VocalAnalysisResponse | null>(null);
  const [isAnalyzingVocals, setIsAnalyzingVocals] = useState(false);
  const [vocalError, setVocalError] = useState<string | null>(null);

  const engineRef = useRef<MixerEngine | null>(null);
  const loadedKeyRef = useRef<string | null>(null);

  const activeJob = activeJobId ? jobsMap[activeJobId] ?? null : null;
  const baseBpm = activeJob?.bpm || 120;
  const activeRhythm: RhythmType = activeJob?.rhythm || '4/4';
  const activeStems = useMemo(
    () => (activeJob ? stemsForMode(activeJob, mixerMode) : []),
    [activeJob, mixerMode]
  );

  // Initialize MixerEngine once
  useEffect(() => {
    const engine = new MixerEngine({
      onTimeUpdate: (timeSec, lvls) => {
        setCurrentTime(timeSec);
        setLevels(lvls);
      },
      onEnded: () => {
        setIsPlaying(false);
        setLevels({});
      },
      onLoadProgress: (loaded, total) => {
        setAudioLoadProgress({ loaded, total });
      },
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
    };
  }, []);

  // Load existing processed jobs (device IndexedDB + optional server) on mount
  const refreshJobs = useCallback(async () => {
    const next: Record<string, JobStatus> = {};
    try {
      const offlineJobs = await listOfflineJobs();
      for (const j of offlineJobs) {
        next[j.job_id] = j;
      }
    } catch {
      // ignore IndexedDB read error
    }
    try {
      const serverJobs = await listJobs();
      for (const j of serverJobs) {
        next[j.job_id] = j;
      }
    } catch {
      // offline or no server configured
    }
    setJobsMap(next);
  }, []);

  useEffect(() => {
    refreshJobs();
    const base = getApiBaseUrl();
    if (base) {
      // Silently wake free-tier cloud fetcher (e.g. Render) when app opens
      fetch(resolveApiUrl('/api/health')).catch(() => {});
    }
    if (isNativeAndroid()) {
      MusiMixNative.getSavedServerUrl()
        .then(({ url }) => {
          const clean = (url || '').trim().replace(/\/+$/, '');
          if (clean && clean !== getApiBaseUrl()) {
            setApiBaseUrl(clean);
            setServerUrl(clean);
            fetch(resolveApiUrl('/api/health')).catch(() => {});
            refreshJobs();
          }
        })
        .catch(() => {});
    }
  }, [refreshJobs]);

  const handleChangeServerUrl = (url: string) => {
    setApiBaseUrl(url);
    const clean = getApiBaseUrl();
    setServerUrl(clean);
    if (clean) {
      fetch(resolveApiUrl('/api/health')).catch(() => {});
    }
    if (isNativeAndroid()) {
      MusiMixNative.setSavedServerUrl({ url: clean }).catch(() => {});
    }
    refreshJobs();
  };

  const handleUploadFileRef = useRef<(file: File) => void>(() => {});
  const handleResolveUrlRef = useRef<(url: string) => void>(() => {});

  // Listen for Android Share Intent (URL or Audio file shared via Share -> MusiMix)
  useEffect(() => {
    if (!isNativeAndroid()) return;
    const processPending = async () => {
      try {
        const shared = await MusiMixNative.consumePendingShare();
        if (!shared?.hasShare) return;
        if (shared.kind === 'url' && shared.url) {
          if (!getApiBaseUrl()) {
            const saved = await MusiMixNative.getSavedServerUrl().catch(() => ({ url: '' }));
            if (saved?.url) {
              setApiBaseUrl(saved.url);
              setServerUrl(getApiBaseUrl());
            }
          }
          handleResolveUrlRef.current(shared.url);
        } else if (shared.kind === 'audio' && shared.filePath) {
          const resp = await fetch(Capacitor.convertFileSrc(shared.filePath));
          if (resp.ok) {
            const blob = await resp.blob();
            const file = new File(
              [blob],
              shared.fileName || 'shared_audio.mp3',
              { type: shared.mimeType || blob.type || 'audio/mpeg' }
            );
            MusiMixNative.deleteCacheFile({ filePath: shared.filePath }).catch(() => {});
            handleUploadFileRef.current(file);
          }
        }
      } catch {
        // ignore transient share read error
      }
    };

    processPending();
    let removeFn: (() => Promise<void>) | undefined;
    MusiMixNative.addListener('musimixShare', () => {
      processPending();
    })
      .then((h) => {
        removeFn = h.remove;
      })
      .catch(() => {});
    return () => {
      removeFn?.();
    };
  }, []);
  useEffect(() => {
    const activeIds = Object.values(jobsMap)
      .filter(
        (j) =>
          !j.job_id.startsWith('offline-') &&
          ['queued', 'downloading', 'separating', 'analyzing'].includes(j.status)
      )
      .map((j) => j.job_id);

    if (activeIds.length === 0) return;

    const timer = window.setInterval(async () => {
      try {
        const updates = await Promise.all(activeIds.map((id) => getJobStatus(id)));
        setJobsMap((prev) => {
          const copy = { ...prev };
          for (const u of updates) {
            copy[u.job_id] = u;
          }
          return copy;
        });
      } catch {
        // ignore transient poll error
      }
    }, 1200);

    return () => window.clearInterval(timer);
  }, [jobsMap]);

  // Load stems into Web Audio MixerEngine when activeJob or mode changes
  useEffect(() => {
    if (!activeJob || activeJob.status !== 'ready') return;
    const stems = stemsForMode(activeJob, mixerMode);
    if (stems.length === 0) return;

    const loadKey = `${activeJob.job_id}:${mixerMode}`;
    if (loadedKeyRef.current === loadKey) return;

    const engine = engineRef.current;
    if (!engine) return;

    const isSameJobSwitch = loadedKeyRef.current?.startsWith(`${activeJob.job_id}:`) ?? false;
    const preserveTime = isSameJobSwitch ? engine.getCurrentTime() : 0;

    loadedKeyRef.current = loadKey;
    if (!isSameJobSwitch) {
      setIsPlaying(false);
      setCurrentTime(0);
      setTabData(null);
      setTabError(null);
      setVocalData(null);
      setVocalError(null);
    }
    setIsLoadingAudio(true);

    const savedSettings = activeJob.mixer_settings;
    const initChannels: Record<string, ChannelState> = {};
    for (const s of stems) {
      const savedCh = savedSettings?.channels?.[s.name];
      initChannels[s.name] = savedCh
        ? {
            volume: savedCh.volume ?? 1.0,
            pan: savedCh.pan ?? 0.0,
            muted: savedCh.muted ?? false,
            solo: savedCh.solo ?? false,
            pitchSemitones: savedCh.pitch_semitones ?? 0,
          }
        : { ...DEFAULT_CHANNEL };
    }
    setChannels(initChannels);

    const detectedBpm = activeJob.bpm || 120;
    const restoredBpm =
      !isSameJobSwitch && savedSettings?.target_bpm
        ? savedSettings.target_bpm
        : isSameJobSwitch
        ? targetBpm
        : Math.round(detectedBpm);

    if (!isSameJobSwitch) {
      setTargetBpm(restoredBpm);
      setLoopEnabled(false);
    }

    engine
      .loadStems(
        stems,
        initChannels,
        detectedBpm,
        activeJob.beat_offset || 0,
        activeJob.rhythm || '4/4',
        preserveTime
      )
      .then((dur) => {
        setDuration(dur);
        if (!isSameJobSwitch) {
          setLoopStart(0);
          setLoopEnd(dur);
        }
        engine.setTempo(detectedBpm > 0 ? restoredBpm / detectedBpm : 1.0);
        setIsPlaying(engine.getIsPlaying());
      })
      .catch((err) => {
        console.error('Failed loading stems:', err);
      })
      .finally(() => {
        setIsLoadingAudio(false);
      });

    if (!isSameJobSwitch && activeJob.has_guitar_tab) {
      if (activeJob.job_id.startsWith('offline-')) {
        getOfflineTab(activeJob.job_id)
          .then((data) => {
            if (data) setTabData(data);
          })
          .catch(() => {});
      } else {
        const rParam = encodeURIComponent(activeJob.rhythm || '4/4');
        fetch(
          resolveApiUrl(
            `/api/jobs/${activeJob.job_id}/tabs/standard?mode=${mixerMode}&rhythm=${rParam}`
          )
        )
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data) setTabData(data);
          })
          .catch(() => {});
      }
    }

    if (!isSameJobSwitch && activeJob.has_vocal_analysis) {
      if (activeJob.job_id.startsWith('offline-')) {
        getOfflineVocals(activeJob.job_id)
          .then((data) => {
            if (data) setVocalData(data);
          })
          .catch(() => {});
      } else {
        fetch(resolveApiUrl(`/api/jobs/${activeJob.job_id}/vocals/latest?mode=${mixerMode}`))
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data) setVocalData(data);
          })
          .catch(() => {});
      }
    }
  }, [activeJob, mixerMode]);

  // Spacebar play/pause shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      if (!activeJob || activeJob.status !== 'ready' || isLoadingAudio) return;
      const engine = engineRef.current;
      if (!engine) return;
      if (engine.getIsPlaying()) {
        engine.pause();
        setIsPlaying(false);
      } else {
        engine.play().then(() => setIsPlaying(true));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeJob, isLoadingAudio]);

  const jobsByTrackKey = useMemo(() => {
    const map: Record<string, JobStatus> = {};
    for (const job of Object.values(jobsMap)) {
      map[trackLookupKey(job.track)] = job;
    }
    return map;
  }, [jobsMap]);

  const allJobsSorted = useMemo(() => {
    return Object.values(jobsMap).sort((a, b) =>
      a.track.title.localeCompare(b.track.title)
    );
  }, [jobsMap]);

  const anySolo = useMemo(
    () => Object.values(channels).some((ch) => ch.solo),
    [channels]
  );

  const hasTransposedStems = useMemo(
    () => Object.values(channels).some((ch) => (ch.pitchSemitones ?? 0) !== 0),
    [channels]
  );

  const handleResolveUrl = async (url: string) => {
    setIsResolving(true);
    setResolveError(null);
    try {
      if (isNativeAndroid() && !getApiBaseUrl()) {
        throw new Error(
          'Set your Render Cloud Fetcher URL above (e.g. https://musimix-fetcher.onrender.com) to fetch YouTube, Spotify, or Instagram audio. After downloading, AI stems and playback run 100% offline on your phone.'
        );
      }
      const res = await resolveSpotifyUrl(url);
      setResolvedPlaylist(res);
      if (res.kind === 'track' && res.tracks.length === 1) {
        await handleProcessTrack(res.tracks[0]);
      }
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Failed to resolve URL');
    } finally {
      setIsResolving(false);
    }
  };

  const handleProcessTrack = async (track: TrackInfo) => {
    setResolveError(null);
    if (engineSource === 'on_device') {
      engineRef.current?.pause();
      setIsPlaying(false);
      setMobileLibraryOpen(false);
      let tempFetchId: string | null = null;
      try {
        const finalJob = await processRemoteTrackOfflineOnDevice(
          track,
          mixerMode,
          (progressJob) => {
            if (progressJob.job_id.startsWith('offline-fetch-')) {
              tempFetchId = progressJob.job_id;
            }
            setJobsMap((prev) => {
              const next = { ...prev };
              if (tempFetchId && progressJob.job_id !== tempFetchId) {
                delete next[tempFetchId];
              }
              next[progressJob.job_id] = progressJob;
              return next;
            });
            setActiveJobId(progressJob.job_id);
          }
        );
        setJobsMap((prev) => {
          const next = { ...prev };
          if (tempFetchId) delete next[tempFetchId];
          next[finalJob.job_id] = finalJob;
          return next;
        });
        setActiveJobId(finalJob.job_id);
      } catch (err) {
        if (tempFetchId) {
          setJobsMap((prev) => {
            const next = { ...prev };
            delete next[tempFetchId!];
            return next;
          });
        }
        setResolveError(
          err instanceof Error ? err.message : 'Failed to fetch audio for on-device offline AI'
        );
      }
      return;
    }

    try {
      const job = await processTrack(track, mixerMode);
      setJobsMap((prev) => ({ ...prev, [job.job_id]: job }));
      setActiveJobId(job.job_id);
      if (!loadedKeyRef.current?.startsWith(`${job.job_id}:`)) {
        engineRef.current?.pause();
        setIsPlaying(false);
      }
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Failed to start job');
    }
  };

  const handleUploadFile = async (file: File) => {
    setResolveError(null);
    engineRef.current?.pause();
    setIsPlaying(false);
    setMobileLibraryOpen(false);
    if (engineSource === 'on_device') {
      try {
        const finalJob = await processFileOfflineOnDevice(file, mixerMode, (progressJob) => {
          setJobsMap((prev) => ({ ...prev, [progressJob.job_id]: progressJob }));
          setActiveJobId(progressJob.job_id);
        });
        setJobsMap((prev) => ({ ...prev, [finalJob.job_id]: finalJob }));
        setActiveJobId(finalJob.job_id);
      } catch (err) {
        setResolveError(
          err instanceof Error ? err.message : 'On-device offline processing failed'
        );
      }
      return;
    }

    try {
      const job = await uploadAudioFile(file, mixerMode);
      setJobsMap((prev) => ({ ...prev, [job.job_id]: job }));
      setActiveJobId(job.job_id);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Upload failed');
    }
  };

  const handleSelectJob = (job: JobStatus) => {
    const preferredMode = job.mixer_settings?.mode ?? job.mode ?? mixerMode;
    setMixerMode(preferredMode);
    setActiveJobId(job.job_id);
    setMobileLibraryOpen(false);
  };

  const handleCacheOffline = async (job: JobStatus) => {
    setResolveError(null);
    try {
      const savedOffline = await downloadServerJobToOffline(job);
      setJobsMap((prev) => ({ ...prev, [savedOffline.job_id]: savedOffline }));
      setActiveJobId(savedOffline.job_id);
    } catch (err) {
      setResolveError(
        err instanceof Error ? err.message : 'Failed caching stems for offline use'
      );
    }
  };

  const handleSwitchMode = async (nextMode: MixerMode) => {
    if (nextMode === mixerMode) return;
    setMixerMode(nextMode);
    if (activeJob && activeJob.status === 'ready') {
      if (activeJob.job_id.startsWith('offline-')) {
        const updated = await updateOfflineJobMetadata({ ...activeJob, mode: nextMode });
        setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
        return;
      }
      try {
        const updated = await switchJobMode(activeJob.job_id, nextMode);
        setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
      } catch (err) {
        setResolveError(err instanceof Error ? err.message : 'Failed switching mode');
      }
    }
  };

  const handleSelectRhythm = async (rhythm: 'auto' | RhythmType) => {
    if (!activeJob || activeJob.status !== 'ready') return;
    setIsDetectingRhythm(true);
    try {
      const updated = activeJob.job_id.startsWith('offline-')
        ? await recalibrateRhythmOfflineForJob(activeJob, rhythm, mixerMode)
        : await updateJobRhythm(activeJob.job_id, rhythm, mixerMode);
      setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
      const newBpm = updated.bpm || 120;
      setTargetBpm(Math.round(newBpm));
      engineRef.current?.setRhythm(updated.rhythm, newBpm, updated.beat_offset);
      engineRef.current?.setTempo(1.0);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Failed updating rhythm');
    } finally {
      setIsDetectingRhythm(false);
    }
  };

  const handleSetBeatOffset = async (offsetSec: number) => {
    if (!activeJob) return;
    const clamped = Math.max(0, offsetSec);
    engineRef.current?.setBeatOffset(clamped);
    const localUpdated = { ...activeJob, beat_offset: clamped };
    setJobsMap((prev) => ({
      ...prev,
      [activeJob.job_id]: localUpdated,
    }));
    try {
      const updated = activeJob.job_id.startsWith('offline-')
        ? await updateOfflineJobMetadata(localUpdated)
        : await syncBeatGrid(activeJob.job_id, { beat_offset: clamped });
      setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
    } catch {
      // ignore transient persist error
    }
  };

  const handleCalibrateBaseBpm = async (newBaseBpm: number) => {
    if (!activeJob) return;
    const rounded = Math.round(newBaseBpm * 10) / 10;
    const oldBase = activeJob.bpm || 120;
    const ratio = oldBase > 0 ? targetBpm / oldBase : 1;
    const nextTarget = Math.round(rounded * ratio);
    setTargetBpm(nextTarget);
    engineRef.current?.setRhythm(activeRhythm, rounded, activeJob.beat_offset);
    engineRef.current?.setTempo(rounded > 0 ? nextTarget / rounded : 1);
    const localUpdated = { ...activeJob, bpm: rounded };
    setJobsMap((prev) => ({
      ...prev,
      [activeJob.job_id]: localUpdated,
    }));
    try {
      const updated = activeJob.job_id.startsWith('offline-')
        ? await updateOfflineJobMetadata(localUpdated)
        : await syncBeatGrid(activeJob.job_id, { bpm: rounded });
      setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
    } catch {
      // ignore transient persist error
    }
  };

  const handleSaveJob = async (job: JobStatus) => {
    try {
      const serializedChannels: Record<
        string,
        {
          volume: number;
          pan: number;
          muted: boolean;
          solo: boolean;
          pitch_semitones: number;
        }
      > = {};
      const sourceChannels =
        job.job_id === activeJobId ? channels : {};
      for (const [name, ch] of Object.entries(sourceChannels)) {
        serializedChannels[name] = {
          volume: ch.volume,
          pan: ch.pan,
          muted: ch.muted,
          solo: ch.solo,
          pitch_semitones: ch.pitchSemitones ?? 0,
        };
      }

      const settings =
        job.job_id === activeJobId
          ? {
              mode: mixerMode,
              channels: serializedChannels,
              target_bpm: targetBpm,
              pitch_semitones: 0,
            }
          : job.mixer_settings ?? undefined;
      const updated = job.job_id.startsWith('offline-')
        ? await updateOfflineJobMetadata({ ...job, mixer_settings: settings, saved: true })
        : await saveJob(job.job_id, settings);
      setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Failed to save track');
    }
  };

  const handleDeleteJob = async (job: JobStatus) => {
    try {
      if (job.job_id.startsWith('offline-')) {
        await deleteOfflineJob(job.job_id);
      } else {
        await deleteJob(job.job_id);
      }
      if (job.job_id === activeJobId) {
        engineRef.current?.stop();
        loadedKeyRef.current = null;
        setActiveJobId(null);
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setChannels({});
        setLevels({});
        setTabData(null);
        setVocalData(null);
        setVocalError(null);
      }
      setJobsMap((prev) => {
        const copy = { ...prev };
        delete copy[job.job_id];
        return copy;
      });
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Failed to delete track');
    }
  };

  const handleChannelChange = useCallback(
    (stemName: string, patch: Partial<ChannelState>) => {
      setChannels((prev) => {
        const next = {
          ...prev,
          [stemName]: { ...(prev[stemName] ?? DEFAULT_CHANNEL), ...patch },
        };
        engineRef.current?.setChannels(next);
        return next;
      });
    },
    []
  );

  const handleResetAllKeys = () => {
    setChannels((prev) => {
      const next: Record<string, ChannelState> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = { ...v, pitchSemitones: 0 };
      }
      engineRef.current?.setChannels(next);
      return next;
    });
  };

  const applyMixPreset = (
    preset:
      | 'full'
      | 'no_guitar'
      | 'karaoke'
      | 'rhythm'
      | 'guitar_palmas'
      | 'cante_compas'
  ) => {
    const next: Record<string, ChannelState> = {};
    for (const stem of activeStems) {
      const prevCh = channels[stem.name] ?? DEFAULT_CHANNEL;
      let muted = false;
      if (preset === 'no_guitar' && stem.name === 'guitar') muted = true;
      if (preset === 'karaoke' && stem.name === 'vocals') muted = true;
      if (preset === 'rhythm' && !['drums', 'bass'].includes(stem.name)) muted = true;
      if (preset === 'guitar_palmas' && !['guitar', 'palmas'].includes(stem.name))
        muted = true;
      if (
        preset === 'cante_compas' &&
        !['vocals', 'palmas', 'cajon'].includes(stem.name)
      )
        muted = true;

      next[stem.name] = {
        ...DEFAULT_CHANNEL,
        pitchSemitones: prevCh.pitchSemitones ?? 0,
        muted,
        solo: false,
      };
    }
    setChannels(next);
    engineRef.current?.setChannels(next);
  };

  const handleTogglePlay = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.getIsPlaying()) {
      engine.pause();
      setIsPlaying(false);
    } else {
      await engine.play();
      setIsPlaying(true);
    }
  };

  const handleStop = () => {
    engineRef.current?.stop();
    setIsPlaying(false);
    setCurrentTime(0);
    setLevels({});
  };

  const handleSeek = useCallback((t: number) => {
    engineRef.current?.seek(t);
    setCurrentTime(t);
  }, []);

  const handleTargetBpmChange = (bpm: number) => {
    setTargetBpm(bpm);
    const ratio = baseBpm > 0 ? bpm / baseBpm : 1;
    engineRef.current?.setTempo(ratio);
  };

  const handleToggleMetronome = () => {
    const next = !metronome;
    setMetronome(next);
    engineRef.current?.setMetronome(next);
  };

  const handleChangeCompasPattern = (pattern: 'traditional' | 'bulerias') => {
    setCompasPattern(pattern);
    engineRef.current?.setCompasPattern(pattern);
  };

  const handleSetLoopStart = () => {
    const nextStart = currentTime;
    setLoopStart(nextStart);
    const nextEnd = loopEnd <= nextStart + 0.5 ? duration : loopEnd;
    setLoopEnd(nextEnd);
    engineRef.current?.setLoop(loopEnabled, nextStart, nextEnd);
  };

  const handleSetLoopEnd = () => {
    const nextEnd = Math.max(loopStart + 0.5, currentTime);
    setLoopEnd(nextEnd);
    engineRef.current?.setLoop(true, loopStart, nextEnd);
    setLoopEnabled(true);
  };

  const handleToggleLoop = () => {
    const next = !loopEnabled;
    setLoopEnabled(next);
    engineRef.current?.setLoop(next, loopStart, loopEnd);
  };

  const handleExportMix = async () => {
    if (!activeJob) return;
    setIsExporting(true);
    try {
      const gains: Record<string, number> = {};
      const pitchMap: Record<string, number> = {};
      for (const stem of activeStems) {
        const ch = channels[stem.name] ?? DEFAULT_CHANNEL;
        const active = !ch.muted && (!anySolo || ch.solo);
        gains[stem.name] = active ? ch.volume : 0;
        pitchMap[stem.name] = ch.pitchSemitones ?? 0;
      }
      const isOffline = activeJob.job_id.startsWith('offline-');
      const speedRatio = baseBpm > 0 ? targetBpm / baseBpm : 1;
      const ext = isOffline ? 'wav' : 'mp3';
      const blob = isOffline
        ? await exportOfflineMixWav(activeJob, gains)
        : await exportCustomMix(
            activeJob.job_id,
            gains,
            speedRatio,
            'mp3',
            pitchMap
          );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeJob.track.title}_${mixerMode}_${Math.round(targetBpm)}bpm.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setIsExporting(false);
    }
  };

  const handleGenerateTabs = async (opts: {
    tuning: 'standard' | 'drop_d';
    sensitivity: number;
    quantize_subdivision: 8 | 16;
  }) => {
    if (!activeJob) return;
    setIsGeneratingTab(true);
    setTabError(null);
    try {
      const res = activeJob.job_id.startsWith('offline-')
        ? await generateTabsOfflineForJob(activeJob, {
            ...opts,
            mode: mixerMode,
            rhythm: activeRhythm,
          })
        : await generateGuitarTab(activeJob.job_id, {
            ...opts,
            mode: mixerMode,
            rhythm: activeRhythm,
            bpm_override: activeJob.bpm || undefined,
          });
      setTabData(res);
      if (activeJob.job_id.startsWith('offline-')) {
        const updated = await updateOfflineJobMetadata({
          ...activeJob,
          has_guitar_tab: true,
        });
        setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
      }
    } catch (err) {
      setTabError(
        err instanceof Error ? err.message : 'Failed to generate guitar tabs'
      );
    } finally {
      setIsGeneratingTab(false);
    }
  };

  const handleAnalyzeVocals = async (sensitivity: number) => {
    if (!activeJob) return;
    setIsAnalyzingVocals(true);
    setVocalError(null);
    try {
      const res = activeJob.job_id.startsWith('offline-')
        ? await analyzeVocalsOfflineForJob(activeJob, {
            mode: mixerMode,
            sensitivity,
            rhythm: activeRhythm,
          })
        : await analyzeVocals(activeJob.job_id, {
            mode: mixerMode,
            sensitivity,
            rhythm: activeRhythm,
            bpm_override: activeJob.bpm || undefined,
          });
      setVocalData(res);
      if (activeJob.job_id.startsWith('offline-')) {
        const updated = await updateOfflineJobMetadata({
          ...activeJob,
          has_vocal_analysis: true,
        });
        setJobsMap((prev) => ({ ...prev, [updated.job_id]: updated }));
      }
    } catch (err) {
      setVocalError(
        err instanceof Error ? err.message : 'Failed to analyze singing pitch'
      );
    } finally {
      setIsAnalyzingVocals(false);
    }
  };

  handleResolveUrlRef.current = handleResolveUrl;
  handleUploadFileRef.current = handleUploadFile;

  const isProcessing =
    activeJob !== null &&
    ['queued', 'downloading', 'separating', 'analyzing'].includes(
      activeJob.status
    );

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 p-2.5 sm:p-4 pb-8">
      {/* Mobile-first compact top bar (< lg) */}
      <div className="mx-auto mb-3 flex max-w-[1520px] items-center justify-between gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/90 px-3 py-2 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileLibraryOpen((v) => !v)}
          className="flex items-center gap-2 rounded-xl bg-zinc-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-700"
        >
          {mobileLibraryOpen ? <X size={16} /> : <Menu size={16} />}
          {mobileLibraryOpen ? 'Close Library' : 'Songs & Import'}
        </button>
        <div className="flex items-center gap-1.5 text-xs text-zinc-300 truncate">
          <span
            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
              engineSource === 'on_device'
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-cyan-500/20 text-cyan-300'
            }`}
          >
            {engineSource === 'on_device' ? 'Offline AI' : 'Server'}
          </span>
          <span className="truncate font-semibold">
            {activeJob?.track.title || 'MusiMix'}
          </span>
        </div>
      </div>

      <div className="mx-auto grid max-w-[1520px] grid-cols-1 gap-4 lg:grid-cols-[330px_1fr]">
        <div className={`${mobileLibraryOpen ? 'block' : 'hidden'} lg:block`}>
          <PlaylistSidebar
            resolvedPlaylist={resolvedPlaylist}
            jobsByTrackKey={jobsByTrackKey}
            allJobs={allJobsSorted}
            activeJobId={activeJobId}
            isResolving={isResolving}
            resolveError={resolveError}
            engineSource={engineSource}
            serverUrl={serverUrl}
            onChangeEngineSource={setEngineSource}
            onChangeServerUrl={handleChangeServerUrl}
            onResolveUrl={handleResolveUrl}
            onProcessTrack={handleProcessTrack}
            onSelectJob={handleSelectJob}
            onSaveJob={handleSaveJob}
            onDeleteJob={handleDeleteJob}
            onCacheOffline={handleCacheOffline}
            onUploadFile={handleUploadFile}
          />
        </div>

        <main className="flex flex-col gap-4 min-w-0">
          <TransportBar
            track={activeJob?.track ?? null}
            isPlaying={isPlaying}
            isReady={activeJob?.status === 'ready'}
            isLoadingAudio={isLoadingAudio}
            currentTime={currentTime}
            duration={duration || activeJob?.duration || 0}
            baseBpm={baseBpm}
            targetBpm={targetBpm}
            rhythm={activeRhythm}
            rhythmLabel={activeJob?.rhythm_label || '4/4 (Common Time)'}
            isDetectingRhythm={isDetectingRhythm}
            hasTransposedStems={hasTransposedStems}
            metronome={metronome}
            loopEnabled={loopEnabled}
            loopStart={loopStart}
            loopEnd={loopEnd}
            isExporting={isExporting}
            onTogglePlay={handleTogglePlay}
            onStop={handleStop}
            onSeek={handleSeek}
            onChangeTargetBpm={handleTargetBpmChange}
            onSelectRhythm={handleSelectRhythm}
            onResetAllKeys={handleResetAllKeys}
            onToggleMetronome={handleToggleMetronome}
            onSetLoopStart={handleSetLoopStart}
            onSetLoopEnd={handleSetLoopEnd}
            onToggleLoop={handleToggleLoop}
            onExportMix={handleExportMix}
          />

          <MetronomeVisualizer
            mode={mixerMode}
            isReady={activeJob?.status === 'ready'}
            isPlaying={isPlaying}
            currentTime={currentTime}
            getAudibleTime={() => engineRef.current?.getAudibleTime() ?? currentTime}
            baseBpm={baseBpm}
            targetBpm={targetBpm}
            beatOffset={activeJob?.beat_offset || 0}
            rhythm={activeRhythm}
            metronomeEnabled={metronome}
            compasPattern={compasPattern}
            onToggleMetronome={handleToggleMetronome}
            onChangeCompasPattern={handleChangeCompasPattern}
            onSetBeatOffset={handleSetBeatOffset}
            onCalibrateBaseBpm={handleCalibrateBaseBpm}
          />

          {/* Processing / Loading / Error Banners */}
          {isProcessing && activeJob && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Loader2 size={22} className="animate-spin text-emerald-400" />
                  <div>
                    <div className="text-sm font-bold text-white">
                      {activeJob.stage}
                    </div>
                    <div className="text-xs text-emerald-200/80">
                      Running optimized multi-thread stem separation & Flamenco compás analysis.
                    </div>
                  </div>
                </div>
                <span className="font-mono text-lg font-extrabold text-emerald-300">
                  {activeJob.progress}%
                </span>
              </div>
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-zinc-900">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-500"
                  style={{ width: `${activeJob.progress}%` }}
                />
              </div>
            </div>
          )}

          {activeJob?.status === 'error' && (
            <div className="flex items-center justify-between gap-4 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4">
              <div className="flex items-center gap-3 text-rose-200">
                <AlertTriangle size={20} className="shrink-0 text-rose-400" />
                <div>
                  <div className="text-sm font-bold">Processing Error</div>
                  <div className="text-xs text-rose-300/90">
                    {activeJob.error || 'Unknown error occurred'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleProcessTrack(activeJob.track)}
                className="flex shrink-0 items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-400"
              >
                <RotateCcw size={13} />
                Retry
              </button>
            </div>
          )}

          {isLoadingAudio && (
            <div className="flex items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/90 px-4 py-3 text-xs text-zinc-300">
              <Loader2 size={16} className="animate-spin text-emerald-400" />
              <span>
                Decoding Web Audio stems ({audioLoadProgress.loaded}/
                {audioLoadProgress.total})...
              </span>
            </div>
          )}

          {/* Multi-Track Stem Mixer Console */}
          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 shadow-xl">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-800 pb-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Sliders size={16} className="text-emerald-400" />
                  <h2 className="text-sm font-bold text-white">
                    MusiMix Console
                  </h2>
                </div>

                {/* Generic Mode vs Flamenco Mode Switch */}
                <div className="flex rounded-xl bg-zinc-950 p-0.5 ring-1 ring-zinc-800">
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('generic')}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      mixerMode === 'generic'
                        ? 'bg-emerald-500 text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Generic Mode
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('flamenco')}
                    className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      mixerMode === 'flamenco'
                        ? 'bg-amber-500 text-zinc-950'
                        : 'text-zinc-400 hover:text-amber-300'
                    }`}
                  >
                    <Flame size={12} />
                    Flamenco Mode
                  </button>
                </div>
              </div>

              {activeJob?.status === 'ready' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-zinc-500 mr-1">
                    Quick Mix:
                  </span>
                  {mixerMode === 'flamenco' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('full')}
                        className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-700"
                      >
                        Full Cuadro
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('no_guitar')}
                        className="rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25"
                      >
                        Practice Guitar (Mute Guitarra)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('guitar_palmas')}
                        className="rounded-lg bg-yellow-500/15 px-2.5 py-1 text-[11px] font-medium text-yellow-300 hover:bg-yellow-500/25"
                      >
                        Guitarra + Palmas
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('cante_compas')}
                        className="rounded-lg bg-pink-500/15 px-2.5 py-1 text-[11px] font-medium text-pink-300 hover:bg-pink-500/25"
                      >
                        Cante + Compás
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('full')}
                        className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-700"
                      >
                        Full Band
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('no_guitar')}
                        className="rounded-lg bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25"
                      >
                        Guitar Backing Track
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('karaoke')}
                        className="rounded-lg bg-pink-500/15 px-2.5 py-1 text-[11px] font-medium text-pink-300 hover:bg-pink-500/25"
                      >
                        Instrumental / Karaoke
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMixPreset('rhythm')}
                        className="rounded-lg bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/25"
                      >
                        Drums & Bass
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => handleSaveJob(activeJob)}
                    className={`ml-1 flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      activeJob.saved
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30'
                        : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                    }`}
                    title="Save song, mode & per-mix settings permanently to Processed Library"
                  >
                    {activeJob.saved ? <BookmarkCheck size={13} /> : <Save size={13} />}
                    {activeJob.saved ? 'Saved Mix' : 'Save Mix'}
                  </button>
                </div>
              )}
            </div>

            {activeJob?.status === 'ready' ? (
              <div className="space-y-2.5">
                {activeStems.map((stem) => (
                  <ChannelStrip
                    key={stem.name}
                    stem={stem}
                    channel={channels[stem.name] ?? DEFAULT_CHANNEL}
                    anySolo={anySolo}
                    level={levels[stem.name] ?? 0}
                    currentTime={currentTime}
                    duration={duration || activeJob.duration || 0}
                    loopEnabled={loopEnabled}
                    loopStart={loopStart}
                    loopEnd={loopEnd}
                    onChange={(patch) => handleChannelChange(stem.name, patch)}
                    onSeek={handleSeek}
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <Sparkles size={30} className="mb-2.5 text-emerald-400/50" />
                <p className="text-sm font-semibold text-zinc-300">
                  Ready to split any song in Generic or Flamenco Mode
                </p>
                <p className="mt-1 max-w-md text-xs text-zinc-500">
                  Paste a Spotify song or playlist link on the left, or drop an MP3/WAV file. Switch to Flamenco Mode to isolate Guitarra, Cante, Palmas, Cajón & Jaleo, detect compás rhythm, and generate Phrygian tabs + chords.
                </p>
              </div>
            )}
          </section>

          {/* AI Guitar Tab Panel */}
          <GuitarTabPanel
            jobId={activeJob?.job_id ?? null}
            mode={mixerMode}
            isTrackReady={activeJob?.status === 'ready'}
            currentTime={currentTime}
            tabData={tabData}
            isGenerating={isGeneratingTab}
            error={tabError}
            onGenerate={handleGenerateTabs}
            onSeek={handleSeek}
          />

          {/* Singing / Cante Pitch & Note Analyzer */}
          <VocalAnalysisPanel
            jobId={activeJob?.job_id ?? null}
            mode={mixerMode}
            isTrackReady={activeJob?.status === 'ready'}
            currentTime={currentTime}
            duration={duration || activeJob?.duration || 0}
            vocalData={vocalData}
            isAnalyzing={isAnalyzingVocals}
            error={vocalError}
            onAnalyze={handleAnalyzeVocals}
            onSeek={handleSeek}
          />
        </main>
      </div>
    </div>
  );
}

export default App;
