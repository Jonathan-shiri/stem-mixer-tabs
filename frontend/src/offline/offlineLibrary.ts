import type {
  GuitarTabResponse,
  JobStatus,
  StemInfo,
  VocalAnalysisResponse,
} from '../types';
import { MusiMixNative, isNativeAndroid } from './nativeBridge';

const DB_NAME = 'musimix_offline_v1';
const DB_VERSION = 1;
const STORE_JOBS = 'jobs';
const STORE_BLOBS = 'stem_blobs';
const STORE_TABS = 'tabs';
const STORE_VOCALS = 'vocals';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_JOBS)) {
        db.createObjectStore(STORE_JOBS, { keyPath: 'job_id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
      if (!db.objectStoreNames.contains(STORE_TABS)) {
        db.createObjectStore(STORE_TABS);
      }
      if (!db.objectStoreNames.contains(STORE_VOCALS)) {
        db.createObjectStore(STORE_VOCALS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txPromise<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const activeBlobUrls = new Map<string, string>();

function attachBlobUrls(job: JobStatus, stemBlobs: Record<string, Blob>): JobStatus {
  const mapStem = (s: StemInfo): StemInfo => {
    const blob = stemBlobs[s.name];
    if (!blob) return s;
    const key = `${job.job_id}:${s.name}`;
    let url = activeBlobUrls.get(key);
    if (!url) {
      url = URL.createObjectURL(blob);
      activeBlobUrls.set(key, url);
    }
    return { ...s, url };
  };
  return {
    ...job,
    stems: (job.stems || []).map(mapStem),
    flamenco_stems: (job.flamenco_stems || []).map(mapStem),
  };
}

export async function saveOfflineJob(
  job: JobStatus,
  stemBlobs: Record<string, Blob>
): Promise<JobStatus> {
  const db = await openDb();
  const hydrated = attachBlobUrls(job, stemBlobs);
  await txPromise(db, STORE_JOBS, 'readwrite', (s) => s.put(hydrated));
  await txPromise(db, STORE_BLOBS, 'readwrite', (s) => s.put(stemBlobs, job.job_id));
  db.close();
  return hydrated;
}

export async function listOfflineJobs(): Promise<JobStatus[]> {
  const db = await openDb();
  const jobs = await txPromise<JobStatus[]>(db, STORE_JOBS, 'readonly', (s) => s.getAll());
  const results: JobStatus[] = [];
  for (const job of jobs) {
    const blobs = await txPromise<Record<string, Blob> | undefined>(
      db,
      STORE_BLOBS,
      'readonly',
      (s) => s.get(job.job_id)
    );
    results.push(blobs ? attachBlobUrls(job, blobs) : job);
  }
  db.close();
  return results;
}

export async function getOfflineStemBlobs(
  jobId: string
): Promise<Record<string, Blob> | undefined> {
  const db = await openDb();
  const blobs = await txPromise<Record<string, Blob> | undefined>(
    db,
    STORE_BLOBS,
    'readonly',
    (s) => s.get(jobId)
  );
  db.close();
  return blobs;
}

export async function deleteOfflineJob(jobId: string): Promise<void> {
  if (isNativeAndroid()) {
    MusiMixNative.deleteNativeJob({ jobId }).catch(() => {});
  }
  const db = await openDb();
  await txPromise(db, STORE_JOBS, 'readwrite', (s) => s.delete(jobId));
  await txPromise(db, STORE_BLOBS, 'readwrite', (s) => s.delete(jobId));
  await txPromise(db, STORE_TABS, 'readwrite', (s) => s.delete(jobId));
  await txPromise(db, STORE_VOCALS, 'readwrite', (s) => s.delete(jobId));
  db.close();
  for (const [key, url] of activeBlobUrls.entries()) {
    if (key.startsWith(`${jobId}:`)) {
      URL.revokeObjectURL(url);
      activeBlobUrls.delete(key);
    }
  }
}

export async function saveOfflineTab(
  jobId: string,
  tab: GuitarTabResponse
): Promise<void> {
  const db = await openDb();
  await txPromise(db, STORE_TABS, 'readwrite', (s) => s.put(tab, jobId));
  db.close();
}

export async function getOfflineTab(
  jobId: string
): Promise<GuitarTabResponse | null> {
  const db = await openDb();
  const res = await txPromise<GuitarTabResponse | undefined>(
    db,
    STORE_TABS,
    'readonly',
    (s) => s.get(jobId)
  );
  db.close();
  return res ?? null;
}

export async function saveOfflineVocals(
  jobId: string,
  vocals: VocalAnalysisResponse
): Promise<void> {
  const db = await openDb();
  await txPromise(db, STORE_VOCALS, 'readwrite', (s) => s.put(vocals, jobId));
  db.close();
}

export async function getOfflineVocals(
  jobId: string
): Promise<VocalAnalysisResponse | null> {
  const db = await openDb();
  const res = await txPromise<VocalAnalysisResponse | undefined>(
    db,
    STORE_VOCALS,
    'readonly',
    (s) => s.get(jobId)
  );
  db.close();
  return res ?? null;
}
