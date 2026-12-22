// Saved games, kept in IndexedDB. Game records are small and listed together; photos live in a
// separate store so listing the history doesn't load every JPEG.

import type { Stone } from "./board";
import type { Mat3 } from "./geometry";

export interface SavedGame {
  id: string;
  /** When the photo was first scored (ms since epoch). */
  createdAt: number;
  updatedAt: number;
  size: number;
  /** Grid homography in the saved photo's pixels. */
  H: Mat3;
  stones: Stone[];
  dead: boolean[];
  uncertain: boolean[];
  komi: number;
  blackName: string;
  whiteName: string;
}

// The app's old name. Renaming it would lose everyone's saved games.
const DB_NAME = "go-photo-scorer";
const GAMES = "games";
const PHOTOS = "photos";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore(GAMES, { keyPath: "id" });
      db.createObjectStore(PHOTOS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

function result<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Saves a game; the photo is only written when given (it never changes after the first save). */
export async function saveGame(game: SavedGame, photo?: Blob): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([GAMES, PHOTOS], "readwrite");
  tx.objectStore(GAMES).put(game);
  if (photo) tx.objectStore(PHOTOS).put(photo, game.id);
  await done(tx);
}

/** All saved games, newest first. */
export async function listGames(): Promise<SavedGame[]> {
  const db = await openDb();
  const games = await result(db.transaction(GAMES).objectStore(GAMES).getAll() as IDBRequest<SavedGame[]>);
  return games.sort((a, b) => b.createdAt - a.createdAt);
}

export async function loadPhotoBlob(id: string): Promise<Blob | undefined> {
  const db = await openDb();
  return result(db.transaction(PHOTOS).objectStore(PHOTOS).get(id) as IDBRequest<Blob | undefined>);
}

export async function deleteGame(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([GAMES, PHOTOS], "readwrite");
  tx.objectStore(GAMES).delete(id);
  tx.objectStore(PHOTOS).delete(id);
  await done(tx);
}

export function newGameId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
