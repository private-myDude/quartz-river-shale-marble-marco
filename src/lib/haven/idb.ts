const DB_VERSION = 1;

/**
 * Each account gets its own vault on a device, so two family members sharing
 * an iPad never open each other's keys, friends or clips. Set before any
 * vault read (useHavenSession does this as soon as the account is known).
 */
let owner: string | null = null;

export function setVaultOwner(userId: string | null): void {
  owner = userId;
}

function dbName(): string {
  if (!owner) throw new Error("Vault is not ready yet");
  return `haven-vault-${owner}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("videos")) {
        const videos = db.createObjectStore("videos", { keyPath: "id" });
        videos.createIndex("peerId", "peerId", { unique: false });
        videos.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await reqToPromise(db.transaction("kv", "readonly").objectStore("kv").get(key));
  } finally {
    db.close();
  }
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await reqToPromise(db.transaction("kv", "readwrite").objectStore("kv").put(value, key));
  } finally {
    db.close();
  }
}

export async function kvDel(key: string): Promise<void> {
  const db = await openDb();
  try {
    await reqToPromise(db.transaction("kv", "readwrite").objectStore("kv").delete(key));
  } finally {
    db.close();
  }
}

export async function putVideo(video: unknown): Promise<void> {
  const db = await openDb();
  try {
    await reqToPromise(db.transaction("videos", "readwrite").objectStore("videos").put(video));
  } finally {
    db.close();
  }
}

export async function getVideo<T>(id: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await reqToPromise(db.transaction("videos", "readonly").objectStore("videos").get(id));
  } finally {
    db.close();
  }
}

export async function deleteVideo(id: string): Promise<void> {
  const db = await openDb();
  try {
    await reqToPromise(db.transaction("videos", "readwrite").objectStore("videos").delete(id));
  } finally {
    db.close();
  }
}

export async function listVideos<T>(): Promise<T[]> {
  const db = await openDb();
  try {
    return await reqToPromise(db.transaction("videos", "readonly").objectStore("videos").getAll());
  } finally {
    db.close();
  }
}

export async function wipeVault(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(dbName());
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}
